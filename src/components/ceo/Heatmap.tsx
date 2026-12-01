/** Store × hour heatmap. Each cell = share of that store's period sales closed in that hour. Single-hue (Strada Blue) ramp. */
export default function Heatmap({ cells, stores }: { cells: Array<{ store_code: string; hr: number; value: number }>; stores: string[] }) {
  if (cells.length === 0) return <p className="text-sm text-gray-500">Belum ada data pada periode ini.</p>
  const hours = Array.from({ length: 18 }, (_, i) => i + 6) // 06–23
  const totals = new Map<string, number>()
  for (const c of cells) totals.set(c.store_code, (totals.get(c.store_code) ?? 0) + Number(c.value))
  const share = (s: string, h: number) => {
    const t = totals.get(s)
    const v = cells.find(c => c.store_code === s && c.hr === h)?.value
    return t && v ? (100 * Number(v)) / t : 0
  }
  const max = Math.max(1, ...stores.flatMap(s => hours.map(h => share(s, h))))

  return (
    <div className="overflow-x-auto">
      <table className="text-[11px] border-separate" style={{ borderSpacing: 2 }}>
        <thead>
          <tr>
            <th />
            {hours.map(h => <th key={h} className="font-normal text-gray-500 w-8">{String(h).padStart(2, '0')}</th>)}
          </tr>
        </thead>
        <tbody>
          {stores.filter(s => totals.has(s)).map(s => (
            <tr key={s}>
              <th className="text-left font-semibold pr-2 whitespace-nowrap">{s}</th>
              {hours.map(h => {
                const v = share(s, h)
                return (
                  <td key={h} title={`${s} ${String(h).padStart(2, '0')}:00 — ${v.toFixed(1)}% penjualan`}
                    className="h-7 w-8 rounded text-center tabular-nums"
                    style={{ background: v ? `rgba(3,120,148,${0.08 + 0.92 * (v / max)})` : '#f3f3f3', color: v / max > 0.55 ? '#fff' : '#4C4845' }}>
                    {v >= 1 ? Math.round(v) : ''}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
