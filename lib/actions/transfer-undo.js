'use server';

// Undo pindah trip. Hanya Finance (accounting) & Owner, sama seperti menu /accounting.
// Semua perubahan terjadi di fungsi database undo_passenger_transfer (docs/sql/undo_pindah_trip.sql)
// supaya jadi satu transaksi: berhasil semua, atau tidak ada yang berubah.
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { brandServiceRoleKey, brandSupabaseUrl } from '@/lib/supabase/service-env';
import { resolveAuthoritativeRole } from '@/lib/auth/authoritative-role';
import { canAccessPath } from '@/lib/utils/roles';
import { undoError } from '@/lib/utils/transfer-undo';

async function financeOnly() {
  const { data: { user } } = await createClient().auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  // Fallback null: kalau role tidak bisa dipastikan dari data resmi, tolak.
  const role = await resolveAuthoritativeRole(user, null);
  if (!role || !canAccessPath(role, '/accounting')) return { error: 'Undo pindah trip hanya untuk Finance dan Owner.' };
  const url = brandSupabaseUrl();
  const key = brandServiceRoleKey();
  if (!url || !key) return { error: 'Service role belum di-set' };
  return { user, db: createServiceClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } }) };
}

const validId = (v) => Number.isSafeInteger(Number(v)) && Number(v) > 0;

// Lihat dulu apa yang akan terjadi, tanpa mengubah apa pun.
export async function previewUndoTransfer(oldPaxId) {
  const g = await financeOnly();
  if (g.error) return { error: g.error };
  if (!validId(oldPaxId)) return { error: 'Peserta tidak valid.' };
  const { data, error } = await g.db.rpc('undo_passenger_transfer', { p_old_pax: Number(oldPaxId), p_apply: false });
  if (error) return { error: undoError(error.message) };
  return { ok: true, ...data };
}

export async function undoPassengerTransfer({ oldPaxId, seen, reason } = {}) {
  const g = await financeOnly();
  if (g.error) return { error: g.error };
  if (!validId(oldPaxId)) return { error: 'Peserta tidak valid.' };
  const why = String(reason || '').trim().slice(0, 500);
  if (why.length < 3) return { error: 'Tulis alasan undo-nya.' };
  const { data, error } = await g.db.rpc('undo_passenger_transfer', {
    p_old_pax: Number(oldPaxId), p_apply: true, p_seen: seen || {}, p_reason: why,
    p_by: g.user.user_metadata?.full_name || g.user.email || 'unknown', p_by_id: g.user.id,
  });
  if (error) {
    console.error('[transfer-undo]', error.message);
    return { error: undoError(error.message) };
  }
  for (const t of [data.source_trip_id, data.target_trip_id]) {
    revalidatePath(`/trips/${t}`);
    revalidatePath(`/finance/payments/${t}`);
    revalidatePath(`/finance/cashflow/${t}`);
    revalidatePath(`/accounting/groups/${t}`);
  }
  for (const p of ['/trips', '/finance/payments', '/finance/cashflow', '/accounting', '/accounting/groups', '/invoices']) revalidatePath(p);
  return { ok: true, name: data.name, moved: data.moved, forfeit: data.forfeit, incomeMissing: data.forfeit > 0 && data.income_amount == null };
}
