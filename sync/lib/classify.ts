/** Claude classification for reviews and mentions (structured output, validated with zod). */
import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'

const MODEL = process.env.CEO_CLASSIFY_MODEL || 'claude-haiku-5-5'
let client: Anthropic | null = null
const ai = () => (client ??= new Anthropic())

export const THEMES = ['rasa_kopi', 'rasa_makanan', 'konsistensi', 'kecepatan', 'keramahan', 'kebersihan', 'harga', 'suasana', 'wifi_colokan', 'parkir', 'lainnya'] as const

const ReviewOut = z.object({
  sentiment: z.number().describe('-1 very negative .. 1 very positive'),
  themes: z.array(z.enum(THEMES)),
  severity: z.enum(['high', 'med', 'low']).describe('high: hygiene, food safety, staff conduct, or a serious complaint; med: clear complaint; low: neutral/positive'),
  sensitive: z.boolean().describe('mentions hygiene, food safety (sick, foreign object, spoiled), or staff conduct (rude, harassment, dishonesty)'),
  reply_draft: z.string().describe('short, warm reply in the review language (Indonesian by default), signed "Tim Strada Coffee"; acknowledge specifics; no promises of refunds'),
})
export type ReviewClass = z.infer<typeof ReviewOut>

export async function classifyReview(r: { store: string; rating: number | null; text: string | null; author: string | null }): Promise<ReviewClass | null> {
  const res = await ai().messages.parse({
    model: MODEL,
    max_tokens: 2000,
    system: 'Kamu menganalisis review Google untuk Strada Coffee (kedai kopi spesialti di Indonesia). Ikuti skema output. Review tanpa teks: nilai dari bintangnya saja, themes kosong.',
    messages: [{ role: 'user', content: `Outlet: ${r.store}\nBintang: ${r.rating ?? '-'}\nPenulis: ${r.author ?? '-'}\nReview:\n${r.text?.trim() || '(tanpa teks)'}` }],
    output_config: { format: zodOutputFormat(ReviewOut) },
  })
  if (res.stop_reason === 'refusal') return null
  return res.parsed_output ?? null
}

const MentionOut = z.object({
  relevant: z.boolean().describe('true only if the item is about Strada Coffee (the Indonesian coffee brand), not another business named Strada'),
  sentiment: z.number().describe('-1..1 toward Strada Coffee'),
  needs_response: z.boolean().describe('complaint, crisis, or misinformation that the brand should respond to'),
  store_code: z.enum(['BSD', 'LA.PIAZZA', 'MKG', 'SMB', 'SMB GOLD LOUNGE', 'SCBD', 'KEM.TOWER', 'SEMARANG', 'none']),
  summary: z.string().describe('one sentence in Indonesian'),
})
export type MentionClass = z.infer<typeof MentionOut>

export async function classifyMention(m: { title: string | null; snippet: string | null; publisher: string | null }): Promise<MentionClass | null> {
  const res = await ai().messages.parse({
    model: MODEL,
    max_tokens: 1000,
    system: 'Kamu menyaring berita dan postingan untuk brand Strada Coffee (Jakarta & Semarang; outlet BSD, La Piazza, MKG/Kelapa Gading, SMB/Summarecon Bekasi, SCBD, Kemang Tower, Semarang). Ikuti skema output.',
    messages: [{ role: 'user', content: `Sumber: ${m.publisher ?? '-'}\nJudul: ${m.title ?? '-'}\nCuplikan: ${m.snippet ?? '-'}` }],
    output_config: { format: zodOutputFormat(MentionOut) },
  })
  if (res.stop_reason === 'refusal') return null
  return res.parsed_output ?? null
}
