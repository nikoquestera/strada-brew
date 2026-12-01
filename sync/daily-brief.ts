/**
 * daily-brief — 07:30 WIB summary for Evani & Niko: yesterday's sales per store + open review items.
 *
 * Usage:
 *   npx tsx sync/daily-brief.ts                    # PREVIEW ONLY: writes _private/brief-YYYY-MM-DD.html, sends nothing
 *   npx tsx sync/daily-brief.ts --date 2026-11-30  # brief for a specific business day
 *   npx tsx sync/daily-brief.ts --send             # send via Resend (needs RESEND_API_KEY, CEO_BRIEF_TO)
 *
 * Env: NEXT_PUBLIC_SUPABASE_URL, SERVICE_SUPABASE_KEY; for --send also RESEND_API_KEY and
 *   CEO_BRIEF_TO (comma-separated recipients). Sender: brew@stradacoffee.com.
 */
import { config as loadEnv } from 'dotenv'
import * as fs from 'fs'
import * as path from 'path'
import { createClient } from '@supabase/supabase-js'

loadEnv({ path: '.env.local', quiet: true })

const BLUE = '#037894'
const CORAL = '#FF4F31'
const AMBER = '#DE9733'
const GRAY = '#8A8A8D'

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
const rp = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `Rp ${Math.round(Number(n)).toLocaleString('id-ID')}`)
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
const tanggal = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

interface SalesRow { store_code: string; net_sales: number | null; bills: number | null; atv: number | null; void_pct: number | null; sss4_avg_net: number | null; vs_sss4_pct: number | null }
interface QueueRow { origin: string; rule_code: string; severity: string; store_code: string | null; business_date: string | null; title: string }

async function main() {
  const db = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
    process.env.SERVICE_SUPABASE_KEY || requireEnv('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
  const day = arg('date') ?? addDays(todayWIB(), -1)

  const { data: sales, error: e1 } = await db.from('ceo_sales_daily')
    .select('store_code, net_sales, bills, atv, void_pct, sss4_avg_net, vs_sss4_pct').eq('business_date', day).order('net_sales', { ascending: false })
  if (e1) throw new Error(`ceo_sales_daily: ${e1.message}`)
  const { data: queue, error: e2 } = await db.from('review_queue_all')
    .select('origin, rule_code, severity, store_code, business_date, title').eq('status', 'open').eq('origin', 'brew')
    .in('severity', ['high', 'med']).gte('business_date', addDays(day, -6)).order('severity').order('business_date', { ascending: false }).limit(40)
  if (e2) throw new Error(`review_queue_all: ${e2.message}`)
  const { count: financeOpen } = await db.from('review_queue_all').select('id', { count: 'exact', head: true }).eq('origin', 'finance').eq('status', 'open')
  const { data: runs } = await db.from('sync_runs').select('source, finished_at').eq('status', 'ok').in('source', ['quinos', 'solis'])
    .order('finished_at', { ascending: false }).limit(50)

  const s = (sales ?? []) as SalesRow[]
  const q = (queue ?? []) as QueueRow[]
  const total = s.reduce((a, r) => a + Number(r.net_sales ?? 0), 0)
  const totalSss = s.reduce((a, r) => a + Number(r.sss4_avg_net ?? 0), 0)
  const fresh = ['quinos', 'solis'].map(src => {
    const r = (runs ?? []).find(x => x.source === src)
    return `${src === 'quinos' ? 'Quinos' : 'Solis'}: ${r?.finished_at ? new Date(r.finished_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'belum ada'}`
  }).join(' · ')

  const delta = (p: number | null) => p === null ? `<span style="color:${GRAY}">—</span>`
    : `<span style="color:${p < -10 ? CORAL : p < 0 ? AMBER : BLUE}">${p > 0 ? '+' : ''}${Number(p).toFixed(1)}%</span>`
  const sev = (x: string) => `<span style="display:inline-block;padding:1px 6px;border-radius:4px;color:#fff;background:${x === 'high' ? CORAL : AMBER};font-size:11px">${x === 'high' ? 'TINGGI' : 'SEDANG'}</span>`

  const html = `<!doctype html><html><body style="margin:0;background:#f6f4f2;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#020000">
<div style="max-width:640px;margin:0 auto;padding:24px">
  <div style="font-size:12px;color:${GRAY}">BREW · Ringkasan Harian</div>
  <h1 style="font-size:20px;margin:4px 0 2px">${esc(tanggal(day))}</h1>
  <div style="font-size:12px;color:${GRAY};margin-bottom:16px">Data s/d — ${esc(fresh)}</div>

  <div style="background:#fff;border-radius:8px;padding:16px;margin-bottom:16px">
    <div style="font-size:12px;color:${GRAY}">Net sales grup</div>
    <div style="font-size:26px;font-weight:700">${rp(total)}</div>
    <div style="font-size:13px">vs rata-rata 4 minggu (hari sama): ${delta(totalSss ? 100 * (total / totalSss - 1) : null)}</div>
  </div>

  <div style="background:#fff;border-radius:8px;padding:16px;margin-bottom:16px">
    <div style="font-weight:600;margin-bottom:8px">Per outlet</div>
    <table style="width:100%;border-collapse:collapse;font-size:13px">
      <tr style="color:${GRAY};text-align:right"><td style="text-align:left">Outlet</td><td>Net sales</td><td>Bill</td><td>ATV</td><td>Void %</td><td>vs 4 mgg</td></tr>
      ${s.map(r => `<tr style="text-align:right;border-top:1px solid #eee"><td style="text-align:left;padding:6px 0">${esc(r.store_code)}</td><td>${rp(r.net_sales)}</td><td>${r.bills ?? '—'}</td><td>${rp(r.atv)}</td><td>${r.void_pct ?? '—'}</td><td>${delta(r.vs_sss4_pct)}</td></tr>`).join('')}
    </table>
  </div>

  <div style="background:#fff;border-radius:8px;padding:16px;margin-bottom:16px">
    <div style="font-weight:600;margin-bottom:8px">Perlu perhatian (${q.length})</div>
    ${q.length === 0 ? `<div style="color:${GRAY};font-size:13px">Tidak ada item terbuka.</div>` : q.map(i =>
      `<div style="font-size:13px;padding:6px 0;border-top:1px solid #eee">${sev(i.severity)} <b>${esc(i.store_code ?? '')}</b> ${esc(i.business_date ?? '')} — ${esc(i.title)} <span style="color:${GRAY}">[${esc(i.rule_code)}]</span></div>`).join('')}
    ${financeOpen ? `<div style="font-size:12px;color:${GRAY};margin-top:8px">+ ${financeOpen} item finance (abnormal transactions) masih terbuka.</div>` : ''}
  </div>
  <div style="font-size:11px;color:${GRAY}">Buka BREW untuk detail sampai ke struk.</div>
</div></body></html>`

  const out = path.join('_private', `brief-${day}.html`)
  fs.mkdirSync('_private', { recursive: true })
  fs.writeFileSync(out, html)
  console.log(`brief for ${day}: ${s.length} stores, ${q.length} open items → ${out}`)

  if (!process.argv.includes('--send')) {
    console.log('preview only (pass --send to email it)')
    return
  }
  const to = requireEnv('CEO_BRIEF_TO').split(',').map(x => x.trim()).filter(Boolean)
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${requireEnv('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'BREW <brew@stradacoffee.com>', to, subject: `Ringkasan Harian Strada — ${tanggal(day)}`, html }),
  })
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`)
  console.log(`sent to ${to.length} recipient(s)`)
}

main().catch(e => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
