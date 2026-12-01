/**
 * Every customer complaint becomes a task (Niko, 1 Dec 2026: "all customer review and input are necessary to be fixed").
 * Reviews: ≤3★, negative tone, or sensitive (hygiene / food safety / staff conduct) — even a 4–5★ review with a complaint.
 * Mentions: relevant and negative or needing a response. Positive reviews get no task; they are answered on Reputasi.
 * Idempotent: unique (source, source_id).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

const todayWIB = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10)

export function reviewNeedsFix(r: { rating: number | null; sentiment?: number | null; severity?: string | null; sensitive?: boolean }): boolean {
  return (r.rating ?? 5) <= 3 || (r.sentiment ?? 0) < 0 || r.severity === 'high' || r.severity === 'med' || !!r.sensitive
}

export async function createCustomerTask(db: SupabaseClient, t: {
  source: 'review' | 'mention'; sourceId: string; storeCode: string | null; title: string; detail: string; high: boolean
}): Promise<boolean> {
  const { error } = await db.from('ceo_tasks').upsert({
    title: t.title.slice(0, 200), detail: t.detail.slice(0, 4000), source: t.source, source_id: t.sourceId,
    store_code: t.storeCode, priority: t.high ? 'high' : 'med',
    due_date: addDays(todayWIB(), t.high ? 1 : 3), created_by: 'system',
  }, { onConflict: 'source,source_id', ignoreDuplicates: true })
  if (error) throw new Error(`ceo_tasks: ${error.message}`)
  return true
}
