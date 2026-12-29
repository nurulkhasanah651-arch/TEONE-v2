// Riwayat undo pindah trip untuk halaman Accounting (server-only; tabelnya tertutup untuk akun biasa).
import { serviceClientFor, currentBrandCode } from '@/lib/supabase/service-env';

export async function fetchTransferUndos(tripId) {
  try {
    const db = serviceClientFor(currentBrandCode());
    if (!db) return [];
    const cols = 'id, old_passenger_id, passenger_name, source_trip_id, target_trip_id, moved, forfeit, reason, undone_by, undone_at';
    const [a, b] = await Promise.all([
      db.from('transfer_undos').select(cols).eq('source_trip_id', tripId),
      db.from('transfer_undos').select(cols).eq('target_trip_id', tripId),
    ]);
    return [...(a.data || []), ...(b.data || [])].sort((x, y) => y.id - x.id);
  } catch {
    return []; // tabel belum ada: halaman tetap jalan
  }
}
