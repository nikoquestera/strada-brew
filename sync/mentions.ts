/**
 * mentions — Google News RSS + GDELT DOC API → mentions (dedupe by URL hash), classified by Claude.
 * Relevant negative / needs-response items go to review_queue (MN1). No API key needed for either source.
 *   npx tsx sync/mentions.ts            # last 7 days (Google News) / 3 months (GDELT on first run)
 */
import { config as loadEnv } from 'dotenv'
import { createHash } from 'node:crypto'
import * as cheerio from 'cheerio'
import { createClient } from '@supabase/supabase-js'
import { classifyMention } from './lib/classify'
import { createCustomerTask } from './lib/customerTasks'

loadEnv({ path: '.env.local', quiet: true })

const QUERIES = ['"Strada Coffee"', '"Strada Kopi"', '"Kopi Strada"']
const UA = 'Mozilla/5.0 (compatible; BREW-mentions/1.0)'
interface Item { source: string; url: string; title: string | null; snippet: string | null; publisher: string | null; published_at: string | null }

const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const strip = (html: string | null | undefined) => (html ? cheerio.load(html).text().replace(/\s+/g, ' ').trim() : null)

async function googleNews(q: string): Promise<Item[]> {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=id&gl=ID&ceid=ID:id`
  const res = await fetch(url, { headers: { 'User-Agent': UA } })
  if (!res.ok) throw new Error(`Google News ${res.status}`)
  const $ = cheerio.load(await res.text(), { xml: true })
  return $('item').toArray().map(el => {
    const i = $(el)
    return {
      source: 'google_news', url: i.find('link').text().trim(), title: i.find('title').text().trim() || null,
      snippet: strip(i.find('description').text()), publisher: i.find('source').text().trim() || null,
      published_at: i.find('pubDate').text() ? new Date(i.find('pubDate').text()).toISOString() : null,
    }
  })
}

async function gdelt(q: string): Promise<Item[]> {
  await new Promise(r => setTimeout(r, 6000)) // GDELT allows ~1 request per 5 s
  const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(q)}&mode=ArtList&format=json&maxrecords=75&timespan=3months&sort=DateDesc`
  const res = await fetch(url, { headers: { 'User-Agent': UA } })
  if (!res.ok) throw new Error(`GDELT ${res.status}`)
  const text = await res.text()
  if (!text.trim().startsWith('{')) return [] // GDELT returns plain text for empty / throttled queries
  const j = JSON.parse(text) as { articles?: Array<{ url: string; title: string; seendate: string; domain: string }> }
  return (j.articles ?? []).map(a => ({
    source: 'gdelt', url: a.url, title: a.title, snippet: null, publisher: a.domain,
    published_at: /^\d{8}T\d{6}Z$/.test(a.seendate) ? `${a.seendate.slice(0, 4)}-${a.seendate.slice(4, 6)}-${a.seendate.slice(6, 8)}T${a.seendate.slice(9, 11)}:${a.seendate.slice(11, 13)}:00Z` : null,
  }))
}

async function main() {
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, (process.env.SERVICE_SUPABASE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)!, { auth: { persistSession: false } })
  const { data: run } = await db.from('sync_runs').insert({ source: 'mentions', mode: 'incremental' }).select('id').single()

  const items: Item[] = []
  const errors: string[] = []
  for (const q of QUERIES) {
    for (const [name, fn] of [['google_news', googleNews], ['gdelt', gdelt]] as const) {
      try { items.push(...await fn(q)) } catch (e) { errors.push(`${name} ${q}: ${e instanceof Error ? e.message : e}`) }
    }
  }
  // Dedupe within this run, then skip what we already have.
  const byHash = new Map(items.filter(i => i.url).map(i => [hash(i.url), i]))
  const hashes = [...byHash.keys()]
  const { data: have } = hashes.length ? await db.from('mentions').select('url_hash').in('url_hash', hashes) : { data: [] }
  const known = new Set((have ?? []).map(r => r.url_hash as string))
  const fresh = [...byHash].filter(([h]) => !known.has(h))

  let inserted = 0, relevant = 0, flagged = 0
  for (const [h, i] of fresh) {
    let c = null
    try { c = await classifyMention(i) } catch (e) { errors.push(`classify: ${e instanceof Error ? e.message : e}`) }
    const row = {
      ...i, url_hash: h,
      relevant: c?.relevant ?? null, sentiment: c?.sentiment ?? null, needs_response: c?.needs_response ?? false,
      store_code: c && c.store_code !== 'none' ? c.store_code : null, summary: c?.summary ?? null,
      classified_at: c ? new Date().toISOString() : null,
    }
    const { data: ins, error } = await db.from('mentions').insert(row).select('id').single()
    if (error) { errors.push(`insert: ${error.message}`); continue }
    inserted++
    if (c?.relevant) relevant++
    if (c?.relevant && (c.needs_response || c.sentiment <= -0.3)) {
      flagged++
      try {
        await createCustomerTask(db, {
          source: 'mention', sourceId: ins.id, storeCode: row.store_code, high: c.needs_response,
          title: `Tanggapi mention: ${i.title ?? i.publisher ?? 'tanpa judul'}`,
          detail: `${i.publisher ?? ''} · ${(i.published_at ?? '').slice(0, 10)}\n${c.summary}\n${i.url}`,
        })
      } catch (e) { errors.push(`task: ${e instanceof Error ? e.message : e}`) }
      await db.from('review_queue').upsert({
        rule_code: 'MN1', severity: 'med', store_code: row.store_code, business_date: (i.published_at ?? new Date().toISOString()).slice(0, 10),
        subject_type: 'mention', subject_id: ins.id, title: `Mention ${c.needs_response ? 'perlu tanggapan' : 'negatif'}: ${i.title ?? i.url}`.slice(0, 300),
        detail: { url: i.url, publisher: i.publisher, sentiment: c.sentiment, summary: c.summary }, evidence_url: i.url,
      }, { onConflict: 'rule_code,subject_type,subject_id,business_date', ignoreDuplicates: true })
    }
  }

  await db.from('sync_runs').update({
    finished_at: new Date().toISOString(), status: errors.length && !inserted ? 'error' : 'ok', rows_upserted: inserted,
    error: errors.length ? errors.slice(0, 10).join(' | ') : null,
  }).eq('id', run?.id)
  console.log(`mentions: ${items.length} fetched, ${fresh.length} new, ${inserted} saved, ${relevant} relevant, ${flagged} to review queue`)
  for (const e of errors) console.log(`  ! ${e}`)
}
main()
