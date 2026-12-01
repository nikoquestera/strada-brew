import { createClient } from '@/lib/supabase/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import CeoShell from '@/components/ceo/CeoShell'

export const metadata: Metadata = { title: 'BREW · Command Center' }

const SERVICE_KEY = process.env.SERVICE_SUPABASE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ALLOWED = new Set(['ceo', 'admin'])

export default async function CeoLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient()
  const { data, error } = await supabase.auth.getUser()
  if (error || !data.user?.email) redirect('/login')
  const email = data.user.email

  // Role check via service client (same pattern as the other modules). Fail closed: no role → no CEO data.
  let role = ''
  try {
    const admin = createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, SERVICE_KEY!)
    const { data: u } = await admin.from('brew_users').select('role').ilike('email', email).maybeSingle()
    role = String(u?.role ?? '').toLowerCase()
  } catch (err) {
    console.error('[ceo/layout] role check failed:', err)
  }
  if (!ALLOWED.has(role)) redirect('/dashboard/hrd')

  return <CeoShell userEmail={email} role={role}>{children}</CeoShell>
}
