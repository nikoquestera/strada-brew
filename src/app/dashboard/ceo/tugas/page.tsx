import { ceoDb, getStores } from '@/lib/ceo/data'
import TaskBoard, { type Task } from '@/components/ceo/TaskBoard'

export const dynamic = 'force-dynamic'

export default async function TugasPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams
  const owner = typeof sp.owner === 'string' ? sp.owner : ''
  const store = typeof sp.store === 'string' ? sp.store : ''
  const db = await ceoDb()

  let q = db.from('ceo_tasks').select('*').order('status').order('due_date', { ascending: true, nullsFirst: false }).order('created_at', { ascending: false }).limit(500)
  if (owner) q = q.eq('owner', owner)
  if (store) q = q.eq('store_code', store)
  const [{ data: tasks, error }, stores, { data: users }] = await Promise.all([
    q, getStores(db), db.from('brew_users').select('email, full_name').order('full_name'),
  ])

  return (
    <div className="px-4 md:px-6 py-5 space-y-4 max-w-6xl">
      <header>
        <h1 className="text-xl font-semibold">Tugas</h1>
        <p className="text-sm text-gray-500">Dari review queue, catatan, atau dibuat manual. Pemilik tugas bisa memperbarui statusnya.</p>
      </header>
      {error && <p className="text-sm text-strada-coral">Gagal memuat tugas: {error.message}</p>}
      <TaskBoard
        tasks={(tasks ?? []) as Task[]}
        stores={stores.map(s => s.code)}
        owners={(users ?? []).map(u => ({ email: u.email as string, name: (u.full_name as string | null) ?? (u.email as string) }))}
        filter={{ owner, store }}
      />
    </div>
  )
}
