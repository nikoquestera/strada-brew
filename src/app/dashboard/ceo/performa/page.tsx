import { ceoDb, getSales, getStores, selectedStores, sum, type SalesDay } from '@/lib/ceo/data'
import { addDays, COMPARE_LABEL, parseFilters, PERIOD_LABEL } from '@/lib/ceo/filters'
import { tanggal } from '@/lib/ceo/format'
import FilterBar from '@/components/ceo/FilterBar'
import RankingTable, { type RankRow } from '@/components/ceo/RankingTable'
import TrendChart, { type TrendPoint } from '@/components/ceo/TrendChart'
import Heatmap from '@/components/ceo/Heatmap'

export const dynamic = 'force-dynamic'

export default async function PerformaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const f = parseFilters(await searchParams, { period: 'mtd' })
  const db = await ceoDb()
  const stores = await getStores(db)
  const codes = selectedStores(stores, f)

  const cmpFrom = f.cmpRanges.reduce((m, [a]) => (a < m ? a : m), f.from)
  const [all, hourly] = await Promise.all([
    getSales(db, codes, cmpFrom, f.to),
    db.rpc('ceo_hourly', { p_from: f.from, p_to: f.to }),
  ])
  const inRange = (r: SalesDay, a: string, b: string) => r.business_date >= a && r.business_date <= b
  const cur = all.filter(r => inRange(r, f.from, f.to))

  // Comparison value per store: average across comparison ranges (sss = 4 ranges), or target × days.
  const cmpNet = (code: string): number | null => {
    if (f.cmp === 'target') {
      const t = stores.find(s => s.code === code)?.daily_target
      const days = new Set(cur.filter(r => r.store_code === code).map(r => r.business_date)).size
      return t ? Number(t) * days : null
    }
    if (!f.cmpRanges.length) return null
    const vals = f.cmpRanges.map(([a, b]) => sum(all.filter(r => r.store_code === code && inRange(r, a, b)), r => r.net_sales))
    const nonzero = vals.filter(v => v > 0)
    return nonzero.length ? nonzero.reduce((x, y) => x + y, 0) / nonzero.length : null
  }

  const rows: RankRow[] = codes.map(code => {
    const r = cur.filter(x => x.store_code === code)
    const net = sum(r, x => x.net_sales)
    const bills = sum(r, x => x.bills)
    const pax = sum(r, x => x.pax)
    const gross = sum(r, x => x.gross_sales)
    const disc = sum(r, x => x.discount)
    const voidAmt = sum(r, x => x.void_amount)
    const days = r.filter(x => x.net_sales !== null).length
    const target = stores.find(s => s.code === code)?.daily_target
    const c = cmpNet(code)
    return {
      code, days, net: days ? net : null,
      achievement: target && days ? (100 * net) / (Number(target) * days) : null,
      growth: c ? 100 * (net / c - 1) : null,
      atv: bills ? net / bills : null,
      apc: pax ? net / pax : null,
      billsPerDay: days && bills ? bills / days : null,
      voidPct: net + voidAmt ? (100 * voidAmt) / (net + voidAmt) : null,
      discountPct: gross ? (100 * disc) / gross : null,
    }
  })

  // Group daily trend + comparison line (same weekday alignment for sss/ly; previous period for prev).
  const byDate = new Map<string, number>()
  for (const r of cur) byDate.set(r.business_date, (byDate.get(r.business_date) ?? 0) + Number(r.net_sales ?? 0))
  const trend: TrendPoint[] = []
  for (let i = 0; i < f.days; i++) {
    const d = addDays(f.from, i)
    let cmp: number | null = null
    if (f.cmp === 'prev') cmp = sumDate(all, addDays(d, -f.days))
    if (f.cmp === 'ly') cmp = sumDate(all, addDays(d, -364))
    if (f.cmp === 'sss') {
      const v = [7, 14, 21, 28].map(k => sumDate(all, addDays(d, -k))).filter((x): x is number => x !== null)
      cmp = v.length ? v.reduce((a, b) => a + b, 0) / v.length : null
    }
    trend.push({ date: d, label: tanggal(d, { day: 'numeric', month: 'short' }), net: byDate.get(d) ?? null, cmp })
  }

  const hours = ((hourly.data ?? []) as Array<{ store_code: string; hr: number; value: number }>).filter(h => codes.includes(h.store_code))

  return (
    <>
      <FilterBar stores={stores} />
      <div className="px-4 md:px-6 py-5 space-y-6 max-w-6xl">
        <header>
          <h1 className="text-xl font-semibold">Performa</h1>
          <p className="text-sm text-gray-500">
            {PERIOD_LABEL[f.period]} · {tanggal(f.from)} – {tanggal(f.to)} · {COMPARE_LABEL[f.cmp]}
          </p>
        </header>

        <section className="bg-white rounded-xl border border-gray-200">
          <h2 className="px-4 py-3 border-b border-gray-100 font-semibold">Ranking outlet</h2>
          <RankingTable rows={rows} cmpLabel={COMPARE_LABEL[f.cmp]} hasTarget={stores.some(s => s.daily_target)} />
          <p className="px-4 py-2 text-xs text-gray-500 border-t border-gray-100">
            Gross margin muncul setelah Accurate terhubung (langkah 6). APC kosong untuk Semarang (Solis tidak mencatat pax).
            Klik outlet untuk menyaring.
          </p>
        </section>

        <section className="bg-white rounded-xl border border-gray-200 p-4">
          <h2 className="font-semibold mb-3">Tren net sales grup</h2>
          <TrendChart data={trend} cmpLabel={f.cmp === 'target' ? null : COMPARE_LABEL[f.cmp]} />
        </section>

        <section className="bg-white rounded-xl border border-gray-200 p-4">
          <h2 className="font-semibold">Daypart per jam</h2>
          <p className="text-xs text-gray-500 mb-3">Porsi penjualan tiap jam terhadap total outlet pada periode ini (jam tutup bill, WIB).</p>
          <Heatmap cells={hours} stores={codes} />
        </section>
      </div>
    </>
  )
}

function sumDate(rows: SalesDay[], d: string): number | null {
  const r = rows.filter(x => x.business_date === d && x.net_sales !== null)
  return r.length ? r.reduce((a, x) => a + Number(x.net_sales), 0) : null
}
