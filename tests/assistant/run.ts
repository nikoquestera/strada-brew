/**
 * Tanya Strada test set. Calls the real assistant (Claude API: costs a little) with the service client.
 *   npx tsx --conditions=react-server tests/assistant/run.ts [q01 q05 ...]
 */
import { config as loadEnv } from 'dotenv'
import { readFileSync, writeFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import { askAssistant } from '../../src/lib/ceo/assistant/agent'

loadEnv({ path: '.env.local', quiet: true })

interface Q { id: string; q: string; kind: 'number' | 'pct' | 'text' | 'unavailable'; expect?: number | string; tolerance?: number; tolerance_abs?: number }

/** All numbers in an Indonesian answer: "Rp 1.922.548.995", "1,92 M", "41,2%", "3.242". */
function numbers(text: string): number[] {
  const out: number[] = []
  const re = /(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?\s*(miliar|M\b|juta|jt|rb|ribu)?/gi
  for (const m of text.matchAll(re)) {
    let v = Number(m[1].replace(/\./g, '') + (m[2] ? `.${m[2]}` : ''))
    const u = (m[3] ?? '').toLowerCase()
    if (u === 'miliar' || u === 'm') v *= 1e9
    else if (u === 'juta' || u === 'jt') v *= 1e6
    else if (u === 'rb' || u === 'ribu') v *= 1e3
    out.push(v)
  }
  return out
}

function grade(q: Q, answer: string): boolean {
  const a = answer.toLowerCase()
  if (q.kind === 'unavailable') return /belum (tersedia|ada|terhubung)|tidak (tersedia|ada data)|tidak aktif/.test(a)
  if (q.kind === 'text') return a.includes(String(q.expect).toLowerCase())
  const exp = Number(q.expect)
  const nums = numbers(answer)
  if (q.kind === 'pct') return nums.some(n => Math.abs(n - exp) <= (q.tolerance ?? 0.15))
  const tol = q.tolerance_abs ?? Math.max(1, Math.abs(exp) * 0.005)
  return nums.some(n => Math.abs(n - exp) <= tol)
}

async function main() {
  const set = JSON.parse(readFileSync('tests/assistant/questions.json', 'utf8')) as { today: string; questions: Q[] }
  const only = process.argv.slice(2)
  const qs = set.questions.filter(q => !only.length || only.includes(q.id))
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, (process.env.SERVICE_SUPABASE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)!)
  const results: Array<Q & { answer: string; pass: boolean; tools: number; error?: string }> = []
  let tokIn = 0, tokOut = 0
  // 3 at a time keeps it quick without hitting rate limits.
  for (let i = 0; i < qs.length; i += 3) {
    const batch = await Promise.all(qs.slice(i, i + 3).map(async q => {
      const r = await askAssistant(db, [{ role: 'user', content: q.q }], { today: set.today })
      tokIn += r.usage.input; tokOut += r.usage.output
      const pass = !r.error && grade(q, r.answer)
      console.log(`${pass ? '✓' : '✗'} ${q.id} ${q.q}\n   → ${r.answer.replace(/\n+/g, ' ').slice(0, 260)}${r.error ? `  [${r.error}]` : ''}`)
      return { ...q, answer: r.answer, pass, tools: r.toolCalls.length, error: r.error }
    }))
    results.push(...batch)
  }
  const passed = results.filter(r => r.pass).length
  console.log(`\n${passed}/${results.length} correct · tokens in ${tokIn.toLocaleString('id-ID')} out ${tokOut.toLocaleString('id-ID')}`)
  writeFileSync('_private/assistant-test-results.json', JSON.stringify(results, null, 2))
}
main()
