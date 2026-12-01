'use client'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { MessageCircle, Send, X } from 'lucide-react'
import { createTask } from '@/app/dashboard/ceo/actions'

interface Source { view: string; label: string; filters: string; href: string | null; rows: number }
interface Draft { title: string; detail?: string; store_code?: string; owner?: string; due_date?: string; priority?: 'high' | 'med' | 'low' }
interface Msg { role: 'user' | 'assistant'; content: string; sources?: Source[]; drafts?: Draft[]; error?: boolean }

const PAGE_NAME: Record<string, string> = {
  '/dashboard/ceo': 'Hari Ini', '/dashboard/ceo/performa': 'Performa', '/dashboard/ceo/menu': 'Menu & Produk',
  '/dashboard/ceo/kasir': 'Kasir & Kontrol', '/dashboard/ceo/tugas': 'Tugas',
}
const EXAMPLES = ['Berapa net sales grup kemarin?', 'Outlet mana yang void %-nya paling tinggi bulan ini?', 'Menu terlaris di SMB minggu lalu?']

/** Minimal formatting: **bold**, line breaks, "- " bullets. No HTML from the model is rendered. */
function Rich({ text }: { text: string }) {
  const inline = (s: string): ReactNode[] => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') ? <strong key={i}>{p.slice(2, -2)}</strong> : p))
  return (
    <div className="space-y-1">
      {text.split('\n').filter(l => l.trim() !== '').map((l, i) =>
        /^\s*[-•]\s+/.test(l)
          ? <div key={i} className="pl-3 relative"><span className="absolute left-0">·</span>{inline(l.replace(/^\s*[-•]\s+/, ''))}</div>
          : <p key={i}>{inline(l)}</p>)}
    </div>
  )
}

function DraftCard({ d }: { d: Draft }) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | string>('idle')
  return (
    <div className="mt-2 rounded-lg border border-strada-blue/40 bg-white p-2 text-xs">
      <div className="font-semibold text-sm">{d.title}</div>
      {d.detail && <div className="text-gray-600 mt-0.5">{d.detail}</div>}
      <div className="text-gray-500 mt-0.5">{[d.store_code, d.owner && `PIC ${d.owner}`, d.due_date && `tenggat ${d.due_date}`, d.priority].filter(Boolean).join(' · ')}</div>
      {state === 'saved' ? (
        <Link href="/dashboard/ceo/tugas" className="inline-block mt-1.5 text-strada-blue font-semibold">Tersimpan · buka Tugas →</Link>
      ) : (
        <button disabled={state === 'saving'} className="mt-1.5 px-2.5 py-1 rounded-md bg-strada-blue text-white font-semibold disabled:opacity-50"
          onClick={async () => { setState('saving'); const r = await createTask(d); setState(r.ok ? 'saved' : r.error ?? 'Gagal') }}>
          {state === 'saving' ? 'Menyimpan…' : 'Simpan tugas'}
        </button>
      )}
      {state !== 'idle' && state !== 'saving' && state !== 'saved' && <div className="text-strada-coral mt-1">{state}</div>}
    </div>
  )
}

export default function AssistantPanel() {
  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const pathname = usePathname()
  const sp = useSearchParams()
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }) }, [msgs, busy])

  async function ask(text: string) {
    const q = text.trim()
    if (!q || busy) return
    const next: Msg[] = [...msgs, { role: 'user', content: q }]
    setMsgs(next); setInput(''); setBusy(true)
    try {
      const res = await fetch('/api/ceo/assistant', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: next.filter(m => !m.error).map(m => ({ role: m.role, content: m.content })),
          page: PAGE_NAME[pathname] ?? pathname,
          from: sp.get('from') ?? undefined, to: sp.get('to') ?? undefined,
          stores: sp.get('stores')?.split(',').filter(Boolean),
        }),
      })
      const j = await res.json()
      setMsgs([...next, res.ok
        ? { role: 'assistant', content: j.answer, sources: j.sources, drafts: j.drafts }
        : { role: 'assistant', content: j.error ?? 'Gagal menghubungi asisten.', error: true }])
    } catch {
      setMsgs([...next, { role: 'assistant', content: 'Gagal menghubungi asisten. Periksa koneksi.', error: true }])
    } finally { setBusy(false) }
  }

  return (
    <>
      {!open && (
        <button onClick={() => setOpen(true)} aria-label="Buka Tanya Strada"
          className="fixed z-40 right-4 bottom-20 md:bottom-6 flex items-center gap-2 rounded-full bg-strada-blue text-white px-4 py-3 shadow-lg hover:bg-strada-dark-teal">
          <MessageCircle size={18} /> <span className="text-sm font-semibold">Tanya Strada</span>
        </button>
      )}
      {open && (
        <aside role="dialog" aria-label="Tanya Strada"
          className="fixed z-50 inset-0 md:inset-auto md:right-4 md:bottom-4 md:top-4 md:w-[420px] flex flex-col bg-gray-50 md:rounded-xl md:border md:border-gray-200 shadow-2xl">
          <header className="flex items-center justify-between px-4 py-3 bg-strada-black text-strada-foam md:rounded-t-xl">
            <div>
              <div className="font-semibold">Tanya Strada</div>
              <div className="text-[11px] opacity-70">{PAGE_NAME[pathname] ?? 'Command Center'}{sp.get('from') ? ` · ${sp.get('from')} – ${sp.get('to')}` : ''}{sp.get('stores') ? ` · ${sp.get('stores')}` : ''}</div>
            </div>
            <button onClick={() => setOpen(false)} aria-label="Tutup" className="p-1 hover:opacity-80"><X size={18} /></button>
          </header>

          <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3 text-sm">
            {msgs.length === 0 && (
              <div className="text-gray-600 space-y-2">
                <p>Tanya apa saja tentang penjualan, menu, kasir, atau antrean review. Jawaban selalu menyebut sumber datanya.</p>
                {EXAMPLES.map(e => (
                  <button key={e} onClick={() => ask(e)} className="block w-full text-left rounded-lg border border-gray-200 bg-white px-3 py-2 hover:border-strada-blue">{e}</button>
                ))}
              </div>
            )}
            {msgs.map((m, i) => (
              <div key={i} className={m.role === 'user' ? 'flex justify-end' : ''}>
                <div className={m.role === 'user'
                  ? 'max-w-[85%] rounded-2xl rounded-br-sm bg-strada-blue text-white px-3 py-2'
                  : `rounded-2xl rounded-bl-sm bg-white border px-3 py-2 ${m.error ? 'border-strada-coral/50 text-strada-coral' : 'border-gray-200'}`}>
                  {m.role === 'assistant' ? <Rich text={m.content} /> : m.content}
                  {m.drafts?.map((d, k) => <DraftCard key={k} d={d} />)}
                  {!!m.sources?.length && (
                    <div className="mt-2 pt-2 border-t border-gray-100 space-y-1 text-[11px] text-gray-500">
                      {m.sources.map((s, k) => (
                        <div key={k}>
                          Sumber: {s.label} · {s.filters}
                          {s.href && <> · <Link href={s.href} className="text-strada-blue font-semibold hover:underline">lihat data</Link></>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {busy && <div className="text-gray-500 text-xs px-1">Mencari data…</div>}
            <div ref={end} />
          </div>

          <form onSubmit={e => { e.preventDefault(); ask(input) }} className="p-3 border-t border-gray-200 bg-white md:rounded-b-xl flex gap-2">
            <input value={input} onChange={e => setInput(e.target.value)} placeholder="Tulis pertanyaan…" aria-label="Pertanyaan"
              className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:border-strada-blue" />
            <button type="submit" disabled={busy || !input.trim()} aria-label="Kirim" className="rounded-lg bg-strada-blue text-white px-3 disabled:opacity-40"><Send size={16} /></button>
          </form>
        </aside>
      )}
    </>
  )
}
