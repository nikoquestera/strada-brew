/** Formatting helpers for the CEO dashboard (Indonesian locale, IDR). */

export function rp(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—'
  const v = Math.round(Number(n))
  return `${v < 0 ? '-' : ''}Rp ${Math.abs(v).toLocaleString('id-ID')}`
}

/** Compact rupiah for tight tiles: Rp 12,3 jt / Rp 1,2 M */
export function rpShort(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  const v = Number(n)
  const a = Math.abs(v)
  if (a >= 1e9) return `Rp ${(v / 1e9).toLocaleString('id-ID', { maximumFractionDigits: 1 })} M`
  if (a >= 1e6) return `Rp ${(v / 1e6).toLocaleString('id-ID', { maximumFractionDigits: 1 })} jt`
  if (a >= 1e3) return `Rp ${(v / 1e3).toLocaleString('id-ID', { maximumFractionDigits: 0 })} rb`
  return rp(v)
}

export function pct(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—'
  return `${Number(n).toLocaleString('id-ID', { maximumFractionDigits: digits, minimumFractionDigits: digits })}%`
}

export function signedPct(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—'
  return `${n > 0 ? '+' : ''}${pct(n, digits)}`
}

export function num(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return Math.round(Number(n)).toLocaleString('id-ID')
}

export function tanggal(d: string, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }): string {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString('id-ID', { ...opts, timeZone: 'UTC' })
}

export function jamWIB(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/** Tailwind text colour for a change: Coral for bad, Amber for slightly bad, default otherwise. */
export function deltaTone(n: number | null | undefined, badBelow = -10): string {
  if (n === null || n === undefined) return 'text-gray-400'
  if (n <= badBelow) return 'text-strada-coral'
  if (n < 0) return 'text-strada-amber'
  return 'text-gray-900'
}
