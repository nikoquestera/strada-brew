/**
 * rebuild-daily — rebuild ceo_store_day / ceo_cashier_day for a date range (e.g. after a backfill).
 *   npx tsx sync/rebuild-daily.ts --from 2025-01-01 --to 2026-11-30
 */
import { config as loadEnv } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { rebuildDaily } from './lib/daily'

loadEnv({ path: '.env.local', quiet: true })

function requireEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`Missing required env var ${name}`)
  return v
}
function arg(name: string): string | undefined {
  const a = process.argv
  const i = a.indexOf(`--${name}`)
  return i >= 0 && a[i + 1] && !a[i + 1].startsWith('--') ? a[i + 1] : undefined
}

async function main() {
  const from = arg('from')
  const to = arg('to')
  if (!from || !to) throw new Error('usage: --from YYYY-MM-DD --to YYYY-MM-DD')
  const db = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
    process.env.SERVICE_SUPABASE_KEY || requireEnv('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
  const n = await rebuildDaily(db, from, to)
  console.log(`rebuilt ${n} store-days for ${from}..${to}`)
}

main().catch(e => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
