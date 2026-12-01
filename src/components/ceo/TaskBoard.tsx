'use client'
import { usePathname, useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { createTask, setTaskStatus } from '@/app/dashboard/ceo/actions'
import { tanggal, todayWIBClient } from './taskDates'

export interface Task {
  id: string; title: string; detail: string | null; source: string; source_id: string | null; store_code: string | null
  owner: string | null; due_date: string | null; priority: 'high' | 'med' | 'low'; status: 'open' | 'in_progress' | 'done'
  created_by: string | null; created_at: string; done_at: string | null
}

const COLS: Array<{ key: Task['status']; label: string }> = [
  { key: 'open', label: 'Open' }, { key: 'in_progress', label: 'Dikerjakan' }, { key: 'done', label: 'Selesai' },
]
const PRIO: Record<Task['priority'], string> = { high: 'Tinggi', med: 'Sedang', low: 'Rendah' }

/** Kanban with move buttons (works on phones — no drag needed). */
export default function TaskBoard({ tasks, stores, owners, filter }: {
  tasks: Task[]; stores: string[]; owners: Array<{ email: string; name: string }>; filter: { owner: string; store: string }
}) {
  const router = useRouter()
  const pathname = usePathname()
  const [pending, start] = useTransition()
  const [err, setErr] = useState<string | null>(null)
  const [form, setForm] = useState({ title: '', store_code: '', owner: '', due_date: '', priority: 'med' as Task['priority'] })
  const today = todayWIBClient()

  const setFilter = (k: 'owner' | 'store', v: string) => {
    const q = new URLSearchParams({ ...filter, [k]: v })
    for (const [kk, vv] of [...q]) if (!vv) q.delete(kk)
    router.push(`${pathname}?${q}`)
  }
  const move = (id: string, status: Task['status']) => start(async () => {
    const r = await setTaskStatus(id, status); setErr(r.ok ? null : r.error); router.refresh()
  })
  const add = (e: React.FormEvent) => {
    e.preventDefault()
    start(async () => {
      const r = await createTask(form)
      if (r.ok) { setForm(f => ({ ...f, title: '' })); setErr(null); router.refresh() } else setErr(r.error)
    })
  }
  const ownerName = (e: string | null) => (e ? owners.find(o => o.email === e)?.name ?? e : 'Belum ada pemilik')
  const input = 'bg-white border border-gray-200 rounded-lg px-2 py-1.5 text-sm'

  return (
    <div className={`space-y-4 ${pending ? 'opacity-70' : ''}`}>
      <form onSubmit={add} className="bg-white rounded-xl border border-gray-200 p-3 flex flex-wrap gap-2 items-center">
        <input className={`${input} flex-1 min-w-[200px]`} placeholder="Tugas baru…" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} aria-label="Judul tugas" />
        <select className={input} value={form.store_code} onChange={e => setForm({ ...form, store_code: e.target.value })} aria-label="Outlet">
          <option value="">Semua outlet</option>{stores.map(s => <option key={s}>{s}</option>)}
        </select>
        <select className={input} value={form.owner} onChange={e => setForm({ ...form, owner: e.target.value })} aria-label="Pemilik">
          <option value="">Pemilik…</option>{owners.map(o => <option key={o.email} value={o.email}>{o.name}</option>)}
        </select>
        <input type="date" className={input} value={form.due_date} onChange={e => setForm({ ...form, due_date: e.target.value })} aria-label="Tenggat" />
        <select className={input} value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value as Task['priority'] })} aria-label="Prioritas">
          {(['high', 'med', 'low'] as const).map(p => <option key={p} value={p}>{PRIO[p]}</option>)}
        </select>
        <button className="bg-strada-blue text-white rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50" disabled={pending || !form.title.trim()}>Tambah</button>
      </form>

      <div className="flex flex-wrap gap-2 text-sm">
        <select className={input} value={filter.owner} onChange={e => setFilter('owner', e.target.value)} aria-label="Filter pemilik">
          <option value="">Semua pemilik</option>{owners.map(o => <option key={o.email} value={o.email}>{o.name}</option>)}
        </select>
        <select className={input} value={filter.store} onChange={e => setFilter('store', e.target.value)} aria-label="Filter outlet">
          <option value="">Semua outlet</option>{stores.map(s => <option key={s}>{s}</option>)}
        </select>
        {err && <span className="text-strada-coral self-center">{err}</span>}
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {COLS.map(col => {
          const list = tasks.filter(t => t.status === col.key)
          return (
            <section key={col.key} className="bg-white/60 rounded-xl border border-gray-200 p-2">
              <h2 className="px-2 py-1 text-sm font-semibold">{col.label} <span className="text-gray-400 font-normal">({list.length})</span></h2>
              <ul className="space-y-2 mt-1">
                {list.length === 0 && <li className="px-2 py-3 text-xs text-gray-400">Kosong</li>}
                {list.map(t => {
                  const overdue = t.status !== 'done' && t.due_date && t.due_date < today
                  return (
                    <li key={t.id} className="bg-white rounded-lg border border-gray-200 p-3 space-y-1.5">
                      <div className="text-sm font-medium">{t.title}</div>
                      {t.detail && <div className="text-xs text-gray-500">{t.detail}</div>}
                      <div className="flex flex-wrap gap-x-2 text-xs text-gray-500">
                        <span className={t.priority === 'high' ? 'text-strada-coral font-semibold' : ''}>{PRIO[t.priority]}</span>
                        {t.store_code && <span>· {t.store_code}</span>}
                        <span>· {ownerName(t.owner)}</span>
                        {t.due_date && <span className={overdue ? 'text-strada-coral font-semibold' : ''}>· {overdue ? 'lewat ' : 'tenggat '}{tanggal(t.due_date)}</span>}
                        {t.source === 'review_queue' && <span>· dari review queue</span>}
                      </div>
                      <div className="flex gap-1.5 pt-1">
                        {COLS.filter(c => c.key !== t.status).map(c => (
                          <button key={c.key} onClick={() => move(t.id, c.key)} disabled={pending}
                            className="text-xs px-2 py-1 rounded border border-gray-200 hover:bg-gray-50">→ {c.label}</button>
                        ))}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </section>
          )
        })}
      </div>
    </div>
  )
}
