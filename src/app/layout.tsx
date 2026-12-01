import type { Metadata, Viewport } from 'next'
import './globals.css'

export const metadata: Metadata = {
  // Internal portal by default; the public careers / candidate pages set their own title (see their layout.tsx).
  title: 'BREW — Strada Internal System',
  description: 'Portal internal Strada Coffee Indonesia.',
  robots: { index: false, follow: false },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  )
}
