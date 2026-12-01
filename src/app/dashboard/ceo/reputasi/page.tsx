import { ceoDb, getStores, selectedStores } from '@/lib/ceo/data'
import { parseFilters, PERIOD_LABEL } from '@/lib/ceo/filters'
import { num, pct, tanggal } from '@/lib/ceo/format'
import FilterBar from '@/components/ceo/FilterBar'
import ReviewReply from '@/components/ceo/ReviewReply'

export const dynamic = 'force-dynamic'

const THEME_LABEL: Record<string, string> = {
  rasa_kopi: 'Rasa kopi', rasa_makanan: 'Rasa makanan', konsistensi: 'Konsistensi', kecepatan: 'Kecepatan', keramahan: 'Keramahan',
  kebersihan: 'Kebersihan', harga: 'Harga', suasana: 'Suasana', wifi_colokan: 'Wifi & colokan', parkir: 'Parkir', lainnya: 'Lainnya',
}

interface Review { id: string; store_code: string; author: string | null; rating: number | null; text: string | null; created_at: string; replied: boolean; reply_draft: string | null; sentiment: number | null; themes: string[] | null; severity: string | null }
interface Snapshot { store_code: string; snapshot_date: string; rating: number | null; ratings_total: number | null }
interface Mention { id: string; source: string; url: string; title: string | null; publisher: string | null; published_at: string | null; sentiment: number | null; store_code: string | null; needs_response: boolean; summary: string | null }

const stars = (n: number | null) => (n === null ? '—' : '★'.repeat(n) + '☆'.repeat(5 - n))

export default async function ReputasiPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const f = parseFilters(await searchParams, { period: 'mtd' })
  const db = await ceoDb()
  const stores = await getStores(db)
  const codes = selectedStores(stores, f)
  const placeId = new Map(stores.map(s => [s.code, s.gbp_location_id]))
  const fromTs = `${f.from}T00:00:00+07:00`, toTs = `${f.to}T23:59:59+07:00`

  const [revRes, unansRes, snapRes, menRes] = await Promise.all([
    db.from('reviews').select('id, store_code, author, rating, text, created_at, replied, reply_draft, sentiment, themes, severity')
      .in('store_code', codes).gte('created_at', fromTs).lte('created_at', toTs).order('created_at', { ascending: false }).limit(1000),
    db.from('reviews').select('id, store_code, author, rating, text, created_at, replied, reply_draft, sentiment, themes, severity', { count: 'exact' })
      .in('store_code', codes).eq('replied', false).order('rating', { ascending: true }).order('created_at', { ascending: false }).limit(15),
    db.from('review_snapshots').select('store_code, snapshot_date, rating, ratings_total').in('store_code', codes).order('snapshot_date', { ascending: false }).limit(2000),
    db.from('mentions').select('id, source, url, title, publisher, published_at, sentiment, store_code, needs_response, summary')
      .eq('relevant', true).order('published_at', { ascending: false, nullsFirst: false }).limit(20),
  ])
  const reviews = (revRes.data ?? []) as Review[]
  const unanswered = (unansRes.data ?? []) as Review[]
  const snaps = (snapRes.data ?? []) as Snapshot[]
  const mentions = ((menRes.data ?? []) as Mention[]).filter(m => !m.store_code || codes.includes(m.store_code))
  const placesConnected = Boolean(process.env.GOOGLE_PLACES_API_KEY)

  // Per store: latest Google rating + change vs the earliest snapshot in the period; review stats in the period.
  const rows = codes.map(code => {
    const s = snaps.filter(x => x.store_code === code)
    const latest = s[0]
    const start = [...s].reverse().find(x => x.snapshot_date >= f.from)
    const r = reviews.filter(x => x.store_code === code)
    const rated = r.filter(x => x.rating !== null)
    return {
      code, rating: latest?.rating ?? null, total: latest?.ratings_total ?? null,
      delta: latest?.rating != null && start?.rating != null && start !== latest ? Number(latest.rating) - Number(start.rating) : null,
      n: r.length, avg: rated.length ? rated.reduce((a, x) => a + Number(x.rating), 0) / rated.length : null,
      low: r.filter(x => (x.rating ?? 5) <= 3).length, open: r.filter(x => !x.replied).length,
    }
  })

  // Themes: count + share negative (sentiment < 0) in the period.
  const themeMap = new Map<string, { n: number; neg: number }>()
  for (const r of reviews) for (const t of r.themes ?? []) {
    const m = themeMap.get(t) ?? { n: 0, neg: 0 }
    m.n++; if ((r.sentiment ?? 0) < 0) m.neg++
    themeMap.set(t, m)
  }
  const themes = [...themeMap].sort((a, b) => b[1].n - a[1].n)
  const maxTheme = Math.max(1, ...themes.map(([, v]) => v.n))

  return (
    <>
      <FilterBar stores={stores} showCompare={false} />
      <div className="px-4 md:px-6 py-5 space-y-6 max-w-6xl">
        <header>
          <h1 className="text-xl font-semibold">Pelanggan &amp; Reputasi</h1>
          <p className="text-sm text-gray-500">{PERIOD_LABEL[f.period]} · {tanggal(f.from)} – {tanggal(f.to)}</p>
        </header>

        {!placesConnected && (
          <p className="text-sm rounded-lg border border-strada-amber/40 bg-strada-amber/10 text-[#8a5a12] px-3 py-2">
            Review Google belum terhubung: <code>GOOGLE_PLACES_API_KEY</code> belum diisi. Berita &amp; mention sudah aktif.
          </p>
        )}

        <section className="bg-white rounded-xl border border-gray-200">
          <h2 className="px-4 py-3 border-b border-gray-100 font-semibold">Rating Google per outlet</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-gray-500">
                <th className="px-4 py-2 font-medium">Outlet</th>
                <th className="px-3 py-2 font-medium text-right">Rating</th>
                <th className="px-3 py-2 font-medium text-right">Δ periode</th>
                <th className="px-3 py-2 font-medium text-right">Total ulasan</th>
                <th className="px-3 py-2 font-medium text-right">Review baru</th>
                <th className="px-3 py-2 font-medium text-right">Rata-rata ★ baru</th>
                <th className="px-3 py-2 font-medium text-right">≤3★</th>
                <th className="px-3 py-2 font-medium text-right">Belum dibalas</th>
              </tr></thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.code} className="border-t border-gray-100">
                    <td className="px-4 py-2 font-semibold">{r.code}{!placeId.get(r.code) && <span className="ml-1 text-xs font-normal text-gray-400">(tidak ada di Maps)</span>}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.rating === null ? '—' : Number(r.rating).toLocaleString('id-ID', { minimumFractionDigits: 1 })}</td>
                    <td className={`px-3 py-2 text-right tabular-nums ${r.delta !== null && r.delta < 0 ? 'text-strada-coral' : ''}`}>{r.delta === null ? '—' : `${r.delta > 0 ? '+' : ''}${r.delta.toLocaleString('id-ID', { maximumFractionDigits: 1 })}`}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{num(r.total)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{num(r.n)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.avg === null ? '—' : r.avg.toLocaleString('id-ID', { maximumFractionDigits: 1 })}</td>
                    <td className={`px-3 py-2 text-right tabular-nums ${r.low ? 'text-strada-coral font-semibold' : ''}`}>{num(r.low)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{num(r.open)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="px-4 py-2 text-xs text-gray-500 border-t border-gray-100">Rating dan total dari Google (snapshot harian). Google hanya memberi 5 review terbaru per tarikan; riwayat penuh butuh provider review (langkah lanjutan).</p>
        </section>

        <section className="grid md:grid-cols-2 gap-4">
          <div className="bg-white rounded-xl border border-gray-200 p-4">
            <h2 className="font-semibold mb-3">Tema review</h2>
            {themes.length === 0 ? <p className="text-sm text-gray-500">Belum ada review pada periode ini.</p> : (
              <ul className="space-y-2 text-sm">
                {themes.map(([t, v]) => (
                  <li key={t}>
                    <div className="flex justify-between"><span>{THEME_LABEL[t] ?? t}</span><span className="tabular-nums text-gray-500">{v.n} · {pct((100 * v.neg) / v.n, 0)} negatif</span></div>
                    <div className="h-2 rounded-full bg-gray-100 mt-1 flex overflow-hidden">
                      <div className="bg-strada-coral" style={{ width: `${(100 * v.neg) / maxTheme}%` }} />
                      <div className="bg-strada-blue" style={{ width: `${(100 * (v.n - v.neg)) / maxTheme}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-gray-500 mt-3"><span className="inline-block h-2 w-2 rounded-full bg-strada-coral" /> negatif · <span className="inline-block h-2 w-2 rounded-full bg-strada-blue" /> netral/positif</p>
          </div>

          <div className="bg-white rounded-xl border border-gray-200">
            <h2 className="px-4 py-3 border-b border-gray-100 font-semibold">Berita &amp; mention <span className="text-gray-400 font-normal">({mentions.length})</span></h2>
            {mentions.length === 0 ? <p className="px-4 py-4 text-sm text-gray-500">Belum ada mention.</p> : (
              <ul className="divide-y divide-gray-100 text-sm">
                {mentions.map(m => (
                  <li key={m.id} className="px-4 py-2">
                    <a href={m.url} target="_blank" rel="noreferrer" className="hover:underline font-medium">{m.title ?? m.url}</a>
                    <div className="text-xs text-gray-500 mt-0.5">
                      {[m.publisher, m.published_at && tanggal(m.published_at.slice(0, 10)), m.store_code].filter(Boolean).join(' · ')}
                      {m.needs_response && <span className="ml-1 text-strada-coral font-semibold">· perlu tanggapan</span>}
                      {(m.sentiment ?? 0) <= -0.3 && <span className="ml-1 text-strada-coral">· negatif</span>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="bg-white rounded-xl border border-gray-200">
          <h2 className="px-4 py-3 border-b border-gray-100 font-semibold">Review belum dibalas <span className="text-gray-400 font-normal">({num(unansRes.count ?? unanswered.length)}, terendah dulu)</span></h2>
          {unanswered.length === 0 ? <p className="px-4 py-4 text-sm text-gray-500">{placesConnected ? 'Semua review sudah dibalas.' : 'Belum ada review (Places API belum terhubung).'}</p> : (
            <ul className="divide-y divide-gray-100">
              {unanswered.map(r => (
                <li key={r.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-gray-500">
                    <span className={`text-sm ${(r.rating ?? 5) <= 3 ? 'text-strada-coral' : 'text-strada-amber'}`} aria-label={`${r.rating} bintang`}>{stars(r.rating)}</span>
                    <span className="font-semibold text-gray-700">{r.store_code}</span>
                    <span>{r.author}</span>
                    <span>· {tanggal(r.created_at.slice(0, 10))}</span>
                    {r.severity === 'high' && <span className="text-strada-coral font-semibold">· prioritas tinggi</span>}
                  </div>
                  <p className="text-sm mt-1">{r.text || <span className="text-gray-400">(tanpa teks)</span>}</p>
                  {r.reply_draft && <ReviewReply id={r.id} draft={r.reply_draft} placeId={placeId.get(r.store_code) ?? null} />}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  )
}
