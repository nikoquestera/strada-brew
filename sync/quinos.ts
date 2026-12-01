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
import { rebuildDaily } from './lib/daily'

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
    const url = endpoint === 'getTransactionDetailReport'
      ? `${REPORT_BASE}/${endpoint}/${qd}/${encodeURIComponent(store)}/` // detail: single date (from/to form returns [])
      : `${REPORT_BASE}/${endpoint}/${qd}/${qd}/${encodeURIComponent(store)}`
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
  // Field names confirmed against live getTransactionDetailReport output (BSD 2026-11-30).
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
    const billId = str(t.id) // global Quinos id; t.transaction_id is the per-POS receipt number (kept in raw)
    if (!billId) continue
    const isVoid = truthy(t.void_transaction)
    const gross = num(t.subtotal) ?? 0
    const discount = num(t.discount) ?? 0
    const net = gross - discount // Quinos "net sales" = subtotal − discount (matches summary report)
    if (!isVoid) parsedNet += net

    const rawLines = (Array.isArray(entry.TransactionLine) ? entry.TransactionLine : []) as Row[]
    const payments: Array<{ code: string; amount: number }> = []
    const discounts: Array<{ code: string; amount: number }> = []
    let lineNo = 0
    for (const l of rawLines) {
      Object.keys(l).forEach(k => lineFields.add(k))
      if (str(l.payment_code)) { payments.push({ code: str(l.payment_code)!, amount: num(l.amount) ?? 0 }); continue }
      if (str(l.discount_code)) { discounts.push({ code: str(l.discount_code)!, amount: num(l.amount) ?? 0 }); continue }
      lineNo++
      const itemCode = str(l.item_code) ?? `NOCODE:${str(l.description) ?? lineNo}`
      const qty = num(l.quantity) ?? 0
      const unitPrice = num(l.unit_price) ?? 0
      const amount = num(l.amount) ?? qty * unitPrice
      lines.push({
        pos: 'quinos', store_code: store, bill_id: billId, line_no: lineNo,
        item_code: itemCode, item_name: str(l.description), category: null, // category needs the Quinos item master
        qty, unit_price: unitPrice, discount: 0, amount,
        is_void: isVoid, void_reason: isVoid ? str(t.void_reason) : null, remark: str(l.remark), raw: l,
      })
      if (!isVoid) {
        const m = menu.get(itemCode) ?? {
          pos: 'quinos', store_code: store, business_date: date, item_code: itemCode,
          item_name: str(l.description), category: null, qty: 0, gross: 0, discount: 0, net: 0,
        }
        m.qty = (m.qty as number) + qty
        m.gross = (m.gross as number) + amount
        m.net = (m.net as number) + amount // bill-level discounts are not allocated to items
        menu.set(itemCode, m)
      }
    }

    if (isVoid) {
      // Whole-bill void. Line-level cancels need the Quinos void/cancel report (TODO: find endpoint).
      voids.push({
        pos: 'quinos', store_code: store, business_date: date,
        voided_at: toTimestamptz(t.close_time ?? t.submit_time),
        cashier_code: str(t.cashier_code), approver_code: null,
        bill_id: billId, item_code: null, item_name: null, qty: null, amount: net,
        reason: str(t.void_reason), stage: payments.length ? 'after_payment' : null,
        source_key: createHash('sha1').update(`bill|${billId}`).digest('hex'), raw: t,
      })
    }

    bills.push({
      pos: 'quinos', store_code: store, bill_id: billId, business_date: str(t.date) ?? date,
      open_at: toTimestamptz(t.open_time), close_at: toTimestamptz(t.close_time),
      sales_type: str(t.sales_type), table_name: str(t.table_name), pax: num(t.pax),
      cashier_code: str(t.cashier_code),
      gross, discount, service_charge: num(t.service_charge) ?? 0,
      tax: (num(t.tax1) ?? 0) + (num(t.tax2) ?? 0), rounding: num(t.rounding) ?? 0, net,
      payment_summary: { payments, discounts },
      is_void: isVoid, void_reason: str(t.void_reason),
      customer_code: str(t.customer_code), customer_name: str(t.customer_name),
      shift: str(t.shift), raw: t,
    })
  }

  const sumT = (Array.isArray(summary) ? ((summary[0] as Row)?.Transaction as Row) : undefined) ?? {}
  const sourceNet = num(sumT.subtotal) !== null ? (num(sumT.subtotal) as number) - (num(sumT.discount) ?? 0) : null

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

      if (db) await rebuildDaily(db, from, to)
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
