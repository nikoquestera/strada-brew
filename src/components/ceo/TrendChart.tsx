'use client'
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { rp, rpShort } from '@/lib/ceo/format'

export interface TrendPoint { date: string; label: string; net: number | null; cmp: number | null }

const BLUE = '#037894'
const GRAY = '#8A8A8D'

/** Daily group net sales (Strada Blue) with the comparison as a dashed gray line. One y-axis. */
export default function TrendChart({ data, cmpLabel }: { data: TrendPoint[]; cmpLabel: string | null }) {
  if (data.every(d => d.net === null)) return <p className="text-sm text-gray-500">Belum ada data pada periode ini.</p>
  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="#eee" vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 11, fill: GRAY }} tickLine={false} axisLine={{ stroke: '#ddd' }} minTickGap={16} />
          <YAxis tickFormatter={v => rpShort(v).replace('Rp ', '')} tick={{ fontSize: 11, fill: GRAY }} tickLine={false} axisLine={false} width={56} />
          <Tooltip
            formatter={(v: number, name: string) => [rp(v), name]}
            labelStyle={{ color: '#020000', fontWeight: 600 }}
            contentStyle={{ borderRadius: 8, borderColor: '#e5e5e5', fontSize: 12 }}
            cursor={{ stroke: '#ccc' }}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <Line type="monotone" dataKey="net" name="Net sales" stroke={BLUE} strokeWidth={2} dot={false} activeDot={{ r: 4 }} connectNulls={false} />
          {cmpLabel && <Line type="monotone" dataKey="cmp" name={cmpLabel.replace('vs ', '')} stroke={GRAY} strokeWidth={2} strokeDasharray="4 4" dot={false} activeDot={{ r: 4 }} connectNulls={false} />}
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}
