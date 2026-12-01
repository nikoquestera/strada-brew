import Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'
import { runTool, TOOLS, type Source, type TaskDraft } from './tools'

export const ASSISTANT_MODEL = process.env.CEO_ASSISTANT_MODEL || 'claude-sonnet-5-5'
const MAX_STEPS = 8

export interface ChatTurn { role: 'user' | 'assistant'; content: string }
export interface AssistantContext { page?: string; from?: string; to?: string; stores?: string[]; today: string }
export interface AssistantResult {
  answer: string
  sources: Source[]
  drafts: TaskDraft[]
  toolCalls: Array<{ name: string; input: unknown; rows?: number; error?: string }>
  usage: { input: number; output: number }
  error?: string
}

// Stable system prompt (cached). Volatile context (today, page, filters) goes in a separate block after it.
const SYSTEM = `Kamu adalah "Tanya Strada", asisten data untuk Evani (pemilik Strada Coffee) di BREW Command Center.

Aturan:
- Jawab dalam Bahasa Indonesia, singkat dan langsung: angka utama dulu, lalu 1–3 poin penjelasan bila perlu.
- Setiap angka HARUS berasal dari hasil tool pada percakapan ini. Jangan pernah mengira, mengestimasi, atau mengarang angka.
  Bila datanya tidak ada (tool mengembalikan 0 baris, outlet belum punya data, atau topik di luar data yang tersedia), katakan dengan jelas bahwa datanya belum tersedia.
- Uang: format "Rp 12.345.678" (titik pemisah ribuan). Persen: satu desimal, koma desimal ("12,5%").
- Tanggal bisnis memakai WIB. "Hari ini", "kemarin", "minggu ini" (Senin–Minggu), "bulan ini" dihitung dari tanggal hari ini yang diberikan.
- Bila periode tidak disebut, pakai filter halaman yang aktif.
- Hitung rasio dari jumlah (lihat deskripsi tool). Bandingkan periode dengan panjang yang sama dan sebutkan periode pembandingnya.
- Data yang belum terhubung: Accurate (laba rugi, HPP, biaya), Google review, mention/berita, dokumen SOP. Untuk pertanyaan itu, katakan belum tersedia.
- Outlet aktif: BSD, LA.PIAZZA, MKG, SMB, SMB GOLD LOUNGE, SCBD, KEM.TOWER (Quinos, CV KTN Jakarta) dan SEMARANG (Solis, CV PRI). SMS tidak aktif.
- Tugas: hanya pakai draft_task bila diminta; jelaskan bahwa tugas baru tersimpan setelah tombol "Simpan tugas" diklik.
- Jangan menulis tabel lebih dari 10 baris. Jangan menyebut nama tool atau SQL kepada pengguna.`

let client: Anthropic | null = null
const getClient = () => (client ??= new Anthropic())

export async function askAssistant(db: SupabaseClient, history: ChatTurn[], ctx: AssistantContext): Promise<AssistantResult> {
  const sources: Source[] = []
  const drafts: TaskDraft[] = []
  const toolCalls: AssistantResult['toolCalls'] = []
  const usage = { input: 0, output: 0 }

  const contextNote = [
    `Hari ini (WIB): ${ctx.today}.`,
    ctx.page ? `Halaman aktif: ${ctx.page}.` : '',
    ctx.from && ctx.to ? `Filter periode halaman: ${ctx.from} s/d ${ctx.to}.` : '',
    ctx.stores?.length ? `Filter outlet halaman: ${ctx.stores.join(', ')}.` : 'Filter outlet halaman: semua outlet.',
  ].filter(Boolean).join(' ')

  const messages: Anthropic.Beta.BetaMessageParam[] = history.slice(-12).map(t => ({ role: t.role, content: t.content }))
  const tools = TOOLS.map((t, i) => (i === TOOLS.length - 1 ? { ...t, cache_control: { type: 'ephemeral' as const } } : t))

  for (let step = 0; step < MAX_STEPS; step++) {
    let res: Anthropic.Beta.BetaMessage
    try {
      res = await getClient().beta.messages.create({
        model: ASSISTANT_MODEL,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium' },
        system: [
          { type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } },
          { type: 'text', text: contextNote },
        ],
        tools,
        messages,
      })
    } catch (e) {
      const msg = e instanceof Anthropic.APIError ? `${e.status ?? ''} ${e.message}` : e instanceof Error ? e.message : String(e)
      return { answer: 'Maaf, asisten sedang tidak bisa dihubungi. Coba lagi sebentar.', sources, drafts, toolCalls, usage, error: msg }
    }
    usage.input += res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0)
    usage.output += res.usage.output_tokens

    if (res.stop_reason === 'refusal') {
      return { answer: 'Maaf, pertanyaan ini tidak bisa saya jawab.', sources, drafts, toolCalls, usage, error: 'refusal' }
    }
    messages.push({ role: 'assistant', content: res.content })
    const uses = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use')
    if (res.stop_reason !== 'tool_use' || !uses.length) {
      if (res.stop_reason === 'pause_turn') continue
      const answer = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map(b => b.text).join('\n').trim()
      return { answer: answer || 'Maaf, saya tidak menemukan jawaban.', sources, drafts, toolCalls, usage }
    }

    // Run all tool calls of this turn in parallel; return every result in one user message.
    const outcomes = await Promise.all(uses.map(u => runTool(db, u.name, u.input)))
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = uses.map((u, i) => {
      const o = outcomes[i]
      toolCalls.push({ name: u.name, input: u.input, rows: o.source?.rows, error: o.isError ? o.content : undefined })
      if (o.source && !o.isError && !sources.some(s => s.href === o.source!.href && s.filters === o.source!.filters)) sources.push(o.source)
      if (o.draft) drafts.push(o.draft)
      return { type: 'tool_result', tool_use_id: u.id, content: o.content, is_error: o.isError || undefined }
    })
    messages.push({ role: 'user', content: results })
  }
  return { answer: 'Maaf, pertanyaan ini butuh terlalu banyak langkah. Coba persempit (outlet atau periode).', sources, drafts, toolCalls, usage, error: 'max_steps' }
}
