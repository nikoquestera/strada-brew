import type { Metadata } from 'next'

// Public, candidate-facing page: keeps the Strada Coffee careers title (root layout is the internal BREW title).
export const metadata: Metadata = {
  title: 'Strada Coffee — Karir & Lowongan Kerja',
  description: 'Bergabunglah bersama tim Strada Coffee Indonesia. Lihat posisi terbuka dan daftarkan dirimu sekarang.',
  robots: { index: true, follow: true },
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}
