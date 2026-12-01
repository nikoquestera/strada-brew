import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import type { CeoFilters } from './filters'

/** All CEO reads go through the signed-in user's client, so RLS (ceo/admin only) applies. */
export async function ceoDb(): Promise<SupabaseClient> {
  return createClient()
}

export interface StoreRow {
  code: string
  name: string
  entity: 'KTN' | 'PRI'
  pos: 'quinos' | 'solis'
  city: string | null
  daily_target: number | null
  hours: Record<string, [string, string][] | null> | null
  gbp_location_id: string | null
}

export interface SalesDay {
  store_code: string
  entity: string
  pos: string
  business_date: string
  net_sales: number | null
  gross_sales: number | null
  discount: number | null
  discount_pct: number | null
  bills: number | null
  pax: number | null
  atv: number | null
  apc: number | null
  void_count: number
  void_amount: number
  void_pct: number | null
  daily_target: number | null
  achievement_pct: number | null
  sss4_avg_net: number | null
  sss4_days: number | null
  vs_sss4_pct: number | null
  last_bill_at: string | null
}

export interface QueueItem {
  origin: 'brew' | 'finance'
  id: string
  created_at: string
  rule_code: string
  severity: 'high' | 'med' | 'low'
  store_code: string | null
  business_date: string | null
  subject_type: string
  subject_id: string
  title: string
  detail: Record<string, unknown>
  status: string
  assignee: string | null
}

/** PostgREST returns at most 1,000 rows per request — page through. */
export async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let page = 0; page < 50; page++) {
    const { data, error } = await build(page * 1000, page * 1000 + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

export async function getStores(db: SupabaseClient): Promise<StoreRow[]> {
  const { data, error } = await db.from('stores')
    .select('code, name, entity, pos, city, daily_target, hours, gbp_location_id')
    .eq('include_in_ceo', true).not('code', 'is', null).order('sort_order')
  if (error) throw new Error(`stores: ${error.message}`)
  return (data ?? []) as StoreRow[]
}

/** Store codes selected by the entity + outlet filters. */
export function selectedStores(stores: StoreRow[], f: Pick<CeoFilters, 'entity' | 'stores'>): string[] {
  return stores
    .filter(s => f.entity === 'all' || s.entity === f.entity)
    .filter(s => f.stores.length === 0 || f.stores.includes(s.code))
    .map(s => s.code)
}

export async function getSales(db: SupabaseClient, codes: string[], from: string, to: string): Promise<SalesDay[]> {
  if (codes.length === 0) return []
  return fetchAll<SalesDay>((a, b) => db.from('ceo_sales_daily').select('*')
    .in('store_code', codes).gte('business_date', from).lte('business_date', to)
    .order('business_date').order('store_code').range(a, b))
}

export interface Freshness {
  source: string
  label: string
  lastOk: string | null
  stale: boolean
  connected: boolean
}

/** Per-source "data s/d" — stale = no successful sync in 2 h (only flagged 07:00–23:00 WIB). */
export async function getFreshness(db: SupabaseClient): Promise<Freshness[]> {
  const sources: Array<[string, string, boolean]> = [
    ['quinos', 'Quinos', true], ['solis', 'Solis', true], ['accurate', 'Accurate', false], ['reviews', 'Reviews', Boolean(process.env.GOOGLE_PLACES_API_KEY)], ['mentions', 'Mentions', true],
  ]
  const { data } = await db.from('sync_runs').select('source, finished_at').eq('status', 'ok')
    .in('source', ['quinos', 'solis', 'accurate', 'reviews', 'mentions']).order('finished_at', { ascending: false }).limit(200)
  const hourWIB = new Date(Date.now() + 7 * 3600_000).getUTCHours()
  const openHours = hourWIB >= 7 && hourWIB < 23
  return sources.map(([source, label, connected]) => {
    const lastOk = (data ?? []).find(r => r.source === source)?.finished_at ?? null
    const stale = connected && openHours && (!lastOk || Date.now() - Date.parse(lastOk) > 2 * 3600_000)
    return { source, label, lastOk, stale, connected }
  })
}

/** Sum of a numeric field over rows. */
export function sum<T>(rows: T[], pick: (r: T) => number | null | undefined): number {
  return rows.reduce((a, r) => a + Number(pick(r) ?? 0), 0)
}

/** Parse a review subject id "pos:store:bill" into a receipt link. */
export function billHref(subjectId: string): string | null {
  const [pos, store, ...rest] = subjectId.split(':')
  if (!pos || !store || rest.length === 0) return null
  return `/dashboard/ceo/bill/${encodeURIComponent(pos)}/${encodeURIComponent(store)}/${encodeURIComponent(rest.join(':'))}`
}
