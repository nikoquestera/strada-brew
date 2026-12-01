import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ceoDb } from '@/lib/ceo/data'
import { jamWIB, num, rp, tanggal } from '@/lib/ceo/format'

export const dynamic = 'force-dynamic'

interface Line { line_no: number; item_code: string | null; item_name: string | null; qty: number | null; unit_price: number | null; amount: number | null; remark: string | null; is_void: boolean }
interface Payment { code: string; amount: number; tendered?: number; change?: number }

/** Full receipt: header, lines, discounts, payments, voids. The end of every drill-down. */
export default async function BillPage({ params }: { params: Promise<{ pos: string; store: string; bill: string }> }) {
  const { pos, store, bill } = await params
  const p = decodeURIComponent(pos), s = decodeURIComponent(store), b = decodeURIComponent(bill)
  const db = await ceoDb()
  const [{ data: head }, { data: lines }, { data: voids }] = await Promise.all([
    db.from('pos_bills').select('*').eq('pos', p).eq('store_code', s).eq('bill_id', b).maybeSingle(),
    db.from('pos_bill_lines').select('line_no, item_code, item_name, qty, unit_price, amount, remark, is_void').eq('pos', p).eq('store_code', s).eq('bill_id', b).order('line_no'),
    db.from('pos_voids').select('voided_at, cashier_code, item_name, qty, amount, reason, stage, raw').eq('pos', p).eq('store_code', s).eq('bill_id', b),
  ])
  if (!head) notFound()

  const ps = (head.payment_summary ?? {}) as { payments?: Payment[]; discounts?: Payment[] }
  const raw = (head.raw ?? {}) as Record<string, unknown>
  const receiptNo = (raw.transaction_id as string | undefined) ?? b

  return (
    <div className="px-4 md:px-6 py-5 max-w-2xl space-y-4">
      <Link href={`/dashboard/ceo/kasir?stores=${encodeURIComponent(s)}&period=custom&from=${head.business_date}&to=${head.business_date}`} className="text-sm text-strada-blue hover:underline">← Kasir & Kontrol {s} {tanggal(head.business_date)}</Link>
      <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
        <header className="flex justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold">Bill {receiptNo}</h1>
            <p className="text-sm text-gray-500">{s} · {p === 'quinos' ? 'Quinos' : 'Solis'} · {tanggal(head.business_date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
          </div>
          {head.is_void && <span className="self-start rounded-md bg-strada-coral text-white text-xs font-semibold px-2 py-1">VOID</span>}
        </header>

        <dl className="grid grid-cols-2 md:grid-cols-3 gap-3 text-sm">
          <div><dt className="text-gray-500 text-xs">Kasir</dt><dd>{head.cashier_code ?? '—'}</dd></div>
          <div><dt className="text-gray-500 text-xs">Buka</dt><dd>{jamWIB(head.open_at)}</dd></div>
          <div><dt className="text-gray-500 text-xs">Tutup</dt><dd>{jamWIB(head.close_at)}</dd></div>
          <div><dt className="text-gray-500 text-xs">Tipe</dt><dd>{head.sales_type ?? '—'}</dd></div>
          <div><dt className="text-gray-500 text-xs">Meja / pax</dt><dd>{head.table_name ?? '—'} / {num(head.pax)}</dd></div>
          <div><dt className="text-gray-500 text-xs">Pelanggan</dt><dd>{head.customer_name ?? '—'}</dd></div>
        </dl>

        {(lines ?? []).length > 0 && (
          <table className="w-full text-sm">
            <thead><tr className="text-xs text-gray-500 text-left"><th className="py-1">Item</th><th className="text-right">Qty</th><th className="text-right">Harga</th><th className="text-right">Jumlah</th></tr></thead>
            <tbody>
              {(lines as Line[]).map(l => (
                <tr key={l.line_no} className="border-t border-gray-100">
                  <td className="py-1.5">{l.item_name}<div className="text-xs text-gray-400">{l.item_code}{l.remark ? ` · ${l.remark}` : ''}</div></td>
                  <td className="text-right tabular-nums">{num(l.qty)}</td>
                  <td className="text-right tabular-nums">{rp(l.unit_price)}</td>
                  <td className="text-right tabular-nums">{rp(l.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <dl className="text-sm space-y-1 border-t border-gray-100 pt-3">
          {head.gross !== null && <Row label="Subtotal" value={rp(head.gross)} />}
          {(ps.discounts ?? []).map((d, i) => <Row key={i} label={`Diskon · ${d.code}`} value={`-${rp(d.amount)}`} />)}
          {head.net !== null && <Row label="Net sales" value={rp(head.net)} strong />}
          {head.service_charge !== null && <Row label="Service" value={rp(head.service_charge)} />}
          {head.tax !== null && <Row label="Pajak" value={rp(head.tax)} />}
          {(ps.payments ?? []).map((x, i) => <Row key={`p${i}`} label={`Bayar · ${x.code}`} value={rp(x.amount)} />)}
        </dl>

        {(voids ?? []).length > 0 && (
          <div className="border-t border-gray-100 pt-3">
            <h2 className="text-sm font-semibold text-strada-coral mb-1">Void / cancel</h2>
            <ul className="text-sm space-y-1">
              {(voids ?? []).map((v, i) => (
                <li key={i}>{jamWIB(v.voided_at)} · {v.item_name ?? 'seluruh bill'} · {rp(v.amount)} · {v.reason ?? 'tanpa alasan'} · {v.cashier_code ?? '—'}{v.stage === 'after_payment' ? ' · setelah bayar' : ''}</li>
              ))}
            </ul>
          </div>
        )}
        {p === 'solis' && <p className="text-xs text-gray-500">Solis tidak menyediakan rincian item per bill; menu mix Semarang tersedia per hari.</p>}
      </div>
    </div>
  )
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return <div className={`flex justify-between ${strong ? 'font-semibold' : ''}`}><dt>{label}</dt><dd className="tabular-nums">{value}</dd></div>
}
