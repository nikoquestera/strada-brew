/**
 * sync-quinos — pull Quinos bill-level data into pos_bills / pos_bill_lines / pos_voids / pos_menu_daily.
 *
 * Usage:
 *   npx tsx sync/quinos.ts --dry-run --store BSD --date 2026-11-30     # test one store-day, no DB writes
 *   npx tsx sync/quinos.ts                                            # incremental (all CEO Quinos stores)
 *   npx tsx sync/quinos.ts --store SCBD                               # incremental, one store
 *   npx tsx sync/quinos.ts --backfill [--from 2025-01-01] [--to ...]  # one-off historical load
 *
 * Flags: --dry-run (no writes; prints net sales + field list), --dump-raw (write raw JSON to _private/quinos-raw/)
 *
 * Env (required, no fallbacks): QUINOS_CLOUD_EMAIL, QUINOS_CLOUD_PASSWORD,
 *   NEXT_PUBLIC_SUPABASE_URL, SERVICE_SUPABASE_KEY (or SUPABASE_SERVICE_ROLE_KEY) — DB vars only needed without --dry-run.
 *
 * Incremental: per store, start = (last ok sync_runs.max_source_date − 2 days) so late voids/edits are re-pulled;
 * end = today (WIB). Everything is upserted on natural keys, so re-runs are idempotent.
 */
import { config as loadEnv } from 'dotenv'
import axios, { type AxiosInstance } from 'axios'
import { createHash } from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { createQuinosSession, type QuinosCredentials } from '../src/lib/finance/quinos'

loadEnv({ path: '.env.local' })

// ───────────────────────── config ─────────────────────────
const REPORT_BASE = 'https://quinoscloud.com/cloud/reports'
const THROTTLE_MS = 400
const MAX_RETRIES = 3
const LOOKBACK_DAYS = 2
const BACKFILL_FROM = '2025-01-01'
const FALLBACK_STORES = ['BSD', 'LA.PIAZZA', 'SCBD', 'SMB', 'SMB GOLD LOUNGE', 'MKG', 'KEM.TOWER']

interface Args {
  dryRun: boolean
  dumpRaw: boolean
  backfill: boolean
  store?: string
  date?: string
  from?: string
  to?: string
}

function parseArgs(argv: string[]): Args {
  const get = (name: string) => {
    const i = argv.indexOf(`--${name}`)
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined
  }
  return {
    dryRun: argv.includes('--dry-run'),
    dumpRaw: argv.includes('--dump-raw'),
    backfill: argv.includes('--backfill'),
    store: get('store'),
    date: get('date'),
    from: get('from'),
    to: get('to'),
  }
}

function requireEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`Missing required env var ${name}`)
  return v
}

// ───────────────────────── dates (WIB) ─────────────────────────
function todayWIB(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)
}
function addDays(d: string, n: number): string {
  const t = new Date(`${d}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + n)
  return t.toISOString().slice(0, 10)
}
function* eachDay(from: string, to: string): Generator<string> {
  for (let d = from; d <= to; d = addDays(d, 1)) yield d
}
/** Quinos URLs use YYYY-M-D without leading zeros (same as fetchQuinosRevenue). */
function quinosDate(d: string): string {
  const [y, m, day] = d.split('-').map(s => String(parseInt(s, 10)))
  return `${y}-${m}-${day}`
}
/** Quinos timestamps are WIB wall-clock "YYYY-MM-DD HH:MM:SS". */
function toTimestamptz(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(v)) return null
  return `${v.replace(' ', 'T')}+07:00`
}

// ───────────────────────── value helpers ─────────────────────────
type Row = Record<string, unknown>
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : parseFloat(String(v))
  return Number.isFinite(n) ? n : null
}
/** First present key wins — Quinos field names are not documented, so we accept known aliases. */
const pick = (o: Row | undefined, ...keys: string[]): unknown => {
  if (!o) return undefined
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]
  return undefined
}
const str = (v: unknown): string | null => (v === undefined || v === null || v === '' ? null : String(v).trim())
const truthy = (v: unknown): boolean => v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true'
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

// ───────────────────────── Quinos client ─────────────────────────
class QuinosClient {
  private cookies: string[] = []
  private http: AxiosInstance = axios.create({ maxRedirects: 0, validateStatus: s => s >= 200 && s < 400, timeout: 60_000 })
  constructor(private creds: QuinosCredentials) {}

  async login(): Promise<void> {
    this.cookies = await createQuinosSession(this.creds)
  }

  /** GET a report; re-login on redirect/HTML (expired session); 3 retries with backoff. */
  async report(endpoint: string, date: string, store: string): Promise<unknown> {
    const qd = quinosDate(date)
    const url = `${REPORT_BASE}/${endpoint}/${qd}/${qd}/${encodeURIComponent(store)}`
    let lastErr: unknown
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      await sleep(THROTTLE_MS)
      try {
        const res = await this.http.get(url, {
          headers: { Cookie: this.cookies.join('; '), 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        })
        const expired = res.status === 302 || (typeof res.data === 'string' && /<form|login/i.test(res.data))
        if (expired) {
          await this.login()
          throw new Error('session expired, re-logged in')
        }
        if (typeof res.data === 'string') throw new Error(`non-JSON response: ${res.data.slice(0, 120)}`)
        return res.data
      } catch (e) {
        lastErr = e
        if (attempt < MAX_RETRIES) await sleep(2 ** attempt * 1000)
      }
    }
    throw new Error(`Quinos ${endpoint} ${store} ${date} failed: ${(lastErr as Error)?.message}`)
  }
}

// ───────────────────────── mapping ─────────────────────────
interface ParsedDay {
  bills: Row[]
  lines: Row[]
  voids: Row[]
  menu: Row[]
  parsedNet: number
  sourceNet: number | null
  billFields: string[]
  lineFields: string[]
  summaryFields: string[]
}

function mapDay(store: string, date: string, detail: unknown, summary: unknown): ParsedDay {
  const entries = Array.isArray(detail) ? (detail as Row[]) : []
  const bills: Row[] = []
  const lines: Row[] = []
  const voids: Row[] = []
  const menu = new Map<string, Row>()
  const billFields = new Set<string>()
  const lineFields = new Set<string>()
  let parsedNet = 0

  for (const entry of entries) {
    const t = (entry.Transaction ?? {}) as Row
    Object.keys(t).forEach(k => billFields.add(k))
    const billId = str(pick(t, 'id', 'transaction_id', 'bill_no', 'code'))
    if (!billId) continue
    const isVoid = truthy(pick(t, 'is_void', 'void', 'is_cancel', 'cancelled'))
    const discount = num(pick(t, 'discount', 'total_discount')) ?? 0
    const service = num(pick(t, 'service_charge', 'service')) ?? 0
    const tax = num(pick(t, 'tax', 'total_tax')) ?? 0
    const rounding = num(pick(t, 'rounding')) ?? 0
    const gross = num(pick(t, 'subtotal', 'gross', 'sub_total'))
    // Net sales = sales after discount, before service & tax (to be confirmed against Quinos UI).
    const net = num(pick(t, 'net_sales', 'netsales', 'net')) ?? (gross !== null ? gross - discount : null)
    if (!isVoid && net !== null) parsedNet += net

    const rawLines = (Array.isArray(entry.TransactionLine) ? entry.TransactionLine : []) as Row[]
    const payments: Array<{ code: string; amount: number }> = []
    rawLines.forEach((l, idx) => {
      Object.keys(l).forEach(k => lineFields.add(k))
      const payCode = str(pick(l, 'payment_code'))
      if (payCode) {
        payments.push({ code: payCode, amount: num(pick(l, 'amount')) ?? 0 })
        return
      }
      const lineVoid = truthy(pick(l, 'is_void', 'void', 'is_cancel'))
      const itemCode = str(pick(l, 'item_code', 'menu_code', 'product_code', 'item_id')) ?? `line-${idx}`
      const itemName = str(pick(l, 'item_name', 'name', 'menu_name', 'description'))
      const category = str(pick(l, 'department_code', 'category', 'department'))
      const qty = num(pick(l, 'qty', 'quantity')) ?? 0
      const amount = num(pick(l, 'revenue', 'amount', 'total')) ?? 0
      const lineDisc = num(pick(l, 'discount')) ?? 0
      const lineNo = num(pick(l, 'line_no', 'seq', 'id')) ?? idx + 1
      const voidReason = str(pick(l, 'void_reason', 'cancel_reason', 'reason'))
      lines.push({
        pos: 'quinos', store_code: store, bill_id: billId, line_no: lineNo,
        item_code: itemCode, item_name: itemName, category, qty,
        unit_price: num(pick(l, 'price', 'unit_price')), discount: lineDisc, amount,
        is_void: lineVoid, void_reason: voidReason, remark: str(pick(l, 'remark', 'note', 'notes')), raw: l,
      })
      if (lineVoid) {
        voids.push({
          pos: 'quinos', store_code: store, business_date: date,
          voided_at: toTimestamptz(pick(l, 'void_time', 'modified', 'updated_at')),
          cashier_code: str(pick(l, 'void_by', 'staff_code', 'cashier')) ?? str(pick(t, 'staff_code', 'cashier_code')),
          approver_code: str(pick(l, 'approved_by', 'approver')),
          bill_id: billId, item_code: itemCode, item_name: itemName, qty, amount, reason: voidReason,
          stage: null, // Quinos stage mapping TBD once void fields are seen in real data
          source_key: createHash('sha1').update(`${billId}|${lineNo}|${itemCode}`).digest('hex'),
          raw: l,
        })
      } else if (!isVoid) {
        const m = menu.get(itemCode) ?? {
          pos: 'quinos', store_code: store, business_date: date, item_code: itemCode,
          item_name: itemName, category, qty: 0, gross: 0, discount: 0, net: 0,
        }
        m.qty = (m.qty as number) + qty
        m.gross = (m.gross as number) + amount
        m.discount = (m.discount as number) + lineDisc
        m.net = (m.net as number) + amount - lineDisc
        menu.set(itemCode, m)
      }
    })

    bills.push({
      pos: 'quinos', store_code: store, bill_id: billId, business_date: date,
      open_at: toTimestamptz(pick(t, 'open_time', 'created', 'start_time')),
      close_at: toTimestamptz(pick(t, 'close_time', 'closed', 'end_time', 'modified')),
      sales_type: str(pick(t, 'sales_type', 'order_type', 'type')),
      table_name: str(pick(t, 'table_name', 'table')),
      pax: num(pick(t, 'pax', 'guest', 'covers')),
      cashier_code: str(pick(t, 'staff_code', 'cashier_code', 'cashier', 'staff_id')),
      gross, discount, service_charge: service, tax, rounding, net,
      payment_summary: payments,
      is_void: isVoid,
      void_reason: str(pick(t, 'void_reason', 'cancel_reason')),
      customer_code: str(pick(t, 'customer_code', 'member_code')),
      customer_name: str(pick(t, 'customer_name', 'member_name')),
      shift: str(pick(t, 'shift', 'shift_code')),
      raw: t,
    })
  }

  // Report's own total, for reconciliation (same summary endpoint the finance page uses).
  const sumT = (Array.isArray(summary) ? ((summary[0] as Row)?.Transaction as Row) : undefined) ?? {}
  const sourceNet = num(pick(sumT, 'net_sales', 'netsales', 'net'))
    ?? (num(pick(sumT, 'subtotal', 'gross')) !== null ? (num(pick(sumT, 'subtotal', 'gross')) as number) - (num(pick(sumT, 'discount')) ?? 0) : null)

  return {
    bills, lines, voids, menu: [...menu.values()], parsedNet, sourceNet,
    billFields: [...billFields].sort(), lineFields: [...lineFields].sort(), summaryFields: Object.keys(sumT).sort(),
  }
}

// ───────────────────────── DB ─────────────────────────
async function upsertChunked(db: SupabaseClient, table: string, rows: Row[], onConflict: string): Promise<number> {
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from(table).upsert(rows.slice(i, i + 500), { onConflict })
    if (error) throw new Error(`${table} upsert: ${error.message}`)
  }
  return rows.length
}

async function storesToSync(db: SupabaseClient | null, only?: string): Promise<string[]> {
  if (only) return [only]
  if (!db) return FALLBACK_STORES
  const { data, error } = await db.from('stores').select('code').eq('pos', 'quinos').eq('include_in_ceo', true)
  if (error) throw new Error(`stores: ${error.message}`)
  return (data ?? []).map(r => r.code as string)
}

async function startDate(db: SupabaseClient, store: string): Promise<string> {
  const { data } = await db.from('sync_runs').select('max_source_date')
    .eq('source', 'quinos').eq('store_code', store).eq('status', 'ok')
    .not('max_source_date', 'is', null).order('max_source_date', { ascending: false }).limit(1)
  const last = data?.[0]?.max_source_date as string | undefined
  return last ? addDays(last, -LOOKBACK_DAYS) : addDays(todayWIB(), -LOOKBACK_DAYS)
}

// ───────────────────────── main ─────────────────────────
const fmtRp = (n: number | null) => (n === null ? '—' : `Rp ${Math.round(n).toLocaleString('id-ID')}`)

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const creds: QuinosCredentials = { email: requireEnv('QUINOS_CLOUD_EMAIL'), password: requireEnv('QUINOS_CLOUD_PASSWORD') }
  const db = args.dryRun
    ? null
    : createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
        process.env.SERVICE_SUPABASE_KEY || requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
        { auth: { persistSession: false } })

  const quinos = new QuinosClient(creds)
  await quinos.login()

  const stores = await storesToSync(db, args.store)
  const today = todayWIB()
  let failures = 0

  for (const store of stores) {
    const from = args.date ?? args.from ?? (args.backfill ? BACKFILL_FROM : db ? await startDate(db, store) : addDays(today, -LOOKBACK_DAYS))
    const to = args.date ?? args.to ?? today
    const mode = args.backfill ? 'backfill' : args.date || args.from ? 'manual' : 'incremental'

    let runId: number | null = null
    if (db) {
      const { data, error } = await db.from('sync_runs')
        .insert({ source: 'quinos', store_code: store, mode, date_from: from, date_to: to }).select('id').single()
      if (error) throw new Error(`sync_runs insert: ${error.message}`)
      runId = data.id as number
    }

    let rows = 0
    let maxDate: string | null = null
    let srcTotal = 0
    let parsedTotal = 0
    try {
      for (const date of eachDay(from, to)) {
        const detail = await quinos.report('getTransactionDetailReport', date, store)
        const summary = await quinos.report('getTransactionSummaryReport', date, store)
        if (args.dumpRaw) {
          const dir = path.join('_private', 'quinos-raw')
          fs.mkdirSync(dir, { recursive: true })
          fs.writeFileSync(path.join(dir, `${store}_${date}_detail.json`), JSON.stringify(detail, null, 2))
          fs.writeFileSync(path.join(dir, `${store}_${date}_summary.json`), JSON.stringify(summary, null, 2))
        }
        const day = mapDay(store, date, detail, summary)
        parsedTotal += day.parsedNet
        srcTotal += day.sourceNet ?? 0

        if (args.dryRun) {
          const activeBills = day.bills.filter(b => !b.is_void).length
          console.log(`\n${store} · ${date}`)
          console.log(`  Net sales (parsed from bills): ${fmtRp(day.parsedNet)}`)
          console.log(`  Net sales (Quinos summary)   : ${fmtRp(day.sourceNet)}`)
          console.log(`  Bills: ${activeBills} active, ${day.bills.length - activeBills} void · lines ${day.lines.length} · voided lines ${day.voids.length} · menu items ${day.menu.length}`)
          console.log(`  Transaction fields    : ${day.billFields.join(', ') || '(none)'}`)
          console.log(`  TransactionLine fields: ${day.lineFields.join(', ') || '(none)'}`)
          console.log(`  Summary fields        : ${day.summaryFields.join(', ') || '(none)'}`)
          continue
        }

        rows += await upsertChunked(db!, 'pos_bills', day.bills, 'pos,store_code,bill_id')
        rows += await upsertChunked(db!, 'pos_bill_lines', day.lines, 'pos,store_code,bill_id,line_no')
        rows += await upsertChunked(db!, 'pos_voids', day.voids, 'pos,store_code,source_key')
        rows += await upsertChunked(db!, 'pos_menu_daily', day.menu, 'pos,store_code,business_date,item_code')
        if (day.bills.length > 0) maxDate = date
        console.log(`${store} ${date}: ${day.bills.length} bills, net ${fmtRp(day.parsedNet)} (Quinos ${fmtRp(day.sourceNet)})`)
      }

      const mismatch = Math.abs(srcTotal - parsedTotal) > 1
      if (db && runId !== null) {
        await db.from('sync_runs').update({
          finished_at: new Date().toISOString(), status: mismatch ? 'mismatch' : 'ok',
          max_source_date: maxDate, rows_upserted: rows, source_total: srcTotal, parsed_total: parsedTotal,
        }).eq('id', runId)
      }
      if (mismatch) console.warn(`⚠ ${store}: parsed ${fmtRp(parsedTotal)} ≠ Quinos ${fmtRp(srcTotal)}`)
    } catch (e) {
      failures++
      const msg = (e as Error).message
      console.error(`✗ ${store}: ${msg}`)
      if (db && runId !== null) {
        await db.from('sync_runs').update({ finished_at: new Date().toISOString(), status: 'error', error: msg, rows_upserted: rows }).eq('id', runId)
      }
    }
  }

  if (failures > 0) process.exit(1)
}

main().catch(e => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
