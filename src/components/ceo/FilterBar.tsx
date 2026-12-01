'use client'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useState, useTransition } from 'react'
import { COMPARE_LABEL, PERIOD_LABEL, type Compare, type Period } from '@/lib/ceo/filters'

interface StoreOpt { code: string; entity: string }

/** Sticky global filter bar. All state lives in the URL (shareable). */
export default function FilterBar({ stores, showPeriod = true, showCompare = true }: { stores: StoreOpt[]; showPeriod?: boolean; showCompare?: boolean }) {
  const router = useRouter()
  const pathname = usePathname()
  const sp = useSearchParams()
  const [pending, start] = useTransition()
  const [open, setOpen] = useState(false)

  const entity = sp.get('entity') ?? 'all'
  const selected = (sp.get('stores') ?? '').split(',').filter(Boolean)
  const period = (sp.get('period') ?? 'mtd') as Period
  const cmp = (sp.get('cmp') ?? 'sss') as Compare

  function set(next: Record<string, string | null>) {
    const q = new URLSearchParams(sp.toString())
    for (const [k, v] of Object.entries(next)) { if (v === null || v === '') q.delete(k); else q.set(k, v) }
    start(() => router.push(`${pathname}?${q}`))
  }
  function toggleStore(code: string) {
    const s = new Set(selected)
    if (s.has(code)) s.delete(code); else s.add(code)
    set({ stores: [...s].join(',') || null })
  }

  const visibleStores = stores.filter(s => entity === 'all' || s.entity === entity)
  const select = 'bg-white border border-gray-200 rounded-lg px-2 py-1.5 text-sm'

  return (
    <div className={`sticky top-0 z-20 bg-[#f6f4f2]/95 backdrop-blur border-b border-gray-200 px-4 md:px-6 py-2 flex flex-wrap items-center gap-2 ${pending ? 'opacity-60' : ''}`}>
      <select aria-label="Entitas" className={select} value={entity} onChange={e => set({ entity: e.target.value === 'all' ? null : e.target.value, stores: null })}>
        <option value="all">Semua entitas</option>
        <option value="KTN">CV KTN (Jakarta)</option>
        <option value="PRI">CV PRI (Semarang)</option>
      </select>

      <div className="relative">
        <button type="button" className={select} onClick={() => setOpen(o => !o)} aria-expanded={open}>
          {selected.length === 0 ? 'Semua outlet' : `${selected.length} outlet`} ▾
        </button>
        {open && (
          <div className="absolute mt-1 z-30 bg-white border border-gray-200 rounded-lg shadow-lg p-2 w-56 max-h-72 overflow-auto">
            {visibleStores.map(s => (
              <label key={s.code} className="flex items-center gap-2 px-2 py-1.5 text-sm hover:bg-gray-50 rounded cursor-pointer">
                <input type="checkbox" checked={selected.includes(s.code)} onChange={() => toggleStore(s.code)} />{s.code}
              </label>
            ))}
            {selected.length > 0 && <button className="mt-1 text-xs text-strada-blue px-2" onClick={() => set({ stores: null })}>Reset</button>}
          </div>
        )}
      </div>

      {showPeriod && (
        <select aria-label="Periode" className={select} value={period} onChange={e => set({ period: e.target.value, from: null, to: null })}>
          {(Object.keys(PERIOD_LABEL) as Period[]).map(p => <option key={p} value={p}>{PERIOD_LABEL[p]}</option>)}
        </select>
      )}
      {showPeriod && period === 'custom' && (
        <>
          <input type="date" aria-label="Dari" className={select} value={sp.get('from') ?? ''} onChange={e => set({ from: e.target.value })} />
          <input type="date" aria-label="Sampai" className={select} value={sp.get('to') ?? ''} onChange={e => set({ to: e.target.value })} />
        </>
      )}
      {showCompare && (
        <select aria-label="Bandingkan" className={select} value={cmp} onChange={e => set({ cmp: e.target.value })}>
          {(Object.keys(COMPARE_LABEL) as Compare[]).map(c => <option key={c} value={c}>{COMPARE_LABEL[c]}</option>)}
        </select>
      )}
    </div>
  )
}
