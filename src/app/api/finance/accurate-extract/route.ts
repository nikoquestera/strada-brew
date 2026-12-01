import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import * as fs from 'fs'
import * as path from 'path'
import { createClient } from '@/lib/supabase/server'

const SERVICE_KEY = process.env.SERVICE_SUPABASE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ALLOWED_ROLES = new Set(['FINANCE', 'ADMIN'])

export async function GET() {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!SERVICE_KEY) {
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 })
  }
  const admin = createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, SERVICE_KEY)
  const { data: brewUser } = await admin
    .from('brew_users')
    .select('role')
    .ilike('email', user.email)
    .maybeSingle()
  if (!ALLOWED_ROLES.has(String(brewUser?.role ?? '').toUpperCase())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const filePath = path.join(process.cwd(), 'Extracted_Accurate_Granular_Data.csv')
    if (!fs.existsSync(filePath)) {
      return NextResponse.json({ data: [] })
    }
    
    const csvContent = fs.readFileSync(filePath, 'utf-8')
    const lines = csvContent.split('\n').filter(l => l.trim() !== '')
    if (lines.length < 2) return NextResponse.json({ data: [] })
    
    const headers = lines[0].split(',')
    const data = []
    
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(',')
      const row: Record<string, any> = {}
      headers.forEach((h, idx) => {
        const val = cols[idx]
        // Columns 2-5 are pre-calculated totals
        row[h] = idx >= 2 ? (parseFloat(val) || 0) : val
      })
      data.push(row)
    }
    
    return NextResponse.json({ data })
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
