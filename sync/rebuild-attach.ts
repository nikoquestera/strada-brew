/** One-off: rebuild ceo_attach_day for a range. Usage: npx tsx sync/rebuild-attach.ts --from 2025-01-01 --to 2026-11-30 */
import { config as loadEnv } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { chunks } from './lib/daily'

loadEnv({ path: '.env.local', quiet: true })
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined }
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, (process.env.SERVICE_SUPABASE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)!)

async function main() {
  const from = arg('from') ?? '2025-01-01', to = arg('to')!
  let n = 0
  for (const [s, e] of chunks(from, to, 7)) {
    const { data, error } = await db.rpc('ceo_rebuild_attach', { p_from: s, p_to: e })
    if (error) { console.error(`✗ ${s}..${e}: ${error.message}`); process.exitCode = 1; continue }
    n += Number(data ?? 0)
  }
  console.log(`ceo_attach_day: ${n} store-days ${from}..${to}`)
}
main()
