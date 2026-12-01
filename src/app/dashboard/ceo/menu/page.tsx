import Link from 'next/link'
import { ceoDb, getStores, selectedStores } from '@/lib/ceo/data'
import { addDays, filterQuery, parseFilters, PERIOD_LABEL } from '@/lib/ceo/filters'
import { num, pct, rp, rpShort, signedPct, tanggal, deltaTone } from '@/lib/ceo/format'
import FilterBar from '@/components/ceo/FilterBar'

export const dynamic = 'force-dynamic'

const GROUPS = ['Minuman', 'Makanan', 'Kue'] as const
type Group = (typeof GROUPS)[number]

interface Item {
  item_key: string; item_name: string; menu_group: string; stores: number
  qty: number; net: number; prev_qty: number; prev_net: number; last_sold: string | null
}
interface Attach { store_code: string; drink_bills: number; with_food: number; with_cake: number }

type Quad = 'Star' | 'Plowhorse' | 'Puzzle' | 'Dog'
const QUAD: Record<Quad, { label: string; hint: string; tone: string }> = {
  Star:      { label: 'Star',      hint: 'Laris & harga tinggi — jaga kualitas, tampilkan di menu.', tone: 'border-strada-blue' },
  Plowhorse: { label: 'Plowhorse', hint: 'Laris tapi harga rendah — cek resep/porsi atau naikkan harga sedikit.', tone: 'border-strada-amber' },
  Puzzle:    { label: 'Puzzle',    hint: 'Harga tinggi tapi jarang dipesan — promosikan atau ubah posisi di menu.', tone: 'border-strada-amber' },
  Dog:       { label: 'Dog',       hint: 'Jarang dipesan & harga rendah — kandidat dihapus.', tone: 'border-strada-coral' },
}

export default async function MenuPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams
  const f = parseFilters(sp, { period: 'mtd' })
  const grp: Group = (GROUPS as readonly string[]).includes(String(sp.grp)) ? (sp.grp as Group) : 'Minuman'
  const db = await ceoDb()
  const stores = await getStores(db)
  const codes = selectedStores(stores, f)

  const [itemsRes, attachRes] = await Promise.all([
    db.rpc('ceo_menu_items', { p_from: f.from, p_to: f.to, p_stores: codes }),
    db.from('ceo_attach_day').select('store_code, drink_bills, with_food, with_cake').in('store_code', codes).gte('business_date', f.from).lte('business_date', f.to).limit(5000),
  ])
  // Quinos and Solis use different item codes for the same menu item: merge on the normalised name.
  // Solis files add-ons under "Drinks", so names starting with "Add " go to Add-on.
  const merged = new Map<string, Item>()
  for (const r of (itemsRes.data ?? []) as Item[]) {
    const key = r.item_name.trim().toLowerCase().replace(/\s+/g, ' ')
    const group = /^add\b/.test(key) ? 'Add-on' : r.menu_group
    const m = merged.get(key)
    if (!m) { merged.set(key, { ...r, item_key: key, menu_group: group, qty: Number(r.qty), net: Number(r.net), prev_qty: Number(r.prev_qty), prev_net: Number(r.prev_net) }); continue }
    m.qty += Number(r.qty); m.net += Number(r.net); m.prev_qty += Number(r.prev_qty); m.prev_net += Number(r.prev_net)
    m.stores += r.stores
    if (r.last_sold && (!m.last_sold || r.last_sold > m.last_sold)) m.last_sold = r.last_sold
    if (m.menu_group === 'Lainnya') m.menu_group = group
  }
  const all = [...merged.values()]
  const items = all.filter(i => i.menu_group === grp)
  const sold = items.filter(i => i.qty > 0 && i.net > 0)

  // Menu engineering (Kasavana–Smith): popularity cut = 70% of an equal share; price cut = weighted average price.
  // Margin needs recipe cost (not available yet), so average selling price stands in for contribution.
  const totQty = sold.reduce((a, i) => a + i.qty, 0)
  const totNet = sold.reduce((a, i) => a + i.net, 0)
  const popCut = sold.length ? (0.7 * totQty) / sold.length : 0
  const priceCut = totQty ? totNet / totQty : 0
  const quads: Record<Quad, typeof sold> = { Star: [], Plowhorse: [], Puzzle: [], Dog: [] }
  for (const i of sold) {
    const hiPop = i.qty >= popCut
    const hiPrice = i.net / i.qty >= priceCut
    quads[hiPop ? (hiPrice ? 'Star' : 'Plowhorse') : hiPrice ? 'Puzzle' : 'Dog'].push(i)
  }
  for (const q of Object.values(quads)) q.sort((a, b) => b.net - a.net)

  // Movers: change in net vs the previous period of equal length (items with sales in either period).
  const movers = items.filter(i => i.net + i.prev_net > 0).map(i => ({ ...i, delta: i.net - i.prev_net }))
  const up = [...movers].sort((a, b) => b.delta - a.delta).filter(m => m.delta > 0).slice(0, 8)
  const down = [...movers].sort((a, b) => a.delta - b.delta).filter(m => m.delta < 0).slice(0, 8)

  // Dormant: sold within 90 days before the period end, nothing in the last 14 days.
  const cut14 = addDays(f.to, -13)
  const dormant = items.filter(i => i.last_sold && i.last_sold < cut14).sort((a, b) => (b.last_sold! > a.last_sold! ? 1 : -1)).slice(0, 25)

  // Sum the per-day rows into one row per store.
  const attachMap = new Map<string, Attach>()
  for (const r of (attachRes.data ?? []) as Attach[]) {
    const a = attachMap.get(r.store_code) ?? { store_code: r.store_code, drink_bills: 0, with_food: 0, with_cake: 0 }
    a.drink_bills += Number(r.drink_bills); a.with_food += Number(r.with_food); a.with_cake += Number(r.with_cake)
    attachMap.set(r.store_code, a)
  }
  const attach = [...attachMap.values()].filter(a => a.drink_bills > 0)
  const noLines = codes.filter(c => stores.find(s => s.code === c)?.pos === 'solis')
  const tab = (g: Group) => `/dashboard/ceo/menu?${filterQuery(f, { grp: g })}`
  const error = itemsRes.error?.message ?? attachRes.error?.message

  return (
    <>
      <FilterBar stores={stores} showCompare={false} />
      <div className="px-4 md:px-6 py-5 space-y-6 max-w-6xl">
        <header>
          <h1 className="text-xl font-semibold">Menu &amp; Produk</h1>
          <p className="text-sm text-gray-500">{PERIOD_LABEL[f.period]} · {tanggal(f.from)} – {tanggal(f.to)} · {codes.length} outlet</p>
        </header>
        {error && <p className="text-sm text-strada-coral">Gagal memuat data: {error}</p>}

        <nav className="flex gap-2" aria-label="Kelompok menu">
          {GROUPS.map(g => (
            <Link key={g} href={tab(g)} className={`px-3 py-1.5 rounded-full text-sm border ${g === grp ? 'bg-strada-blue text-white border-strada-blue' : 'bg-white border-gray-200 hover:border-strada-blue'}`}>{g}</Link>
          ))}
        </nav>

        <section className="bg-white rounded-xl border border-gray-200">
          <div className="px-4 py-3 border-b border-gray-100">
            <h2 className="font-semibold">Menu engineering · {grp}</h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Laris = qty ≥ {num(popCut)} ({num(sold.length)} item, batas 70% porsi rata-rata). Harga tinggi = harga rata-rata ≥ {rp(priceCut)}.
              Margin resep belum tersedia, jadi harga jual dipakai sebagai pengganti kontribusi.
            </p>
          </div>
          <div className="grid md:grid-cols-2 gap-3 p-4">
            {(['Star', 'Puzzle', 'Plowhorse', 'Dog'] as Quad[]).map(q => (
              <div key={q} className={`rounded-lg border-l-4 ${QUAD[q].tone} bg-gray-50 p-3`}>
                <div className="flex items-baseline justify-between">
                  <h3 className="font-semibold">{QUAD[q].label} <span className="text-gray-400 font-normal">({quads[q].length})</span></h3>
                  <span className="text-xs text-gray-500">{pct(totNet ? (100 * quads[q].reduce((a, i) => a + i.net, 0)) / totNet : null, 0)} dari net</span>
                </div>
                <p className="text-xs text-gray-500 mb-2">{QUAD[q].hint}</p>
                <ul className="text-sm space-y-0.5">
                  {quads[q].slice(0, 8).map(i => (
                    <li key={i.item_key} className="flex justify-between gap-3">
                      <span className="truncate">{i.item_name}</span>
                      <span className="tabular-nums text-gray-600 whitespace-nowrap">{num(i.qty)} · {rpShort(i.net / i.qty)}</span>
                    </li>
                  ))}
                  {quads[q].length > 8 && <li className="text-xs text-gray-400">+ {quads[q].length - 8} lainnya</li>}
                </ul>
              </div>
            ))}
          </div>
        </section>

        <section className="grid md:grid-cols-2 gap-4">
          {([['Naik', up], ['Turun', down]] as const).map(([label, rows]) => (
            <div key={label} className="bg-white rounded-xl border border-gray-200">
              <h2 className="px-4 py-3 border-b border-gray-100 font-semibold">{label} vs periode sebelumnya</h2>
              {rows.length === 0 ? <p className="px-4 py-4 text-sm text-gray-500">Tidak ada.</p> : (
                <table className="w-full text-sm">
                  <tbody>
                    {rows.map(m => (
                      <tr key={m.item_key} className="border-t border-gray-100 first:border-0">
                        <td className="px-4 py-1.5 truncate max-w-[12rem]">{m.item_name}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-gray-600">{rpShort(m.net)}</td>
                        <td className={`px-4 py-1.5 text-right tabular-nums whitespace-nowrap ${deltaTone(m.prev_net ? (100 * m.delta) / m.prev_net : null)}`}>
                          {m.prev_net ? signedPct((100 * m.delta) / m.prev_net, 0) : 'baru'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </section>

        <section className="bg-white rounded-xl border border-gray-200">
          <h2 className="px-4 py-3 border-b border-gray-100 font-semibold">Attach rate</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-gray-500">
                <th className="px-4 py-2 font-medium">Outlet</th>
                <th className="px-3 py-2 font-medium text-right">Bill dengan minuman</th>
                <th className="px-3 py-2 font-medium text-right">+ Makanan</th>
                <th className="px-3 py-2 font-medium text-right">+ Kue</th>
              </tr></thead>
              <tbody>
                {[...attach].sort((a, b) => Number(b.drink_bills) - Number(a.drink_bills)).map(a => (
                  <tr key={a.store_code} className="border-t border-gray-100">
                    <td className="px-4 py-2 font-semibold">{a.store_code}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{num(Number(a.drink_bills))}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{pct(a.drink_bills ? (100 * Number(a.with_food)) / Number(a.drink_bills) : null, 0)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{pct(a.drink_bills ? (100 * Number(a.with_cake)) / Number(a.drink_bills) : null, 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="px-4 py-2 text-xs text-gray-500 border-t border-gray-100">
            Porsi bill berisi minuman yang juga memesan makanan / kue.
            {noLines.length > 0 && ` ${noLines.join(', ')} tidak tampil: Solis tidak memberi rincian item per bill.`}
          </p>
        </section>

        <section className="bg-white rounded-xl border border-gray-200">
          <h2 className="px-4 py-3 border-b border-gray-100 font-semibold">Tidak terjual 14 hari terakhir · {grp} <span className="text-gray-400 font-normal">({dormant.length})</span></h2>
          {dormant.length === 0 ? <p className="px-4 py-4 text-sm text-gray-500">Semua item {grp.toLowerCase()} terjual dalam 14 hari terakhir.</p> : (
            <ul className="divide-y divide-gray-100 text-sm">
              {dormant.map(i => (
                <li key={i.item_key} className="px-4 py-1.5 flex justify-between gap-3">
                  <span className="truncate">{i.item_name}</span>
                  <span className="text-gray-500 whitespace-nowrap">terakhir {tanggal(i.last_sold!, { day: 'numeric', month: 'short' })}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="px-4 py-2 text-xs text-gray-500 border-t border-gray-100">Item yang terjual dalam 90 hari sebelumnya tapi tidak sejak {tanggal(cut14, { day: 'numeric', month: 'short' })}. Kelompok menu diambil dari prefix kode item Quinos (tabel <code>ceo_menu_groups</code>).</p>
        </section>
      </div>
    </>
  )
}
