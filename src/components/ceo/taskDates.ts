export function todayWIBClient(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)
}
export function tanggal(d: string): string {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}
