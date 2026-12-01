'use client'
import { useState } from 'react'
import { markReviewReplied } from '@/app/dashboard/ceo/actions'

/** Edit the drafted reply, copy it, open the place on Maps to paste, then mark as replied. */
export default function ReviewReply({ id, draft, placeId }: { id: string; draft: string; placeId: string | null }) {
  const [text, setText] = useState(draft)
  const [state, setState] = useState<'idle' | 'copied' | 'saving' | 'done' | string>('idle')
  if (state === 'done') return <p className="text-xs text-strada-blue font-semibold">Ditandai sudah dibalas.</p>
  return (
    <div className="mt-2 space-y-2">
      <textarea value={text} onChange={e => setText(e.target.value)} rows={3} aria-label="Draf balasan"
        className="w-full rounded-lg border border-gray-300 p-2 text-sm focus:outline-none focus:border-strada-blue" />
      <div className="flex flex-wrap gap-2 text-xs">
        <button className="px-2.5 py-1 rounded-md border border-gray-300 hover:border-strada-blue"
          onClick={async () => { await navigator.clipboard.writeText(text); setState('copied') }}>{state === 'copied' ? 'Tersalin ✓' : 'Salin balasan'}</button>
        {placeId && (
          <a className="px-2.5 py-1 rounded-md border border-gray-300 hover:border-strada-blue" target="_blank" rel="noreferrer"
            href={`https://search.google.com/local/reviews?placeid=${encodeURIComponent(placeId)}`}>Buka di Google Maps ↗</a>
        )}
        <button disabled={state === 'saving'} className="px-2.5 py-1 rounded-md bg-strada-blue text-white font-semibold disabled:opacity-50"
          onClick={async () => { setState('saving'); const r = await markReviewReplied(id, text); setState(r.ok ? 'done' : r.error) }}>Tandai sudah dibalas</button>
      </div>
      {!['idle', 'copied', 'saving'].includes(state) && <p className="text-xs text-strada-coral">{state}</p>}
    </div>
  )
}
