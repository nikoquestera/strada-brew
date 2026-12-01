'use client'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useMemo, useState } from 'react'
import { deltaTone, num, pct, rp, signedPct } from '@/lib/ceo/format'

export interface RankRow {
  code: string
  days: number
  net: number | null
  achievement: number | null
  growth: number | null
  atv: number | null
  apc: number | null
  billsPerDay: number | null
  voidPct: number | null
  discountPct: number | null
}

type Key = keyof RankRow

/** Sortable store ranking. Clicking a store filters the whole dashboard to it. */
export default function RankingTable({ rows, cmpLabel, hasTarget }: { rows: RankRow[]; cmpLabel: string; hasTarget: boolean }) {
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 }>({ key: 'net', dir: -1 })
  const router = useRouter()
  const pathname = usePathname()
  const sp = useSearchParams()

  const sorted = useMemo(() => [...rows].sort((a, b) => {
    const x = a[sort.key], y = b[sort.key]
    if (x === null) return 1
    if (y === null) return -1
    return (x < y ? -1 : x > y ? 1 : 0) * sort.dir
  }), [rows, sort])

  const cols: Array<{ key: Key; label: string; fmt: (r: RankRow) => React.ReactNode; hide?: boolean }> = [
    { key: 'net', label: 'Net sales', fmt: r => rp(r.net) },
    { key: 'achievement', label: 'Capaian', fmt: r => pct(r.achievement, 0), hide: !hasTarget },
    { key: 'growth', label: cmpLabel.replace('vs ', 'Δ '), fmt: r => <span className={deltaTone(r.growth)}>{signedPct(r.growth)}</span> },
    { key: 'atv', label: 'ATV', fmt: r => rp(r.atv) },
    { key: 'apc', label: 'APC', fmt: r => rp(r.apc) },
    { key: 'billsPerDay', label: 'Bill/hari', fmt: r => num(r.billsPerDay) },
    { key: 'voidPct', label: 'Void %', fmt: r => <span className={Number(r.voidPct ?? 0) > 2 ? 'text-strada-coral' : ''}>{pct(r.voidPct, 2)}</span> },
    { key: 'discountPct', label: 'Diskon %', fmt: r => pct(r.discountPct) },
  ]
  const visible = cols.filter(c => !c.hide)

  function drill(code: string) {
    const q = new URLSearchParams(sp.toString())
    q.set('stores', code)
    router.push(`${pathname}?${q}`)
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-gray-500">
            <th className="px-4 py-2 font-medium sticky left-0 bg-white">Outlet</th>
            {visible.map(c => (
              <th key={c.key} className="px-3 py-2 font-medium text-right whitespace-nowrap">
                <button className="hover:text-strada-blue" onClick={() => setSort(s => ({ key: c.key, dir: s.key === c.key ? (s.dir === 1 ? -1 : 1) : -1 }))}>
                  {c.label}{sort.key === c.key ? (sort.dir === -1 ? ' ↓' : ' ↑') : ''}
                </button>
              </th>
            ))}
            <th className="px-3 py-2 font-medium text-right">Hari</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map(r => (
            <tr key={r.code} className="border-t border-gray-100 hover:bg-gray-50">
              <td className="px-4 py-2 font-semibold sticky left-0 bg-white">
                <button className="hover:text-strada-blue hover:underline" onClick={() => drill(r.code)}>{r.code}</button>
              </td>
              {visible.map(c => <td key={c.key} className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{c.fmt(r)}</td>)}
              <td className="px-3 py-2 text-right text-gray-500 tabular-nums">{r.days}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
