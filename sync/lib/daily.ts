import type { SupabaseClient } from '@supabase/supabase-js'

function addDays(d: string, n: number): string {
  const t = new Date(`${d}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + n)
  return t.toISOString().slice(0, 10)
}

/** Iterate [from, to] in chunks of `days` (inclusive) — keeps each RPC under the API statement timeout. */
export function* chunks(from: string, to: string, days: number): Generator<[string, string]> {
  for (let s = from; s <= to; s = addDays(s, days)) {
    const e = addDays(s, days - 1)
    yield [s, e < to ? e : to]
  }
}

/** Rebuild ceo_store_day / ceo_cashier_day / ceo_attach_day for the range (delete + insert per chunk; safe to re-run). */
export async function rebuildDaily(db: SupabaseClient, from: string, to: string, chunkDays = 14): Promise<number> {
  let storeDays = 0
  for (const [s, e] of chunks(from, to, chunkDays)) {
    const { data, error } = await db.rpc('ceo_rebuild_daily', { p_from: s, p_to: e })
    if (error) throw new Error(`ceo_rebuild_daily ${s}..${e}: ${error.message}`)
    storeDays += (data as Array<{ store_days: number }>)?.[0]?.store_days ?? 0
  }
  // Attach rate (Menu page): smaller chunks, the bill-line join is heavier.
  for (const [s, e] of chunks(from, to, 7)) {
    const { error } = await db.rpc('ceo_rebuild_attach', { p_from: s, p_to: e })
    if (error) throw new Error(`ceo_rebuild_attach ${s}..${e}: ${error.message}`)
  }
  return storeDays
}
