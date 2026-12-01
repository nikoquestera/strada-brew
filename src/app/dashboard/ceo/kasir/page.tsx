import Link from 'next/link'
import { ceoDb, fetchAll, getStores, selectedStores, billHref } from '@/lib/ceo/data'
import { parseFilters, PERIOD_LABEL } from '@/lib/ceo/filters'
import { jamWIB, num, pct, rp, tanggal } from '@/lib/ceo/format'
import FilterBar from '@/components/ceo/FilterBar'

export const dynamic = 'force-dynamic'

interface CashierDay {
  store_code: string; business_date: string; cashier_code: string; bills: number; net: number | null; bill_value: number | null
  discount: number | null; discounted_bills: number | null; refunds: number | null; voids: number; void_amount: number
  voids_no_reason: number; cash_pct: number | null; avg_open_minutes: number | null
}
interface Agg {
  store: string; cashier: string; days: number; bills: number; net: number; value: number; discount: number; discounted: number
  refunds: number; voids: number; voidAmt: number; noReason: number; cashW: number; openW: number; openN: number
}
interface VoidRow { pos: string; store_code: string; business_date: string; voided_at: string | null; cashier_code: string | null; bill_id: string | null; item_name: string | null; amount: number | null; reason: string | null; stage: string | null }
interface DiscRow { pos: string; store_code: string; bill_id: string; business_date: string; cashier_code: string | null; gross: number; discount: number; discount_codes: string[] }

export default async function KasirPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const f = parseFilters(await searchParams, { period: 'mtd' })
  const db = await ceoDb()
  const stores = await getStores(db)
  const codes = selectedStores(stores, f)

  const [days, voidsRes, discRes] = await Promise.all([
    codes.length ? fetchAll<CashierDay>((a, b) => db.from('ceo_cashier_daily').select('*').in('store_code', codes)
      .gte('business_date', f.from).lte('business_date', f.to).range(a, b)) : Promise.resolve([]),
    db.from('pos_voids').select('pos, store_code, business_date, voided_at, cashier_code, bill_id, item_name, amount, reason, stage')
      .in('store_code', codes).gte('business_date', f.from).lte('business_date', f.to)
      .order('business_date', { ascending: false }).order('voided_at', { ascending: false }).limit(100),
    db.from('ceo_bill_facts').select('pos, store_code, bill_id, business_date, cashier_code, gross, discount, discount_codes')
      .in('store_code', codes).gte('business_date', f.from).lte('business_date', f.to).eq('is_void', false).gt('discount', 0)
      .order('discount', { ascending: false }).limit(100),
  ])

  // Aggregate per store × cashier over the period.
  const map = new Map<string, Agg>()
  for (const d of days) {
    const k = `${d.store_code}|${d.cashier_code}`
    const a = map.get(k) ?? { store: d.store_code, cashier: d.cashier_code, days: 0, bills: 0, net: 0, value: 0, discount: 0, discounted: 0, refunds: 0, voids: 0, voidAmt: 0, noReason: 0, cashW: 0, openW: 0, openN: 0 }
    a.days += 1; a.bills += d.bills; a.net += Number(d.net ?? 0); a.value += Number(d.bill_value ?? 0)
    a.discount += Number(d.discount ?? 0); a.discounted += Number(d.discounted_bills ?? 0); a.refunds += Number(d.refunds ?? 0)
    a.voids += d.voids; a.voidAmt += Number(d.void_amount); a.noReason += d.voids_no_reason
    if (d.cash_pct !== null) a.cashW += Number(d.cash_pct) * Number(d.bill_value ?? 0)
    if (d.avg_open_minutes !== null) { a.openW += Number(d.avg_open_minutes) * d.bills; a.openN += d.bills }
    map.set(k, a)
  }
  const rows = [...map.values()].filter(a => a.bills > 0 || a.voids > 0).map(a => ({
    ...a,
    voidPct: a.bills + a.voids ? (100 * a.voids) / (a.bills + a.voids) : 0,
    cashPct: a.value ? a.cashW / a.value : null,
    discPct: a.bills ? (100 * a.discounted) / a.bills : 0,
    openMin: a.openN ? a.openW / a.openN : null,
  }))

  // Outliers within each store: value > store mean + 2σ across its cashiers (≥ 3 cashiers, ≥ 20 bills).
  const flag = new Set<string>()
  for (const s of new Set(rows.map(r => r.store))) {
    const rs = rows.filter(r => r.store === s && r.bills >= 20)
    if (rs.length < 3) continue
    for (const key of ['voidPct', 'cashPct', 'discPct'] as const) {
      const vals = rs.map(r => Number(r[key] ?? 0))
      const mean = vals.reduce((x, y) => x + y, 0) / vals.length
      const sd = Math.sqrt(vals.reduce((x, y) => x + (y - mean) ** 2, 0) / (vals.length - 1))
      for (const r of rs) if (Number(r[key] ?? 0) > mean + 2 * sd && Number(r[key] ?? 0) > 0) flag.add(`${r.store}|${r.cashier}|${key}`)
    }
  }
  rows.sort((a, b) => a.store.localeCompare(b.store) || b.bills - a.bills)
  const hot = (r: { store: string; cashier: string }, key: string) => flag.has(`${r.store}|${r.cashier}|${key}`) ? 'text-strada-coral font-semibold' : ''

  const voids = (voidsRes.data ?? []) as VoidRow[]
  const discs = (discRes.data ?? []) as DiscRow[]

  return (
    <>
      <FilterBar stores={stores} showCompare={false} />
      <div className="px-4 md:px-6 py-5 space-y-6 max-w-6xl">
        <header>
          <h1 className="text-xl font-semibold">Kasir & Kontrol</h1>
          <p className="text-sm text-gray-500">{PERIOD_LABEL[f.period]} · {tanggal(f.from)} – {tanggal(f.to)}</p>
        </header>

        <section className="bg-white rounded-xl border border-gray-200">
          <h2 className="px-4 py-3 border-b border-gray-100 font-semibold">Kasir</h2>
          {rows.length === 0 ? <p className="px-4 py-6 text-sm text-gray-500">Belum ada data pada periode ini.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-gray-500">
                  {['Outlet', 'Kasir', 'Hari', 'Bill', 'Net sales', 'Void', 'Void %', 'Void tanpa alasan', 'Bill diskon %', 'Cash %', 'Rata² buka (mnt)', 'Refund'].map((h, i) =>
                    <th key={h} className={`px-3 py-2 font-medium whitespace-nowrap ${i > 1 ? 'text-right' : ''}`}>{h}</th>)}
                </tr></thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={`${r.store}|${r.cashier}`} className="border-t border-gray-100">
                      <td className="px-3 py-2">{r.store}</td>
                      <td className="px-3 py-2 font-medium">{r.cashier}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.days}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{num(r.bills)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.net ? rp(r.net) : '—'}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{num(r.voids)}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${hot(r, 'voidPct')}`}>{pct(r.voidPct, 2)}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${r.noReason > 3 ? 'text-strada-amber font-semibold' : ''}`}>{num(r.noReason)}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${hot(r, 'discPct')}`}>{pct(r.discPct)}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${hot(r, 'cashPct')}`}>{pct(r.cashPct)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.openMin === null ? '—' : num(r.openMin)}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${r.refunds ? 'text-strada-coral font-semibold' : ''}`}>{num(r.refunds)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="px-4 py-2 text-xs text-gray-500 border-t border-gray-100">
            Merah = di atas rata-rata kasir lain di outlet yang sama + 2σ (min. 3 kasir, 20 bill). Semarang: void dicatat atas nama staf yang membatalkan.
          </p>
        </section>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="bg-white rounded-xl border border-gray-200">
            <h2 className="px-4 py-3 border-b border-gray-100 font-semibold">Timeline void <span className="text-gray-400 font-normal">(100 terbaru)</span></h2>
            {voids.length === 0 ? <p className="px-4 py-6 text-sm text-gray-500">Tidak ada void.</p> : (
              <ul className="divide-y divide-gray-100 text-sm">
                {voids.map((v, i) => {
                  const href = v.bill_id ? billHref(`${v.pos}:${v.store_code}:${v.bill_id}`) : null
                  return (
                    <li key={i} className="px-4 py-2">
                      <div className="flex justify-between gap-2">
                        <span className="font-medium">{v.store_code} · {v.cashier_code ?? '—'}</span>
                        <span className="tabular-nums">{rp(v.amount)}</span>
                      </div>
                      <div className="text-xs text-gray-500">
                        {v.voided_at ? jamWIB(v.voided_at) : tanggal(v.business_date)} · {v.item_name ?? 'seluruh bill'} ·{' '}
                        <span className={v.reason ? '' : 'text-strada-amber'}>{v.reason ?? 'tanpa alasan'}</span>
                        {v.stage === 'after_payment' && <span className="text-strada-coral"> · setelah bayar</span>}
                        {href && <> · <Link className="text-strada-blue hover:underline" href={href}>bill {v.bill_id}</Link></>}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <section className="bg-white rounded-xl border border-gray-200">
            <h2 className="px-4 py-3 border-b border-gray-100 font-semibold">Log diskon <span className="text-gray-400 font-normal">(100 terbesar)</span></h2>
            {discs.length === 0 ? <p className="px-4 py-6 text-sm text-gray-500">Tidak ada diskon tercatat (Semarang: diskon hanya tersedia per menu).</p> : (
              <ul className="divide-y divide-gray-100 text-sm">
                {discs.map(d => {
                  const p = d.gross ? (100 * d.discount) / d.gross : 0
                  const href = billHref(`${d.pos}:${d.store_code}:${d.bill_id}`)
                  return (
                    <li key={`${d.store_code}|${d.bill_id}`} className="px-4 py-2">
                      <div className="flex justify-between gap-2">
                        <span className="font-medium">{d.store_code} · {d.cashier_code ?? '—'}</span>
                        <span className={`tabular-nums ${p > 20 ? 'text-strada-coral font-semibold' : ''}`}>{rp(d.discount)} ({pct(p, 0)})</span>
                      </div>
                      <div className="text-xs text-gray-500">
                        {tanggal(d.business_date)} · {d.discount_codes?.join(', ') || 'tanpa kode'}
                        {href && <> · <Link className="text-strada-blue hover:underline" href={href}>bill</Link></>}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </div>
      </div>
    </>
  )
}
