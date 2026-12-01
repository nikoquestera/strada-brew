import type Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Tanya Strada tools. Read-only and whitelisted: every query goes through the signed-in user's
 * Supabase client (RLS: ceo/admin), selects only listed columns of listed views, and is parameterised.
 * No free-form SQL.
 */

type Dim = string
interface ViewSpec {
  label: string
  dateCol: string
  dims: Dim[]                 // groupable / filterable text columns
  measures: string[]          // numeric columns
  maxDays: number             // guard: large views need a narrow range
  page: string                // dashboard page that shows the same data
  note: string
}

export const VIEWS: Record<string, ViewSpec> = {
  ceo_sales_daily: {
    label: 'Penjualan harian per outlet', dateCol: 'business_date', maxDays: 800, page: '/dashboard/ceo/performa',
    dims: ['store_code', 'entity', 'pos'],
    measures: ['net_sales', 'gross_sales', 'discount', 'bills', 'pax', 'void_count', 'void_amount',
      'net_before_11', 'net_11_14', 'net_14_17', 'net_17_close', 'daily_target'],
    note: 'One row per store per business day. net_sales = after discount, before tax/service. pax is empty for SEMARANG (Solis). daily_target is mostly not set yet.',
  },
  ceo_cashier_daily: {
    label: 'Kasir harian', dateCol: 'business_date', maxDays: 400, page: '/dashboard/ceo/kasir',
    dims: ['store_code', 'cashier_code'],
    measures: ['bills', 'net', 'discount', 'discounted_bills', 'refunds', 'voids', 'void_amount', 'voids_no_reason'],
    note: 'One row per store, day and cashier code.',
  },
  ceo_menu_daily: {
    label: 'Penjualan menu harian', dateCol: 'business_date', maxDays: 92, page: '/dashboard/ceo/menu',
    dims: ['store_code', 'pos', 'item_code', 'item_name', 'category'],
    measures: ['qty', 'gross', 'discount', 'net'],
    note: 'One row per store, day and item. Quinos rows have no category. The same item has different item_code in Quinos and Solis (SEMARANG): group by item_name to combine.',
  },
  ceo_attach_day: {
    label: 'Attach rate harian', dateCol: 'business_date', maxDays: 800, page: '/dashboard/ceo/menu',
    dims: ['store_code'], measures: ['drink_bills', 'with_food', 'with_cake'],
    note: 'Bills containing a drink, and how many of those also had food / cake. No SEMARANG.',
  },
  review_queue_all: {
    label: 'Antrean review (anomali)', dateCol: 'business_date', maxDays: 800, page: '/dashboard/ceo',
    dims: ['origin', 'rule_code', 'severity', 'store_code', 'status'], measures: [],
    note: 'Anomaly items. status open/acknowledged/resolved/dismissed. Use count.',
  },
}

const FNS = ['sum', 'avg', 'min', 'max', 'count'] as const
type Fn = (typeof FNS)[number]
const DERIVED = ['month', 'weekday'] as const
const WEEKDAY = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu']
const ROW_CAP = 60000

export const TOOLS: Anthropic.Tool[] = [
  {
    name: 'query_metrics',
    description: [
      'Aggregate one whitelisted view over a date range. Returns grouped rows plus the source used.',
      'Views: ' + Object.entries(VIEWS).map(([k, v]) => `${k} (${v.label}; dims: ${v.dims.join(', ')}; measures: ${v.measures.join(', ') || '—'}; max ${v.maxDays} days; ${v.note})`).join(' | '),
      'group_by may also use "business_date", "month" (YYYY-MM) or "weekday" (Indonesian day name).',
      'For ratios compute from sums yourself: ATV = sum(net_sales)/sum(bills); APC = sum(net_sales)/sum(pax); discount % = sum(discount)/sum(gross_sales); void % = sum(void_amount)/(sum(net_sales)+sum(void_amount)). Never average a percentage column.',
      'count needs no column.',
    ].join('\n'),
    input_schema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: Object.keys(VIEWS) },
        date_from: { type: 'string', description: 'YYYY-MM-DD inclusive (business date, WIB)' },
        date_to: { type: 'string', description: 'YYYY-MM-DD inclusive' },
        stores: { type: 'array', items: { type: 'string' }, description: 'store codes; omit for all' },
        where: { type: 'object', additionalProperties: { type: 'string' }, description: 'exact-match filters on dims, e.g. {"cashier_code":"ANI"}; item_name matches case-insensitive substring' },
        group_by: { type: 'array', items: { type: 'string' } },
        measures: {
          type: 'array',
          items: { type: 'object', properties: { fn: { type: 'string', enum: [...FNS] }, column: { type: 'string' } }, required: ['fn'] },
        },
        order_by: { type: 'string', description: 'measure label like "sum_net_sales" or a group_by column; prefix "-" for descending' },
        limit: { type: 'integer', description: 'max rows returned (default 50, max 200)' },
      },
      required: ['view', 'date_from', 'date_to', 'measures'],
    },
  },
  {
    name: 'get_bill',
    description: 'Full receipt: header, item lines and voids for one bill.',
    input_schema: {
      type: 'object',
      properties: { pos: { type: 'string', enum: ['quinos', 'solis'] }, store: { type: 'string' }, bill_id: { type: 'string' } },
      required: ['pos', 'store', 'bill_id'],
    },
  },
  {
    name: 'list_review_items',
    description: 'List individual anomaly / review items (newest first) with title and detail. Use query_metrics on review_queue_all for counts.',
    input_schema: {
      type: 'object',
      properties: {
        status: { type: 'array', items: { type: 'string', enum: ['open', 'acknowledged', 'resolved', 'dismissed'] } },
        severity: { type: 'array', items: { type: 'string', enum: ['high', 'med', 'low'] } },
        stores: { type: 'array', items: { type: 'string' } },
        rule_code: { type: 'string' },
        date_from: { type: 'string' }, date_to: { type: 'string' },
        limit: { type: 'integer', description: 'default 20, max 50' },
      },
    },
  },
  {
    name: 'draft_task',
    description: 'Prepare a task (ceo_tasks) for the user to confirm. It is NOT saved: the panel shows a "Simpan tugas" button. Only use when the user asks for a task / follow-up.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' }, detail: { type: 'string' }, store_code: { type: 'string' },
        owner: { type: 'string' }, due_date: { type: 'string', description: 'YYYY-MM-DD' },
        priority: { type: 'string', enum: ['high', 'med', 'low'] },
      },
      required: ['title'],
    },
  },
]

export interface Source { view: string; label: string; filters: string; href: string | null; rows: number }
export interface TaskDraft { title: string; detail?: string; store_code?: string; owner?: string; due_date?: string; priority?: 'high' | 'med' | 'low' }
export interface ToolOutcome { content: string; source?: Source; draft?: TaskDraft; isError?: boolean }

const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1

function pageHref(spec: ViewSpec, from: string, to: string, stores?: string[]): string {
  const q = new URLSearchParams({ period: 'custom', from, to })
  if (stores?.length) q.set('stores', stores.join(','))
  return `${spec.page}?${q}`
}

async function queryMetrics(db: SupabaseClient, input: Record<string, unknown>): Promise<ToolOutcome> {
  const viewName = String(input.view)
  const spec = VIEWS[viewName]
  if (!spec) return { content: `Unknown view ${viewName}`, isError: true }
  const from = input.date_from, to = input.date_to
  if (!isDate(from) || !isDate(to) || from > to) return { content: 'date_from/date_to must be YYYY-MM-DD with from <= to', isError: true }
  if (daysBetween(from, to) > spec.maxDays) return { content: `Range too long for ${viewName}: max ${spec.maxDays} days. Split into smaller ranges.`, isError: true }

  const stores = Array.isArray(input.stores) ? (input.stores as unknown[]).map(String) : undefined
  const where = (input.where && typeof input.where === 'object' ? input.where : {}) as Record<string, unknown>
  const groupBy = (Array.isArray(input.group_by) ? input.group_by : []).map(String)
  const measures = (Array.isArray(input.measures) ? input.measures : []) as Array<{ fn: Fn; column?: string }>

  for (const g of groupBy) {
    if (!spec.dims.includes(g) && g !== spec.dateCol && !(DERIVED as readonly string[]).includes(g)) return { content: `Cannot group ${viewName} by ${g}. Allowed: ${[...spec.dims, spec.dateCol, ...DERIVED].join(', ')}`, isError: true }
  }
  for (const k of Object.keys(where)) if (!spec.dims.includes(k)) return { content: `Cannot filter ${viewName} on ${k}. Allowed: ${spec.dims.join(', ')}`, isError: true }
  if (!measures.length) return { content: 'At least one measure is required', isError: true }
  for (const m of measures) {
    if (!FNS.includes(m.fn)) return { content: `Unknown fn ${m.fn}`, isError: true }
    if (m.fn !== 'count' && (!m.column || !spec.measures.includes(m.column))) return { content: `Measure column ${m.column} not allowed on ${viewName}. Allowed: ${spec.measures.join(', ')}`, isError: true }
  }

  const cols = new Set<string>([spec.dateCol, ...groupBy.filter(g => !(DERIVED as readonly string[]).includes(g)), ...Object.keys(where)])
  for (const m of measures) if (m.column) cols.add(m.column)

  const rows: Record<string, unknown>[] = []
  for (let off = 0; off < ROW_CAP; off += 1000) {
    let q = db.from(viewName).select([...cols].join(',')).gte(spec.dateCol, from).lte(spec.dateCol, to)
    if (stores?.length) q = q.in('store_code', stores)
    for (const [k, v] of Object.entries(where)) q = k === 'item_name' ? q.ilike(k, `%${String(v)}%`) : q.eq(k, String(v))
    if (viewName === 'review_queue_all' && !groupBy.includes('origin') && where.origin === undefined) q = q.eq('origin', 'brew')
    const { data, error } = await q.order(spec.dateCol).range(off, off + 999)
    if (error) return { content: `Query failed: ${error.message}`, isError: true }
    rows.push(...((data ?? []) as unknown as Record<string, unknown>[]))
    if (!data || data.length < 1000) break
  }
  const truncated = rows.length >= ROW_CAP

  const keyOf = (r: Record<string, unknown>) => groupBy.map(g => {
    const d = String(r[spec.dateCol] ?? '')
    if (g === 'month') return d.slice(0, 7)
    if (g === 'weekday') return WEEKDAY[new Date(`${d}T00:00:00Z`).getUTCDay()]
    return String(r[g] ?? '—')
  })
  const groups = new Map<string, { key: string[]; vals: number[][]; n: number }>()
  for (const r of rows) {
    const key = keyOf(r)
    const id = JSON.stringify(key)
    let g = groups.get(id)
    if (!g) { g = { key, vals: measures.map(() => []), n: 0 }; groups.set(id, g) }
    g.n++
    measures.forEach((m, i) => { if (m.column && r[m.column] !== null && r[m.column] !== undefined) g!.vals[i].push(Number(r[m.column])) })
  }
  const labels = measures.map(m => (m.fn === 'count' ? 'count' : `${m.fn}_${m.column}`))
  const agg = (fn: Fn, v: number[], n: number): number | null => {
    if (fn === 'count') return n
    if (!v.length) return null
    if (fn === 'sum') return v.reduce((a, b) => a + b, 0)
    if (fn === 'avg') return v.reduce((a, b) => a + b, 0) / v.length
    if (fn === 'min') return Math.min(...v)
    return Math.max(...v)
  }
  let out = [...groups.values()].map(g => {
    const o: Record<string, string | number | null> = {}
    groupBy.forEach((c, i) => { o[c] = g.key[i] })
    measures.forEach((m, i) => { const x = agg(m.fn, g.vals[i], g.n); o[labels[i]] = x === null ? null : Math.round(x * 100) / 100 })
    o.days_or_rows = g.n
    return o
  })
  const ob = typeof input.order_by === 'string' ? input.order_by : groupBy.length ? groupBy[0] : undefined
  if (ob) {
    const desc = ob.startsWith('-'), k = ob.replace(/^-/, '')
    out.sort((a, b) => {
      const x = a[k], y = b[k]
      if (x === y) return 0
      if (x === null || x === undefined) return 1
      if (y === null || y === undefined) return -1
      return (x < y ? -1 : 1) * (desc ? -1 : 1)
    })
  }
  const total = out.length
  const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 200)
  out = out.slice(0, limit)

  const filters = [`${from} s/d ${to}`, stores?.length ? `outlet ${stores.join(', ')}` : 'semua outlet', ...Object.entries(where).map(([k, v]) => `${k}=${v}`)].join(' · ')
  const source: Source = { view: viewName, label: spec.label, filters, href: pageHref(spec, from, to, stores), rows: rows.length }
  if (!rows.length) return { content: JSON.stringify({ rows: [], note: 'No data for these filters. Say the data is not available; do not estimate.' }), source }
  return {
    content: JSON.stringify({ rows: out, groups_total: total, groups_shown: out.length, source_rows: rows.length, truncated, latest_date_in_data: rows[rows.length - 1]?.[spec.dateCol] }),
    source,
  }
}

async function getBill(db: SupabaseClient, input: Record<string, unknown>): Promise<ToolOutcome> {
  const pos = String(input.pos), store = String(input.store), bill = String(input.bill_id)
  const [b, l, v] = await Promise.all([
    db.from('pos_bills').select('pos, store_code, bill_id, business_date, open_at, close_at, sales_type, table_name, pax, cashier_code, gross, discount, service_charge, tax, net, payment_summary, is_void, void_reason').eq('pos', pos).eq('store_code', store).eq('bill_id', bill).maybeSingle(),
    db.from('pos_bill_lines').select('line_no, item_code, item_name, qty, unit_price, discount, amount, is_void, void_reason, remark').eq('pos', pos).eq('store_code', store).eq('bill_id', bill).order('line_no'),
    db.from('pos_voids').select('voided_at, cashier_code, approver_code, item_name, qty, amount, reason, stage').eq('pos', pos).eq('store_code', store).eq('bill_id', bill),
  ])
  if (b.error) return { content: `Query failed: ${b.error.message}`, isError: true }
  if (!b.data) return { content: 'Bill not found.', isError: true }
  const href = `/dashboard/ceo/bill/${pos}/${encodeURIComponent(store)}/${encodeURIComponent(bill)}`
  return {
    content: JSON.stringify({ bill: b.data, lines: l.data ?? [], voids: v.data ?? [] }),
    source: { view: 'pos_bills', label: 'Struk', filters: `${store} · bill ${bill}`, href, rows: 1 },
  }
}

async function listReviewItems(db: SupabaseClient, input: Record<string, unknown>): Promise<ToolOutcome> {
  let q = db.from('review_queue_all').select('id, origin, rule_code, severity, store_code, business_date, subject_type, subject_id, title, status, assignee', { count: 'exact' }).eq('origin', 'brew')
  const arr = (k: string) => (Array.isArray(input[k]) ? (input[k] as unknown[]).map(String) : undefined)
  const status = arr('status'), sev = arr('severity'), stores = arr('stores')
  if (status?.length) q = q.in('status', status)
  if (sev?.length) q = q.in('severity', sev)
  if (stores?.length) q = q.in('store_code', stores)
  if (typeof input.rule_code === 'string') q = q.eq('rule_code', input.rule_code)
  if (isDate(input.date_from)) q = q.gte('business_date', input.date_from)
  if (isDate(input.date_to)) q = q.lte('business_date', input.date_to)
  const limit = Math.min(Math.max(Number(input.limit) || 20, 1), 50)
  const { data, error, count } = await q.order('business_date', { ascending: false }).order('created_at', { ascending: false }).limit(limit)
  if (error) return { content: `Query failed: ${error.message}`, isError: true }
  const filters = [status?.join('/') ?? 'semua status', sev?.join('/'), stores?.join(', '), input.rule_code, input.date_from && `${input.date_from} s/d ${input.date_to ?? ''}`].filter(Boolean).join(' · ')
  return {
    content: JSON.stringify({ total: count, shown: data?.length ?? 0, items: data ?? [] }),
    source: { view: 'review_queue_all', label: 'Antrean review', filters, href: '/dashboard/ceo', rows: data?.length ?? 0 },
  }
}

export async function runTool(db: SupabaseClient, name: string, input: unknown): Promise<ToolOutcome> {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  try {
    if (name === 'query_metrics') return await queryMetrics(db, i)
    if (name === 'get_bill') return await getBill(db, i)
    if (name === 'list_review_items') return await listReviewItems(db, i)
    if (name === 'draft_task') {
      if (typeof i.title !== 'string' || !i.title.trim()) return { content: 'title is required', isError: true }
      const draft: TaskDraft = {
        title: i.title.trim(), detail: typeof i.detail === 'string' ? i.detail : undefined,
        store_code: typeof i.store_code === 'string' ? i.store_code : undefined, owner: typeof i.owner === 'string' ? i.owner : undefined,
        due_date: isDate(i.due_date) ? i.due_date : undefined,
        priority: i.priority === 'high' || i.priority === 'med' || i.priority === 'low' ? i.priority : undefined,
      }
      return { content: 'Draft shown to the user with a "Simpan tugas" button. It is not saved until they click it. Tell them so.', draft }
    }
    return { content: `Unknown tool ${name}`, isError: true }
  } catch (e) {
    return { content: `Tool error: ${e instanceof Error ? e.message : String(e)}`, isError: true }
  }
}
