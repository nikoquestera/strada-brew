'use client'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import AssistantPanel from './AssistantPanel'
import { Bell, BarChart2, Coffee, Star, ShieldAlert, ListChecks, LogOut } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'

const NAV = [
  { label: 'Hari Ini', href: '/dashboard/ceo', icon: Bell },
  { label: 'Performa', href: '/dashboard/ceo/performa', icon: BarChart2 },
  { label: 'Menu', href: '/dashboard/ceo/menu', icon: Coffee },
  { label: 'Kasir & Kontrol', href: '/dashboard/ceo/kasir', icon: ShieldAlert },
  { label: 'Reputasi', href: '/dashboard/ceo/reputasi', icon: Star },
  { label: 'Tugas', href: '/dashboard/ceo/tugas', icon: ListChecks },
]

/** CEO module shell: sidebar on desktop, bottom tab bar on mobile. Separate from DashboardShell on purpose. */
export default function CeoShell({ children, userEmail, role }: { children: React.ReactNode; userEmail: string; role: string }) {
  const pathname = usePathname()
  const router = useRouter()
  const sp = useSearchParams()
  // Keep the filter state when switching pages (period / entity / outlets / compare).
  const keep = new URLSearchParams()
  for (const k of ['entity', 'stores', 'period', 'from', 'to', 'cmp']) { const v = sp.get(k); if (v) keep.set(k, v) }
  const qs = keep.toString() ? `?${keep}` : ''
  const isActive = (href: string) => (href === '/dashboard/ceo' ? pathname === href : pathname.startsWith(href))

  async function logout() {
    await createClient().auth.signOut()
    router.push('/login')
  }

  return (
    <div className="min-h-screen bg-[#f6f4f2] text-strada-black">
      <aside className="hidden md:flex fixed inset-y-0 left-0 w-56 flex-col bg-strada-black text-strada-foam">
        <div className="px-5 py-6 border-b border-white/10">
          <div className="text-[10px] tracking-[3px] uppercase text-strada-gray">BREW</div>
          <div className="text-lg font-semibold">Command Center</div>
        </div>
        <nav className="flex-1 px-3 py-4 flex flex-col gap-1">
          {NAV.map(({ label, href, icon: Icon }) => (
            <Link key={href} href={`${href}${qs}`}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                isActive(href) ? 'bg-strada-blue text-white' : 'text-strada-foam/80 hover:bg-white/10'}`}>
              <Icon size={16} />{label}
            </Link>
          ))}
        </nav>
        <div className="px-4 py-4 border-t border-white/10 text-xs">
          <div className="truncate">{userEmail}</div>
          <div className="text-strada-gray uppercase tracking-wider text-[10px]">{role}</div>
          <button onClick={logout} className="mt-2 flex items-center gap-1 text-strada-gray hover:text-strada-foam">
            <LogOut size={12} /> Keluar
          </button>
        </div>
      </aside>

      <main className="md:pl-56 pb-20 md:pb-8">{children}</main>
      <AssistantPanel />

      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-strada-black text-strada-foam grid grid-cols-6 border-t border-white/10">
        {NAV.map(({ label, href, icon: Icon }) => (
          <Link key={href} href={`${href}${qs}`}
            className={`flex flex-col items-center gap-0.5 py-2 text-[10px] ${isActive(href) ? 'text-white' : 'text-strada-foam/60'}`}>
            <Icon size={18} className={isActive(href) ? 'text-strada-teal' : ''} />{label.split(' ')[0]}
          </Link>
        ))}
      </nav>
    </div>
  )
}
