import type { Freshness } from '@/lib/ceo/data'
import { jamWIB } from '@/lib/ceo/format'

/** "Data s/d HH:MM" per source. Stale = amber badge; not-yet-connected sources say so explicitly. */
export default function FreshnessStrip({ items }: { items: Freshness[] }) {
  return (
    <div className="flex flex-wrap gap-2 text-xs">
      {items.map(f => (
        <span key={f.source}
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 border ${
            !f.connected ? 'border-gray-200 text-gray-400 bg-white'
              : f.stale ? 'border-strada-amber/40 bg-strada-amber/10 text-[#8a5a12]'
              : 'border-gray-200 bg-white text-gray-700'}`}
          title={f.stale ? 'Tidak ada sync berhasil dalam 2 jam terakhir' : undefined}>
          <span className={`h-1.5 w-1.5 rounded-full ${!f.connected ? 'bg-gray-300' : f.stale ? 'bg-strada-amber' : 'bg-strada-blue'}`} />
          <b className="font-semibold">{f.label}</b>
          {!f.connected ? 'belum terhubung' : f.lastOk ? `data s/d ${jamWIB(f.lastOk)}` : 'belum pernah sync'}
          {f.stale && f.connected && <span className="font-semibold">· basi</span>}
        </span>
      ))}
    </div>
  )
}
