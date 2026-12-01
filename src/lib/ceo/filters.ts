/**
 * Global CEO filter state, kept in the URL so any view can be shared.
 *   ?entity=all|KTN|PRI  &stores=BSD,MKG  &period=today|yesterday|wtd|mtd|qtd|ytd|custom  &from=&to=  &cmp=prev|sss|ly|target
 */

export type Period = 'today' | 'yesterday' | 'wtd' | 'mtd' | 'qtd' | 'ytd' | 'custom'
export type Compare = 'prev' | 'sss' | 'ly' | 'target'
export type Entity = 'all' | 'KTN' | 'PRI'

export interface CeoFilters {
  entity: Entity
  stores: string[]          // empty = all
  period: Period
  from: string              // YYYY-MM-DD inclusive
  to: string
  cmp: Compare
  /** comparison ranges; 'sss' = 4 ranges (avg of the same weekdays over the previous 4 weeks), 'target' = none */
  cmpRanges: Array<[string, string]>
  days: number
}

export const PERIOD_LABEL: Record<Period, string> = {
  today: 'Hari ini', yesterday: 'Kemarin', wtd: 'Minggu ini', mtd: 'Bulan ini', qtd: 'Kuartal ini', ytd: 'Tahun ini', custom: 'Custom',
}
export const COMPARE_LABEL: Record<Compare, string> = {
  prev: 'vs periode lalu', sss: 'vs rata-rata 4 minggu', ly: 'vs tahun lalu', target: 'vs target',
}

export function todayWIB(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)
}
export function addDays(d: string, n: number): string {
  const t = new Date(`${d}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + n)
  return t.toISOString().slice(0, 10)
}
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
}
const isDate = (s: string | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s)

function periodRange(p: Period, today: string, from?: string, to?: string): [string, string] {
  const d = new Date(`${today}T00:00:00Z`)
  const y = d.getUTCFullYear()
  const m = d.getUTCMonth()
  switch (p) {
    case 'today': return [today, today]
    case 'yesterday': { const y1 = addDays(today, -1); return [y1, y1] }
    case 'wtd': { const dow = (d.getUTCDay() + 6) % 7; return [addDays(today, -dow), today] } // Monday start
    case 'mtd': return [`${today.slice(0, 7)}-01`, today]
    case 'qtd': return [new Date(Date.UTC(y, Math.floor(m / 3) * 3, 1)).toISOString().slice(0, 10), today]
    case 'ytd': return [`${y}-01-01`, today]
    case 'custom': {
      const f = isDate(from) ? from : addDays(today, -6)
      const t = isDate(to) ? to : today
      return f <= t ? [f, t] : [t, f]
    }
  }
}

type SP = Record<string, string | string[] | undefined>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

export function parseFilters(sp: SP, defaults: { period?: Period } = {}): CeoFilters {
  const today = todayWIB()
  const entityRaw = one(sp.entity)
  const entity: Entity = entityRaw === 'KTN' || entityRaw === 'PRI' ? entityRaw : 'all'
  const stores = (one(sp.stores) ?? '').split(',').map(s => s.trim()).filter(Boolean)
  const periodRaw = one(sp.period) as Period | undefined
  let period: Period = periodRaw && periodRaw in PERIOD_LABEL ? periodRaw : defaults.period ?? 'mtd'
  let [from, to] = periodRange(period, today, one(sp.from), one(sp.to))
  // On the 1st–2nd of a month "Bulan ini" holds at most a day of (partly synced) data: open on last month instead.
  if (!periodRaw && period === 'mtd' && Number(today.slice(8, 10)) <= 2) {
    period = 'custom'
    to = addDays(`${today.slice(0, 7)}-01`, -1)
    from = `${to.slice(0, 7)}-01`
  }
  const cmpRaw = one(sp.cmp) as Compare | undefined
  const cmp: Compare = cmpRaw && cmpRaw in COMPARE_LABEL ? cmpRaw : 'sss'
  const days = daysBetween(from, to)

  let cmpRanges: Array<[string, string]> = []
  if (cmp === 'prev') cmpRanges = [[addDays(from, -days), addDays(from, -1)]]
  if (cmp === 'ly') cmpRanges = [[addDays(from, -364), addDays(to, -364)]] // 52 weeks: same weekdays
  if (cmp === 'sss') cmpRanges = [7, 14, 21, 28].map(k => [addDays(from, -k), addDays(to, -k)] as [string, string])

  return { entity, stores, period, from, to, cmp, cmpRanges, days }
}

/** Serialise filters back to a query string, overriding some keys. */
export function filterQuery(f: Pick<CeoFilters, 'entity' | 'stores' | 'period' | 'from' | 'to' | 'cmp'>, over: Partial<Record<string, string>> = {}): string {
  const q = new URLSearchParams()
  if (f.entity !== 'all') q.set('entity', f.entity)
  if (f.stores.length) q.set('stores', f.stores.join(','))
  q.set('period', f.period)
  if (f.period === 'custom') { q.set('from', f.from); q.set('to', f.to) }
  q.set('cmp', f.cmp)
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined || v === '') q.delete(k)
    else q.set(k, v)
  }
  return q.toString()
}
