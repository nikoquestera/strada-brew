/**
 * sync-solis — Semarang (CV PRI) from Solis web reports into pos_bills / pos_voids / pos_menu_daily.
 *
 * Usage:
 *   npx tsx sync/solis.ts --dry-run --date 2026-11-30          # test one day, no DB writes
 *   npx tsx sync/solis.ts                                     # incremental (last ok − 2 days → today)
 *   npx tsx sync/solis.ts --backfill [--from 2025-01-01] [--to ...]
 *
 * Env (no fallbacks): SOLIS_BASE_URL (…/_webreport/wr/), SOLIS_EMAIL, SOLIS_PASSWORD,
 *   NEXT_PUBLIC_SUPABASE_URL + SERVICE_SUPABASE_KEY (or SUPABASE_SERVICE_ROLE_KEY) unless --dry-run.
 *
 * Reports (GET filter forms only — NEVER call report_export, it emails reports):
 *   report_payment_list  one row per payment, capped at 5,000 rows → pulled in 7-day windows, fail if ≥ 4,990
 *   report_menusales     pulled per day (start = end) so Semarang gets daily menu mix
 *   report_cancelvoid    transaction view with menu detail, 7-day windows
 * Each report is reconciled against its own footer total; > Rp 1 difference → sync_runs.status = 'mismatch'.
 *
 * Solis has no per-bill net sales: pos_bills.net stays null and daily net sales come from menusales
 * (subtotal + additional − item disc − bill disc), which is what the Solis UI calls Total.
 */
import { config as loadEnv } from 'dotenv'
import * as cheerio from 'cheerio'
import { createHash } from 'crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { rebuildDaily } from './lib/daily'

loadEnv({ path: '.env.local', quiet: true })

const STORE_CODE = 'SEMARANG'
const SOLIS_STORE_PARAM = 'MQ==' // CV. Panen Raya Indonesia
const WINDOW_DAYS = 7
const ROW_CAP_GUARD = 4990
const LOOKBACK_DAYS = 2
const BACKFILL_FROM = '2025-01-01'
const THROTTLE_MS = 400
const MAX_RETRIES = 3

type Row = Record<string, unknown>

// ───────────────────────── helpers ─────────────────────────
function requireEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`Missing required env var ${name}`)
  return v
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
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
function* windows(from: string, to: string): Generator<[string, string]> {
  for (let s = from; s <= to; s = addDays(s, WINDOW_DAYS)) {
    const e = addDays(s, WINDOW_DAYS - 1)
    yield [s, e < to ? e : to]
  }
}
/** "IDR 22,229,845" → 22229845 ; "-IDR 1,000" / "IDR -1,000" → -1000 */
function idr(v: string | undefined): number {
  if (!v) return 0
  const neg = v.includes('-')
  const n = parseFloat(v.replace(/[^0-9.]/g, '')) || 0
  return neg ? -n : n
}
const MONTHS: Record<string, string> = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Mei: '05', Jun: '06', Jul: '07', Aug: '08', Agu: '08', Sep: '09', Oct: '10', Okt: '10', Nov: '11', Dec: '12', Des: '12' }
/** "30 Nov 2026" → "2026-11-30" */
function solisDate(v: string): string | null {
  const m = v.trim().match(/^(\d{1,2}) (\w{3}) (\d{4})$/)
  if (!m || !MONTHS[m[2]]) return null
  return `${m[3]}-${MONTHS[m[2]]}-${m[1].padStart(2, '0')}`
}
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex')
const fmtRp = (n: number | null) => (n === null ? '—' : `Rp ${Math.round(n).toLocaleString('id-ID')}`)

/** All tables in a page as arrays of trimmed cell texts. */
function tables(html: string): string[][][] {
  const $ = cheerio.load(html)
  return $('table').toArray().map(t =>
    $(t).find('tr').toArray().map(tr => $(tr).find('th,td').toArray().map(c => $(c).text().replace(/\s+/g, ' ').trim())),
  )
}
function findTable(html: string, firstHeader: string): string[][] {
  const t = tables(html).find(rows => rows[0]?.[0] === firstHeader)
  if (!t) throw new Error(`table with header "${firstHeader}" not found`)
  return t
}

// ───────────────────────── Solis client ─────────────────────────
class SolisClient {
  private cookie = ''
  constructor(private base: string, private user: string, private pass: string) {
    if (!this.base.endsWith('/')) this.base += '/'
  }

  private absorb(res: Response) {
    const set = res.headers.getSetCookie?.() ?? []
    const jar = new Map(this.cookie.split('; ').filter(Boolean).map(c => [c.split('=')[0], c] as [string, string]))
    for (const c of set) {
      const kv = c.split(';')[0]
      jar.set(kv.split('=')[0], kv)
    }
    this.cookie = [...jar.values()].join('; ')
  }

  async login(): Promise<void> {
    this.cookie = ''
    this.absorb(await fetch(this.base, { redirect: 'manual' }))
    const body = new URLSearchParams({ txt_username: this.user, txt_password: this.pass, ref_url: '' })
    const res = await fetch(`${this.base}login/authenticate`, {
      method: 'POST', redirect: 'manual', body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: this.cookie },
    })
    this.absorb(res)
    const loc = res.headers.get('location') ?? ''
    if (res.status !== 303 && res.status !== 302) throw new Error(`Solis login failed: HTTP ${res.status}`)
    if (/login/i.test(loc)) throw new Error('Solis login rejected (redirected back to login)')
  }

  async report(name: 'report_payment_list' | 'report_menusales' | 'report_cancelvoid', params: Record<string, string>): Promise<string> {
    const qs = new URLSearchParams({ store: SOLIS_STORE_PARAM, ...params })
    let lastErr: unknown
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      await sleep(THROTTLE_MS)
      try {
        const res = await fetch(`${this.base}${name}?${qs}`, { redirect: 'manual', headers: { Cookie: this.cookie } })
        const html = res.status === 200 ? await res.text() : ''
        if (res.status !== 200 || html.includes('name="txt_password"')) {
          await this.login()
          throw new Error(`session expired (HTTP ${res.status}), re-logged in`)
        }
        return html
      } catch (e) {
        lastErr = e
        if (attempt < MAX_RETRIES) await sleep(2 ** attempt * 1000)
      }
    }
    throw new Error(`Solis ${name} ${JSON.stringify(params)} failed: ${(lastErr as Error)?.message}`)
  }
}

// ───────────────────────── parsers ─────────────────────────
interface Reconciled { sourceTotal: number; parsedTotal: number }

/** Payment list → one pos_bills row per bill code (payments aggregated). */
function parsePaymentList(html: string): { bills: Row[]; rowCount: number; rec: Reconciled } {
  // Columns: Code, Date, Time, Store, Customer, Cashier, Type, Amount, Paid, Change, Total
  const rows = findTable(html, 'Code').slice(1)
  const footer = rows.find(r => r[0]?.startsWith('#'))
  const data = rows.filter(r => r.length >= 11 && /^\d+$/.test(r[0]))
  const bills = new Map<string, Row>()
  let parsed = 0
  for (const r of data) {
    const [code, date, time, , customer, cashier, type, amount, paid, change, total] = r
    const d = solisDate(date)
    if (!d) throw new Error(`unparseable Solis date "${date}" for bill ${code}`)
    // On split-payment bills `Amount` repeats the full bill amount on every row; `Total` is this payment's share.
    const share = idr(total)
    parsed += share
    const b = bills.get(code) ?? {
      pos: 'solis', store_code: STORE_CODE, bill_id: code, business_date: d,
      open_at: null, close_at: `${d}T${time}+07:00`, sales_type: null, table_name: null, pax: null,
      cashier_code: cashier || null, gross: null, discount: null, service_charge: null, tax: null, rounding: null,
      net: null, // not available per bill in Solis — daily net comes from menusales
      payment_summary: { payments: [] as Array<{ code: string; amount: number; paid: number; change: number }> },
      is_void: false, void_reason: null, customer_code: null, customer_name: customer || null, shift: null,
      raw: { rows: [] as string[][], paid_total: 0, bill_amount: 0 },
    }
    ;(b.payment_summary as { payments: unknown[] }).payments.push({ code: type, amount: share, tendered: idr(paid), change: idr(change) })
    const raw = b.raw as { rows: string[][]; paid_total: number; bill_amount: number }
    raw.rows.push(r)
    raw.paid_total += share
    raw.bill_amount = idr(amount)
    bills.set(code, b)
  }
  // Footer: ['# 128 Bill Transaction', '# 10 Type Payment', Amount, Paid, Change, Total] — reconcile on Total.
  const sourceTotal = footer ? idr(footer[5]) : 0
  return { bills: [...bills.values()], rowCount: data.length, rec: { sourceTotal, parsedTotal: parsed } }
}

/** Menu sales for one day → pos_menu_daily rows. */
function parseMenuSales(html: string, date: string): { menu: Row[]; rec: Reconciled } {
  // Columns: Menu, Qty, Subtotal, Additional, Disc Item, Disc Bill, Total. "# Category" rows set the category;
  // rows with an empty Menu cell are category subtotals, and the last one is the grand total.
  const rows = findTable(html, 'Menu').slice(1)
  if (rows.length === 1 && /no data/i.test(rows[0][0] ?? '')) return { menu: [], rec: { sourceTotal: 0, parsedTotal: 0 } }
  const menu = new Map<string, Row>()
  let category: string | null = null
  let parsed = 0
  let grand = 0
  for (const r of rows) {
    if (r.length === 1 && r[0].startsWith('#')) { category = r[0].replace(/^#\s*/, ''); continue }
    if (r.length < 7) continue
    if (r[0] === '') { grand = idr(r[6]); continue } // subtotal / grand total row (last one wins)
    const [name, qty, subtotal, additional, discItem, discBill, total] = r
    const net = idr(total)
    parsed += net
    const key = `${category ?? ''}|${name}`
    const m = menu.get(key) ?? {
      pos: 'solis', store_code: STORE_CODE, business_date: date,
      item_code: name, // Solis report has no item code; name is the key (category prefixed on clash below)
      item_name: name, category, qty: 0, gross: 0, discount: 0, net: 0,
    }
    m.qty = (m.qty as number) + (parseFloat(qty) || 0)
    m.gross = (m.gross as number) + idr(subtotal) + idr(additional)
    m.discount = (m.discount as number) + idr(discItem) + idr(discBill)
    m.net = (m.net as number) + net
    menu.set(key, m)
  }
  // Same menu name under two categories would collide on the PK → disambiguate with the category.
  const byCode = new Map<string, number>()
  for (const m of menu.values()) byCode.set(m.item_code as string, (byCode.get(m.item_code as string) ?? 0) + 1)
  for (const m of menu.values()) if ((byCode.get(m.item_code as string) ?? 0) > 1) m.item_code = `${m.category}::${m.item_name}`
  return { menu: [...menu.values()], rec: { sourceTotal: grand, parsedTotal: parsed } }
}

/** Cancel/void (transaction view, detail=1) → pos_voids rows, one per menu line (or one per bill if no menu). */
function parseCancelVoid(html: string): Row[] {
  const t = tables(html).find(rows => rows[0]?.[0] === 'Code' && rows[0]?.includes('Desciption'))
  if (!t) return []
  const out: Row[] = []
  let bill: { code: string; date: string; time: string; customer: string; loss: number; desc: string } | null = null
  let menuLines = 0
  const flushEmpty = () => {
    if (bill && menuLines === 0) out.push(voidRow(bill, null, 0, bill.loss, 0))
  }
  for (const r of t.slice(1)) {
    if (/^\d+$/.test(r[0] ?? '')) {
      flushEmpty()
      const d = solisDate(r[2] ?? '')
      if (!d) continue
      bill = { code: r[0], date: d, time: r[3], customer: r[4], loss: idr(r[6]), desc: r[7] ?? '' }
      menuLines = 0
    } else if (bill && r[0] === '' && r[1] && r[1] !== 'Menu' && r[1] !== '- No Menu -') {
      menuLines++
      out.push(voidRow(bill, r[1], parseFloat(r[2]) || 0, idr(r[3]), menuLines, r[4]))
    }
  }
  flushEmpty()
  return out
}

function voidRow(
  bill: { code: string; date: string; time: string; customer: string; loss: number; desc: string },
  item: string | null, qty: number, amount: number, idx: number, lineDesc?: string,
): Row {
  // Description: "Cancel : 2026-11-04, TES, by : Riska F"  /  "Void : …"
  const desc = lineDesc || bill.desc
  const m = desc.match(/^(Cancel|Void)\s*:\s*[^,]*,\s*(.*?),\s*by\s*:\s*(.+)$/i)
  return {
    pos: 'solis', store_code: STORE_CODE, business_date: bill.date,
    voided_at: `${bill.date}T${bill.time}+07:00`,
    cashier_code: m?.[3]?.trim() ?? null, approver_code: null,
    bill_id: bill.code, item_code: item, item_name: item, qty, amount,
    reason: m?.[2]?.trim() || null,
    stage: null, // Solis "Cancel" vs "Void" kept in raw.kind; stage mapping to be confirmed with ops
    source_key: sha1(`${bill.code}|${idx}|${item ?? ''}|${desc}`),
    raw: { kind: m?.[1]?.toLowerCase() ?? null, description: desc, customer: bill.customer },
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

async function startDate(db: SupabaseClient): Promise<string> {
  const { data } = await db.from('sync_runs').select('max_source_date')
    .eq('source', 'solis').eq('store_code', STORE_CODE).eq('status', 'ok')
    .not('max_source_date', 'is', null).order('max_source_date', { ascending: false }).limit(1)
  const last = data?.[0]?.max_source_date as string | undefined
  return last ? addDays(last, -LOOKBACK_DAYS) : addDays(todayWIB(), -LOOKBACK_DAYS)
}

// ───────────────────────── main ─────────────────────────
function arg(name: string): string | undefined {
  const a = process.argv
  const i = a.indexOf(`--${name}`)
  return i >= 0 && a[i + 1] && !a[i + 1].startsWith('--') ? a[i + 1] : undefined
}

async function main() {
  const dryRun = process.argv.includes('--dry-run')
  const backfill = process.argv.includes('--backfill')
  const solis = new SolisClient(requireEnv('SOLIS_BASE_URL'), requireEnv('SOLIS_EMAIL'), requireEnv('SOLIS_PASSWORD'))
  const db = dryRun ? null : createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
    process.env.SERVICE_SUPABASE_KEY || requireEnv('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })

  const today = todayWIB()
  const from = arg('date') ?? arg('from') ?? (backfill ? BACKFILL_FROM : db ? await startDate(db) : addDays(today, -LOOKBACK_DAYS))
  const to = arg('date') ?? arg('to') ?? today
  const mode = backfill ? 'backfill' : arg('date') || arg('from') ? 'manual' : 'incremental'

  await solis.login()

  let runId: number | null = null
  if (db) {
    const { data, error } = await db.from('sync_runs')
      .insert({ source: 'solis', store_code: STORE_CODE, mode, date_from: from, date_to: to }).select('id').single()
    if (error) throw new Error(`sync_runs insert: ${error.message}`)
    runId = data.id as number
  }

  const mismatches: string[] = []
  let rows = 0
  let maxDate: string | null = null
  let srcTotal = 0
  let parsedTotal = 0
  const check = (label: string, rec: Reconciled) => {
    srcTotal += rec.sourceTotal
    parsedTotal += rec.parsedTotal
    if (Math.abs(rec.sourceTotal - rec.parsedTotal) > 1) mismatches.push(`${label}: report ${fmtRp(rec.sourceTotal)} ≠ parsed ${fmtRp(rec.parsedTotal)}`)
  }

  try {
    // 1) payment list + cancel/void in 7-day windows
    for (const [ws, we] of windows(from, to)) {
      const pl = parsePaymentList(await solis.report('report_payment_list', { start: ws, end: we, type: '-00-' }))
      if (pl.rowCount >= ROW_CAP_GUARD) throw new Error(`payment list ${ws}..${we} returned ${pl.rowCount} rows (≥ ${ROW_CAP_GUARD}); Solis caps at 5,000 — shrink WINDOW_DAYS`)
      check(`payment_list ${ws}..${we}`, pl.rec)
      const voids = parseCancelVoid(await solis.report('report_cancelvoid', { start: ws, end: we, show: '0', status: '-00-', detail: '1' }))
      for (const b of pl.bills) if (!maxDate || (b.business_date as string) > maxDate) maxDate = b.business_date as string

      if (dryRun) {
        console.log(`window ${ws}..${we}: ${pl.bills.length} bills (${pl.rowCount} payment rows), paid ${fmtRp(pl.rec.parsedTotal)} (report ${fmtRp(pl.rec.sourceTotal)}), cancel/void lines ${voids.length}`)
        continue
      }
      rows += await upsertChunked(db!, 'pos_bills', pl.bills, 'pos,store_code,bill_id')
      rows += await upsertChunked(db!, 'pos_voids', voids, 'pos,store_code,source_key')
    }

    // 2) menu sales per day → daily net sales + menu mix
    for (const d of eachDay(from, to)) {
      const ms = parseMenuSales(await solis.report('report_menusales', { start: d, end: d, category: '-00-', menu: '', show: '0' }), d)
      check(`menusales ${d}`, ms.rec)
      if (dryRun) {
        console.log(`\nSEMARANG · ${d}`)
        console.log(`  Net sales (menusales Total, parsed): ${fmtRp(ms.rec.parsedTotal)}`)
        console.log(`  Net sales (menusales grand total)  : ${fmtRp(ms.rec.sourceTotal)}`)
        console.log(`  Menu items: ${ms.menu.length}`)
        continue
      }
      rows += await upsertChunked(db!, 'pos_menu_daily', ms.menu, 'pos,store_code,business_date,item_code')
      console.log(`SEMARANG ${d}: net ${fmtRp(ms.rec.parsedTotal)} (Solis ${fmtRp(ms.rec.sourceTotal)}), ${ms.menu.length} items`)
    }

    if (db) await rebuildDaily(db, from, to)
    if (mismatches.length) console.warn(`⚠ reconciliation mismatches:\n  ${mismatches.join('\n  ')}`)
    else console.log('✓ all report totals reconcile')
    if (db && runId !== null) {
      await db.from('sync_runs').update({
        finished_at: new Date().toISOString(), status: mismatches.length ? 'mismatch' : 'ok',
        max_source_date: maxDate, rows_upserted: rows, source_total: srcTotal, parsed_total: parsedTotal,
        error: mismatches.length ? mismatches.slice(0, 20).join('\n') : null,
      }).eq('id', runId)
    }
  } catch (e) {
    const msg = (e as Error).message
    if (db && runId !== null) {
      await db.from('sync_runs').update({ finished_at: new Date().toISOString(), status: 'error', error: msg, rows_upserted: rows }).eq('id', runId)
    }
    throw e
  }
}

main().catch(e => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
