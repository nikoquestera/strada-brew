/**
 * anomalies — run ceo_detect_anomalies() over a date range and log a sync_runs row.
 *
 * Usage:
 *   npx tsx sync/anomalies.ts                         # last 3 days (WIB) through today
 *   npx tsx sync/anomalies.ts --from 2026-11-01 --to 2026-11-30
 *
 * Inserts are deduplicated in SQL (ON CONFLICT DO NOTHING), so re-runs are safe.
 * Env: NEXT_PUBLIC_SUPABASE_URL, SERVICE_SUPABASE_KEY (or SUPABASE_SERVICE_ROLE_KEY).
 */
import { config as loadEnv } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { chunks } from './lib/daily'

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
const todayWIB = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)
function addDays(d: string, n: number): string {
  const t = new Date(`${d}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + n)
  return t.toISOString().slice(0, 10)
}

async function main() {
  const db = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
    process.env.SERVICE_SUPABASE_KEY || requireEnv('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
  const to = arg('to') ?? todayWIB()
  const from = arg('from') ?? addDays(to, -3)

  const { data: run, error: runErr } = await db.from('sync_runs')
    .insert({ source: 'anomalies', mode: arg('from') ? 'manual' : 'incremental', date_from: from, date_to: to }).select('id').single()
  if (runErr) throw new Error(`sync_runs insert: ${runErr.message}`)

  // 7-day chunks keep each call under the API statement timeout. M1 is weekly (as of each chunk end).
  const byRule = new Map<string, number>()
  for (const [s, e] of chunks(from, to, 7)) {
    const { data, error } = await db.rpc('ceo_detect_anomalies', { p_from: s, p_to: e })
    if (error) {
      await db.from('sync_runs').update({ finished_at: new Date().toISOString(), status: 'error', error: `${s}..${e}: ${error.message}` }).eq('id', run.id)
      throw new Error(`ceo_detect_anomalies ${s}..${e}: ${error.message}`)
    }
    for (const r of (data ?? []) as Array<{ rule_code: string; inserted: number }>) byRule.set(r.rule_code, (byRule.get(r.rule_code) ?? 0) + r.inserted)
  }
  const rows = [...byRule].map(([rule_code, inserted]) => ({ rule_code, inserted }))
  const total = rows.reduce((s, r) => s + r.inserted, 0)
  await db.from('sync_runs').update({ finished_at: new Date().toISOString(), status: 'ok', rows_upserted: total, max_source_date: to }).eq('id', run.id)

  console.log(`anomalies ${from}..${to}: ${total} new review items`)
  for (const r of rows) console.log(`  ${r.rule_code.padEnd(3)} ${r.inserted}`)
}

main().catch(e => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
