'use server'
import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'

/**
 * Mutations for the CEO module. They use the signed-in user's client, so RLS decides:
 * review_queue / ceo_tasks are writable by ceo/admin only (task owners may update their own tasks).
 * Finance's abnormal_transactions is never written from here.
 */

type Result = { ok: true } | { ok: false; error: string }

async function userEmail() {
  const db = await createClient()
  const { data } = await db.auth.getUser()
  return { db, email: data.user?.email ?? null }
}

export async function setReviewStatus(id: string, status: 'acknowledged' | 'resolved' | 'dismissed', note?: string): Promise<Result> {
  const { db, email } = await userEmail()
  if (!email) return { ok: false, error: 'Tidak login' }
  const patch: Record<string, unknown> = { status }
  if (status === 'resolved' || status === 'dismissed') {
    patch.resolved_by = email
    patch.resolved_at = new Date().toISOString()
    if (note) patch.resolution_note = note
  }
  const { data, error } = await db.from('review_queue').update(patch).eq('id', id).select('id')
  if (error) return { ok: false, error: error.message }
  if (!data?.length) return { ok: false, error: 'Tidak ada akses atau item tidak ditemukan' }
  revalidatePath('/dashboard/ceo')
  return { ok: true }
}

export async function reviewToTask(id: string): Promise<Result> {
  const { db, email } = await userEmail()
  if (!email) return { ok: false, error: 'Tidak login' }
  const { data: item, error: e1 } = await db.from('review_queue')
    .select('id, title, rule_code, store_code, business_date, severity, detail').eq('id', id).maybeSingle()
  if (e1 || !item) return { ok: false, error: e1?.message ?? 'Item tidak ditemukan' }
  const { data: existing } = await db.from('ceo_tasks').select('id').eq('source', 'review_queue').eq('source_id', id).limit(1)
  if (existing?.length) return { ok: false, error: 'Sudah jadi tugas' }
  const { error } = await db.from('ceo_tasks').insert({
    title: item.title,
    detail: `[${item.rule_code}] ${item.store_code ?? ''} ${item.business_date ?? ''}`.trim(),
    source: 'review_queue', source_id: id, store_code: item.store_code,
    priority: item.severity === 'high' ? 'high' : item.severity === 'low' ? 'low' : 'med',
    created_by: email,
  })
  if (error) return { ok: false, error: error.message }
  await db.from('review_queue').update({ status: 'acknowledged' }).eq('id', id).eq('status', 'open')
  revalidatePath('/dashboard/ceo')
  revalidatePath('/dashboard/ceo/tugas')
  return { ok: true }
}

export async function createTask(input: { title: string; detail?: string; store_code?: string; owner?: string; due_date?: string; priority?: 'high' | 'med' | 'low' }): Promise<Result> {
  const { db, email } = await userEmail()
  if (!email) return { ok: false, error: 'Tidak login' }
  const title = input.title.trim()
  if (!title) return { ok: false, error: 'Judul wajib diisi' }
  const { error } = await db.from('ceo_tasks').insert({
    title, detail: input.detail?.trim() || null, store_code: input.store_code || null, owner: input.owner || null,
    due_date: input.due_date || null, priority: input.priority ?? 'med', source: 'manual', created_by: email,
  })
  if (error) return { ok: false, error: error.message }
  revalidatePath('/dashboard/ceo/tugas')
  return { ok: true }
}

export async function setTaskStatus(id: string, status: 'open' | 'in_progress' | 'done'): Promise<Result> {
  const { db, email } = await userEmail()
  if (!email) return { ok: false, error: 'Tidak login' }
  const { data, error } = await db.from('ceo_tasks')
    .update({ status, done_at: status === 'done' ? new Date().toISOString() : null }).eq('id', id).select('id')
  if (error) return { ok: false, error: error.message }
  if (!data?.length) return { ok: false, error: 'Tidak ada akses' }
  revalidatePath('/dashboard/ceo/tugas')
  return { ok: true }
}

/** Evani replied on Google Maps herself (no GBP API): record the reply text and mark it replied. */
export async function markReviewReplied(id: string, replyText: string): Promise<Result> {
  const { db, email } = await userEmail()
  if (!email) return { ok: false, error: 'Tidak login' }
  const { data, error } = await db.from('reviews').update({ replied: true, reply_text: replyText.trim() || null }).eq('id', id).select('id')
  if (error) return { ok: false, error: error.message }
  if (!data?.length) return { ok: false, error: 'Tidak ada akses' }
  revalidatePath('/dashboard/ceo/reputasi')
  return { ok: true }
}
