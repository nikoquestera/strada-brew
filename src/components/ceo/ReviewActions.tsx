'use client'
import { useState, useTransition } from 'react'
import { reviewToTask, setReviewStatus } from '@/app/dashboard/ceo/actions'

/** One-tap Acknowledge / Resolve / Jadikan tugas for a review item. */
export default function ReviewActions({ id, status }: { id: string; status: string }) {
  const [pending, start] = useTransition()
  const [msg, setMsg] = useState<string | null>(null)
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) =>
    start(async () => { const r = await fn(); setMsg(r.ok ? done : r.error ?? 'Gagal') })
  const btn = 'px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors disabled:opacity-50'

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {status === 'open' && (
        <button disabled={pending} className={`${btn} border-gray-200 bg-white hover:bg-gray-50`}
          onClick={() => run(() => setReviewStatus(id, 'acknowledged'), 'Dicatat')}>Acknowledge</button>
      )}
      <button disabled={pending} className={`${btn} border-strada-blue bg-strada-blue text-white hover:bg-strada-dark-teal`}
        onClick={() => run(() => setReviewStatus(id, 'resolved'), 'Selesai')}>Resolve</button>
      <button disabled={pending} className={`${btn} border-gray-200 bg-white hover:bg-gray-50`}
        onClick={() => run(() => reviewToTask(id), 'Jadi tugas')}>Jadikan tugas</button>
      {msg && <span className="text-xs text-gray-500">{msg}</span>}
    </div>
  )
}
