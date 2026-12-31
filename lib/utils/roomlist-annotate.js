// Server: lengkapi baris trip_passengers dengan info yang dibutuhkan aturan roomlist
// (lib/utils/roomlist-members.js). Hanya membaca. Kalau gagal, baris dikembalikan apa adanya.
import { isPartialRefund } from '@/lib/utils/partial-refund';

const same = (a, b) => String(a || '').trim() === String(b || '').trim();

export async function annotateRoomlistPax(db, passengers = []) {
  const rows = passengers || [];
  if (!db || rows.length === 0) return rows;

  // 1. Penolakan visa baru di trip ini, atau bawaan dari trip lama?
  const movedRejected = rows.filter((p) => p.visa_result === 'rejected' && p.transferred_from_passenger_id);
  const fresh = new Set();
  if (movedRejected.length) {
    try {
      const { data: src } = await db.from('trip_passengers')
        .select('id, visa_result, visa_result_photo_url, visa_rejection_reason')
        .in('id', movedRejected.map((p) => p.transferred_from_passenger_id));
      const srcById = new Map((src || []).map((s) => [String(s.id), s]));
      for (const p of movedRejected) {
        const s = srcById.get(String(p.transferred_from_passenger_id));
        if (!s) continue; // baris lama tidak ketemu -> anggap bawaan (tetap tampil)
        const inherited = s.visa_result === 'rejected'
          && same(s.visa_result_photo_url, p.visa_result_photo_url)
          && same(s.visa_rejection_reason, p.visa_rejection_reason);
        if (!inherited) fresh.add(String(p.id));
      }
    } catch {}
  }

  // 2. Pengajuan refund peserta batal yang belum di-approve: di master trip masih terdaftar, jadi tetap
  //    tampil dengan tanda. Begitu di-approve finance, otomatis hilang.
  const pending = new Set();
  try {
    const tripIds = [...new Set(rows.map((p) => p.trip_id).filter(Boolean))];
    if (tripIds.length) {
      let q = db.from('refunds').select('passenger_id, reason').eq('status', 'pending_approval');
      if (tripIds.length <= 50) q = q.in('trip_id', tripIds); // daftar semua trip: ambil semua yang pending
      const { data: rf } = await q;
      for (const r of rf || []) if (!isPartialRefund(r)) pending.add(String(r.passenger_id));
    }
  } catch {}

  if (!fresh.size && !pending.size) return rows;
  return rows.map((p) => {
    const id = String(p.id);
    if (!fresh.has(id) && !pending.has(id)) return p;
    return { ...p, ...(fresh.has(id) ? { visa_rejected_here: true } : {}), ...(pending.has(id) ? { refund_pending: true } : {}) };
  });
}

// Nama + gender TL yang di-assign ke trip (trips.tl_id), untuk isi otomatis kamar TL. null = belum ada.
export async function fetchAssignedTl(db, tlId) {
  if (!db || !tlId) return null;
  try {
    const { data } = await db.from('tour_leaders').select('name, gender').eq('id', tlId).maybeSingle();
    return data?.name ? { name: data.name, gender: data.gender || '' } : null;
  } catch { return null; }
}
