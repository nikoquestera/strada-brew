import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import CeoShell from '@/components/ceo/CeoShell'

export const metadata: Metadata = { title: 'BREW · Command Center' }

export default async function CeoLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient()
  const { data, error } = await supabase.auth.getUser()
  if (error || !data.user?.email) redirect('/login')
  const email = data.user.email

  // Gate with the same DB function the RLS policies use (brew_users role ceo/admin). Runs as the signed-in user,
  // so no service key is needed (preview deployments have none). Fail closed.
  const { data: allowed, error: gateErr } = await supabase.rpc('is_ceo_viewer')
  if (gateErr) console.error('[ceo/layout] role check failed:', gateErr.message)
  if (allowed !== true) redirect('/dashboard/hrd')

  const { data: me } = await supabase.rpc('ceo_my_role')
  return <CeoShell userEmail={email} role={String(me ?? 'ceo')}>{children}</CeoShell>
}
