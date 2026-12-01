import { NextResponse, type NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { askAssistant, ASSISTANT_MODEL, type ChatTurn } from '@/lib/ceo/assistant/agent'
import { todayWIB } from '@/lib/ceo/filters'

export const maxDuration = 120

interface Body { messages?: ChatTurn[]; page?: string; from?: string; to?: string; stores?: string[] }

export async function POST(req: NextRequest) {
  const db = await createClient()
  const { data: auth } = await db.auth.getUser()
  if (!auth.user) return NextResponse.json({ error: 'Tidak login' }, { status: 401 })
  // Same gate as the CEO pages: RLS helper is_ceo_viewer() (ceo/admin).
  const { data: allowed } = await db.rpc('is_ceo_viewer')
  if (!allowed) return NextResponse.json({ error: 'Tidak ada akses' }, { status: 403 })

  const body = (await req.json().catch(() => ({}))) as Body
  const history = (body.messages ?? [])
    .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map(m => ({ role: m.role, content: m.content.slice(0, 4000) }))
  const question = history.at(-1)
  if (!question || question.role !== 'user') return NextResponse.json({ error: 'Pertanyaan kosong' }, { status: 400 })

  const started = Date.now()
  const r = await askAssistant(db, history, {
    page: body.page, from: body.from, to: body.to, stores: Array.isArray(body.stores) ? body.stores.map(String) : undefined, today: todayWIB(),
  })

  const { data: log } = await db.from('assistant_log').insert({
    user_email: auth.user.email, page: [body.page, body.from && `${body.from}..${body.to}`, body.stores?.join(',')].filter(Boolean).join(' · '),
    question: question.content, answer: r.answer, tool_calls: r.toolCalls, model: ASSISTANT_MODEL,
    input_tokens: r.usage.input, output_tokens: r.usage.output, duration_ms: Date.now() - started, error: r.error ?? null,
  }).select('id').maybeSingle()

  return NextResponse.json({ answer: r.answer, sources: r.sources, drafts: r.drafts, logId: log?.id ?? null })
}
