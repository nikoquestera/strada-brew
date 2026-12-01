import Link from 'next/link'
import { ceoDb, getFreshness, getSales, getStores, selectedStores, billHref, type QueueItem, type SalesDay } from '@/lib/ceo/data'
import { parseFilters, todayWIB, filterQuery } from '@/lib/ceo/filters'
import { rp, rpShort, pct, signedPct, num, tanggal, deltaTone } from '@/lib/ceo/format'
import FilterBar from '@/components/ceo/FilterBar'
import FreshnessStrip from '@/components/ceo/Freshness'
import ReviewActions from '@/components/ceo/ReviewActions'

export const dynamic = 'force-dynamic'

const SEV_LABEL: Record<string, string> = { high: 'Tinggi', med: 'Sedang', low: 'Rendah' }

interface Pace { store_code: string; today_value: number | null; today_bills: number; avg_value: number | null; weeks_used: number }

export default async function HariIniPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const f = parseFilters(await searchParams, { period: 'today' })
  const db = await ceoDb()
  const stores = await getStores(db)
  const codes = selectedStores(stores, f)

  // Latest business day with data (the sync may not have run yet today).
  const today = todayWIB()
  const { data: latest } = await db.from('ceo_store_day').select('business_date').in('store_code', codes)
    .lte('business_date', today).order('business_date', { ascending: false }).limit(1)
  const day = latest?.[0]?.business_date ?? today
  const isToday = day === today

  const nowWIB = new Date(Date.now() + 7 * 3600_000)
  const cutoff = isToday ? nowWIB.toISOString().slice(11, 16) : '23:59'

  const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString()
  const [freshness, sales, paceRes, queueRes, financeOpen, revRes, menRes] = await Promise.all([
    getFreshness(db),
    getSales(db, codes, day, day),
    db.rpc('ceo_pace', { p_date: day, p_cutoff: cutoff }),
    db.from('review_queue_all').select('*', { count: 'exact' }).eq('origin', 'brew').in('status', ['open', 'acknowledged'])
      .in('severity', ['high', 'med']).in('store_code', codes)
      .order('severity', { ascending: true }) // 'high' < 'med' alphabetically → high first
      .order('business_date', { ascending: false }).order('created_at', { ascending: false }).limit(40),
    db.from('review_queue_all').select('id', { count: 'exact', head: true }).eq('origin', 'finance').eq('status', 'open'),
    db.from('reviews').select('id, store_code, rating, text').in('store_code', codes).gte('created_at', weekAgo).order('rating').order('created_at', { ascending: false }).limit(5),
    db.from('mentions').select('id, url, title, publisher, needs_response').eq('relevant', true).order('published_at', { ascending: false, nullsFirst: false }).limit(4),
  ])
  const reviews = (revRes.data ?? []) as Array<{ id: string; store_code: string; rating: number | null; text: string | null }>
  const mentions = (menRes.data ?? []) as Array<{ id: string; url: string; title: string | null; publisher: string | null; needs_response: boolean }>
  const pace = new Map(((paceRes.data ?? []) as Pace[]).map(p => [p.store_code, p]))
  const queue = (queueRes.data ?? []) as QueueItem[]
  const queueTotal = queueRes.count ?? queue.length
  const byStore = new Map(sales.map(s => [s.store_code, s]))

  const groupNet = sales.reduce((a, s) => a + Number(s.net_sales ?? 0), 0)
  const groupSss = sales.reduce((a, s) => a + Number(s.sss4_avg_net ?? 0), 0)
  const groupBills = sales.reduce((a, s) => a + Number(s.bills ?? 0), 0)
  const highOpen = queue.filter(q => q.severity === 'high' && q.status === 'open').length

  return (
    <>
      <FilterBar stores={stores} showPeriod={false} showCompare={false} />
      <div className="px-4 md:px-6 py-5 space-y-6 max-w-6xl">
        <header className="space-y-2">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <h1 className="text-xl font-semibold">Hari Ini</h1>
            <span className="text-sm text-gray-500">{tanggal(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
          </div>
          {!isToday && (
            <p className="text-sm rounded-lg border border-strada-amber/40 bg-strada-amber/10 text-[#8a5a12] px-3 py-2">
              Belum ada data untuk hari ini — menampilkan hari terakhir yang tersedia ({tanggal(day)}). Sync otomatis belum dijadwalkan.
            </p>
          )}
          <FreshnessStrip items={freshness} />
        </header>

        {/* 1. What needs me today */}
        <section aria-labelledby="perhatian" className="bg-white rounded-xl border border-gray-200">
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
            <h2 id="perhatian" className="font-semibold">Perlu perhatian <span className="text-gray-400 font-normal">({queueTotal}{queueTotal > queue.length ? `, ${queue.length} teratas` : ''})</span></h2>
            {highOpen > 0 && <span className="text-xs font-semibold text-strada-coral">{highOpen} prioritas tinggi</span>}
          </div>
          {queue.length === 0 ? (
            <p className="px-4 py-6 text-sm text-gray-500">Tidak ada item terbuka.</p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {queue.map(q => {
                const href = q.subject_type === 'bill' ? billHref(q.subject_id) : null
                return (
                  <li key={q.id} className="px-4 py-3 flex flex-col md:flex-row md:items-center gap-2 md:gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 text-xs text-gray-500">
                        <span className={`inline-flex items-center gap-1 font-semibold ${q.severity === 'high' ? 'text-strada-coral' : 'text-[#8a5a12]'}`}>
                          <span aria-hidden className={`h-2 w-2 rounded-full ${q.severity === 'high' ? 'bg-strada-coral' : 'bg-strada-amber'}`} />
                          {SEV_LABEL[q.severity]}
                        </span>
                        <span>{q.rule_code}</span>
                        {q.store_code && <span>· {q.store_code}</span>}
                        {q.business_date && <span>· {tanggal(q.business_date, { day: 'numeric', month: 'short' })}</span>}
                        {q.status === 'acknowledged' && <span className="text-strada-blue">· dicatat</span>}
                      </div>
                      <div className="text-sm mt-0.5">
                        {href ? <Link href={href} className="hover:underline">{q.title}</Link> : q.title}
                      </div>
                    </div>
                    <ReviewActions id={q.id} status={q.status} />
                  </li>
                )
              })}
            </ul>
          )}
          {(financeOpen.count ?? 0) > 0 && (
            <div className="px-4 py-2 border-t border-gray-100 text-xs text-gray-500">
              + {num(financeOpen.count)} item abnormal transaction dari Finance masih terbuka (dikelola di modul Finance).
            </div>
          )}
        </section>

        {/* 2. How are we doing */}
        <section aria-labelledby="penjualan" className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <h2 id="penjualan" className="font-semibold">Penjualan per outlet</h2>
            <div className="text-sm">
              <span className="text-gray-500">Grup </span><b>{rp(groupNet)}</b>
              <span className="text-gray-500"> · {num(groupBills)} bill · vs 4 mgg </span>
              <span className={deltaTone(groupSss ? 100 * (groupNet / groupSss - 1) : null)}>{signedPct(groupSss ? 100 * (groupNet / groupSss - 1) : null)}</span>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {codes.filter(c => byStore.has(c)).map(code => <StoreTile key={code} code={code} s={byStore.get(code)} p={pace.get(code)} isToday={isToday} drill={`/dashboard/ceo/performa?${filterQuery({ ...f, period: 'custom', from: day, to: day, stores: [code] })}`} />)}
          </div>
          {codes.some(c => !byStore.has(c)) && (
            <p className="text-sm text-gray-500">Belum ada data {tanggal(day, { day: 'numeric', month: 'short' })}: {codes.filter(c => !byStore.has(c)).join(', ')}</p>
          )}
          <p className="text-xs text-gray-500">
            Garis vertikal = target harian; bila target belum diisi, pembanding = rata-rata hari yang sama 4 minggu terakhir.
            {isToday && ' Pace = penjualan s/d jam ini vs rata-rata 4 minggu pada jam yang sama.'}
          </p>
        </section>

        <section className="grid gap-3 md:grid-cols-2">
          <div className="bg-white rounded-xl border border-gray-200">
            <h2 className="px-4 pt-3 pb-2 font-semibold">Review Google baru <span className="text-gray-400 font-normal">(7 hari)</span></h2>
            {!process.env.GOOGLE_PLACES_API_KEY ? (
              <p className="px-4 pb-3 text-sm text-gray-500">Belum terhubung — perlu <code>GOOGLE_PLACES_API_KEY</code>.</p>
            ) : reviews.length === 0 ? (
              <p className="px-4 pb-3 text-sm text-gray-500">Tidak ada review baru.</p>
            ) : (
              <ul className="divide-y divide-gray-100 text-sm">
                {reviews.map(r => (
                  <li key={r.id} className="px-4 py-2">
                    <span className={(r.rating ?? 5) <= 3 ? 'text-strada-coral' : 'text-strada-amber'}>{'★'.repeat(r.rating ?? 0)}</span>
                    <span className="ml-2 font-semibold">{r.store_code}</span>
                    <span className="ml-2 text-gray-600">{(r.text ?? '').slice(0, 90)}</span>
                  </li>
                ))}
              </ul>
            )}
            <Link href={`/dashboard/ceo/reputasi?${filterQuery({ ...f, period: 'mtd' })}`} className="block px-4 py-2 border-t border-gray-100 text-xs text-strada-blue font-semibold">Buka Reputasi →</Link>
          </div>
          <div className="bg-white rounded-xl border border-gray-200">
            <h2 className="px-4 pt-3 pb-2 font-semibold">Mention &amp; berita terbaru</h2>
            {mentions.length === 0 ? <p className="px-4 pb-3 text-sm text-gray-500">Belum ada mention.</p> : (
              <ul className="divide-y divide-gray-100 text-sm">
                {mentions.map(m => (
                  <li key={m.id} className="px-4 py-2">
                    <a href={m.url} target="_blank" rel="noreferrer" className="hover:underline">{m.title}</a>
                    <span className="text-xs text-gray-500"> · {m.publisher}{m.needs_response ? ' · perlu tanggapan' : ''}</span>
                  </li>
                ))}
              </ul>
            )}
            <Link href={`/dashboard/ceo/reputasi?${filterQuery({ ...f, period: 'mtd' })}`} className="block px-4 py-2 border-t border-gray-100 text-xs text-strada-blue font-semibold">Semua mention →</Link>
          </div>
        </section>
      </div>
    </>
  )
}

function StoreTile({ code, s, p, isToday, drill }: { code: string; s?: SalesDay; p?: Pace; isToday: boolean; drill: string }) {
  const net = s?.net_sales ?? null
  const ref = s?.daily_target ?? s?.sss4_avg_net ?? null
  const refLabel = s?.daily_target ? 'target' : 'rata-rata 4 mgg'
  const ratio = net !== null && ref ? Number(net) / Number(ref) : null
  const tone = ratio === null ? 'bg-gray-300' : ratio < 0.75 ? 'bg-strada-coral' : ratio < 0.9 ? 'bg-strada-amber' : 'bg-strada-blue'
  const pacePct = isToday && p?.today_value && p.avg_value && p.weeks_used > 0 ? 100 * (Number(p.today_value) / Number(p.avg_value) - 1) : null
  const vs = isToday ? pacePct : s?.vs_sss4_pct ?? null

  return (
    <Link href={drill} className="block bg-white rounded-xl border border-gray-200 p-4 hover:border-strada-blue transition-colors">
      <div className="flex items-baseline justify-between">
        <span className="font-semibold">{code}</span>
        <span className={`text-sm ${deltaTone(vs)}`} title={isToday ? 'Pace vs 4 minggu pada jam yang sama' : 'vs rata-rata hari yang sama 4 minggu'}>
          {signedPct(vs)}
        </span>
      </div>
      <div className="text-2xl font-semibold mt-1">{net === null ? '—' : rpShort(net)}</div>
      {/* bullet bar: fill = actual, tick = reference (100%) */}
      <div className="relative h-2 mt-2 rounded-full bg-gray-100" role="img" aria-label={`${ratio === null ? 'tanpa pembanding' : pct(100 * ratio, 0)} dari ${refLabel}`}>
        {ratio !== null && <div className={`absolute inset-y-0 left-0 rounded-full ${tone}`} style={{ width: `${Math.min(ratio / 1.5, 1) * 100}%` }} />}
        <div className="absolute -top-1 -bottom-1 w-0.5 bg-strada-black" style={{ left: `${100 / 1.5}%` }} />
      </div>
      <div className="text-xs text-gray-500 mt-1">{ratio === null ? 'belum ada pembanding' : `${pct(100 * ratio, 0)} dari ${refLabel} (${rpShort(ref)})`}</div>
      <dl className="grid grid-cols-3 gap-2 mt-3 text-xs">
        <div><dt className="text-gray-500">Bill</dt><dd className="font-semibold">{num(s?.bills)}</dd></div>
        <div><dt className="text-gray-500">ATV</dt><dd className="font-semibold">{rpShort(s?.atv)}</dd></div>
        <div><dt className="text-gray-500">Void</dt><dd className={`font-semibold ${Number(s?.void_pct ?? 0) > 2 ? 'text-strada-coral' : ''}`}>{pct(s?.void_pct)}</dd></div>
      </dl>
    </Link>
  )
}
