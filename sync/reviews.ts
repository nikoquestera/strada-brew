/**
 * reviews — Google Places Details (legacy): 5 newest reviews + rating/count per store (spec §3.4 layer 1).
 * Dedupe on sha256(store|author|time|text). Claude classifies; ≤3★ or sensitive → review_queue (RV1).
 * Daily rating snapshot in review_snapshots. Needs GOOGLE_PLACES_API_KEY.
 *   npx tsx sync/reviews.ts
 * Layer 2 (history backfill / overflow) goes through a ReviewProvider (Outscraper or SerpApi) — needs REVIEWS_PROVIDER_API_KEY.
 */
import { config as loadEnv } from 'dotenv'
import { createHash } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { classifyReview } from './lib/classify'
import { createCustomerTask, reviewNeedsFix } from './lib/customerTasks'

loadEnv({ path: '.env.local', quiet: true })

interface PlaceReview { author_name?: string; rating?: number; text?: string; time?: number; language?: string; author_url?: string }
interface PlaceDetails { status: string; error_message?: string; result?: { rating?: number; user_ratings_total?: number; reviews?: PlaceReview[] } }

/** Layer 2 adapter (not wired to a vendor yet: pick Outscraper or SerpApi by price when the key exists). */
export interface ReviewProvider {
  name: string
  fetchAll(placeId: string, since?: Date): Promise<Array<{ id: string; author: string | null; rating: number | null; text: string | null; created_at: string; language?: string }>>
}

const todayWIB = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)
const hash = (...p: Array<string | number | null | undefined>) => createHash('sha256').update(p.map(x => x ?? '').join('|')).digest('hex')

async function main() {
  const key = process.env.GOOGLE_PLACES_API_KEY
  if (!key) { console.log('reviews: GOOGLE_PLACES_API_KEY is not set — nothing to do.'); return }
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, (process.env.SERVICE_SUPABASE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)!, { auth: { persistSession: false } })
  const { data: run } = await db.from('sync_runs').insert({ source: 'reviews', mode: 'incremental' }).select('id').single()
  const { data: stores } = await db.from('stores').select('code, gbp_location_id').eq('include_in_ceo', true).not('gbp_location_id', 'is', null)

  const errors: string[] = []
  let inserted = 0, flagged = 0, tasks = 0
  for (const s of stores ?? []) {
    const u = new URL('https://maps.googleapis.com/maps/api/place/details/json')
    u.search = new URLSearchParams({ place_id: s.gbp_location_id, fields: 'reviews,rating,user_ratings_total', reviews_sort: 'newest', reviews_no_translations: 'true', key }).toString()
    let d: PlaceDetails
    try { d = await (await fetch(u)).json() as PlaceDetails } catch (e) { errors.push(`${s.code}: ${e instanceof Error ? e.message : e}`); continue }
    if (d.status !== 'OK' || !d.result) { errors.push(`${s.code}: ${d.status} ${d.error_message ?? ''}`.trim()); continue }

    await db.from('review_snapshots').upsert({ store_code: s.code, snapshot_date: todayWIB(), rating: d.result.rating ?? null, ratings_total: d.result.user_ratings_total ?? null })

    const reviews = d.result.reviews ?? []
    let newHere = 0
    for (const r of reviews) {
      const created = r.time ? new Date(r.time * 1000).toISOString() : new Date().toISOString()
      const h = hash(s.code, r.author_name, r.time, r.text)
      const { data: exists } = await db.from('reviews').select('id').eq('dedupe_hash', h).maybeSingle()
      if (exists) continue
      newHere++
      let c = null
      try { c = await classifyReview({ store: s.code, rating: r.rating ?? null, text: r.text ?? null, author: r.author_name ?? null }) } catch (e) { errors.push(`classify ${s.code}: ${e instanceof Error ? e.message : e}`) }
      const { data: ins, error } = await db.from('reviews').insert({
        store_code: s.code, source: 'google_places', dedupe_hash: h, author: r.author_name ?? null, rating: r.rating ?? null,
        text: r.text ?? null, language: r.language ?? null, created_at: created,
        sentiment: c?.sentiment ?? null, themes: c?.themes ?? null, severity: c?.severity ?? null, reply_draft: c?.reply_draft ?? null,
        classified_at: c ? new Date().toISOString() : null, raw: r,
      }).select('id').single()
      if (error) { errors.push(`insert ${s.code}: ${error.message}`); continue }
      inserted++
      // Every complaint → a task for the outlet (also 4–5★ reviews that contain one).
      if (reviewNeedsFix({ rating: r.rating ?? null, sentiment: c?.sentiment, severity: c?.severity, sensitive: c?.sensitive })) {
        const high = !!c?.sensitive || (r.rating ?? 5) <= 2 || c?.severity === 'high'
        try {
          await createCustomerTask(db, {
            source: 'review', sourceId: ins.id, storeCode: s.code, high,
            title: `Tindak lanjut review ${r.rating ?? '?'}★ ${s.code}${c?.themes?.length ? ` (${c.themes.join(', ')})` : ''}`,
            detail: `${r.author_name ?? 'Pelanggan'} · ${created.slice(0, 10)}\n"${r.text ?? '(tanpa teks)'}"\n\nPerbaiki penyebabnya di outlet, lalu balas review di halaman Reputasi.`,
          })
          tasks++
        } catch (e) { errors.push(`task ${s.code}: ${e instanceof Error ? e.message : e}`) }
      }
      if ((r.rating ?? 5) <= 3 || c?.sensitive) {
        flagged++
        await db.from('review_queue').upsert({
          rule_code: 'RV1', severity: c?.sensitive || (r.rating ?? 5) <= 2 ? 'high' : 'med', store_code: s.code, business_date: created.slice(0, 10),
          subject_type: 'review', subject_id: ins.id, title: `Review ${r.rating ?? '?'}★ ${s.code}: ${(r.text ?? '(tanpa teks)').slice(0, 140)}`,
          detail: { author: r.author_name, rating: r.rating, themes: c?.themes, sensitive: c?.sensitive }, evidence_url: r.author_url ?? null,
        }, { onConflict: 'rule_code,subject_type,subject_id,business_date', ignoreDuplicates: true })
      }
    }
    // All 5 returned reviews unseen → we may have missed some between polls: needs a layer-2 gap check.
    if (reviews.length >= 5 && newHere === reviews.length) errors.push(`${s.code}: all 5 newest reviews were new — possible overflow, run the provider gap-check`)
  }

  await db.from('sync_runs').update({
    finished_at: new Date().toISOString(), status: errors.length && !inserted ? 'error' : 'ok', rows_upserted: inserted,
    error: errors.length ? errors.join(' | ').slice(0, 2000) : null,
  }).eq('id', run?.id)
  console.log(`reviews: ${inserted} new, ${flagged} to review queue, ${tasks} tasks`)
  for (const e of errors) console.log(`  ! ${e}`)
}
main()
