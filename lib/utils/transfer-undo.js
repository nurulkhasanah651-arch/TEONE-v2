// Teks untuk Undo pindah trip. Modul polos: aman dipakai client & server.
import { fmtDate } from '@/lib/utils/format';

export const rp = (n) => 'Rp ' + (Number(n) || 0).toLocaleString('id-ID');

const BLOCKERS = {
  moved_again: () => 'Peserta sudah pindah lagi dari trip barunya. Undo pindahan yang terakhir dulu.',
  payments: (b) => `Ada payment yang bukan dari pindahan ini: ${(b.rows || []).map((r) => `${r.type} ${rp(r.amount)}${r.paid_at ? ` (${fmtDate(r.paid_at)})` : ''}`).join(', ')}.`,
  invoices: (b) => `Ada invoice di trip baru: ${(b.rows || []).join(', ')}.`,
  refunds: () => 'Ada refund di trip baru.',
  dp_requests: () => 'Ada request DP di trip baru.',
  visa_payments: () => 'Ada pembayaran visa di trip baru.',
  visa_form: () => 'Form visa untuk trip baru sudah diisi.',
  optional_tour: () => 'Peserta sudah didaftarkan ke optional tour di trip baru.',
  reviews: () => 'Peserta sudah mengisi review di trip baru.',
  closing_draft: () => 'Ada draft closing CS untuk peserta ini di trip baru.',
  family_head: () => 'Peserta jadi kepala keluarga di trip baru. Lepas dulu grup keluarganya.',
  documents: () => 'Dokumen visa, tiket, atau pengiriman di trip baru sudah diisi.',
};
export const blockerText = (b) => (BLOCKERS[b?.kind] || (() => 'Ada data lain di trip baru.'))(b);

const FIELDS = { price_paid: 'Harga', room_type: 'Kamar', discount_amount: 'Diskon' };
// Isian yang diubah di trip baru dan ikut hilang saat undo.
export function changedText(changed = {}) {
  const keys = Object.keys(changed || {});
  const known = keys.filter((k) => FIELDS[k]).map((k) => {
    const v = changed[k];
    return `${FIELDS[k]} ${typeof v === 'number' ? rp(v) : (v || '-')}`;
  });
  const rest = keys.filter((k) => !FIELDS[k]).map((k) => k.replace(/_/g, ' '));
  return [...known, ...rest];
}

export function undoError(message = '') {
  if (/NOT_TRANSFERRED/.test(message)) return 'Peserta ini sudah tidak berstatus pindah trip. Refresh halaman ya.';
  if (/NEW_PAX_MISSING/.test(message)) return 'Data peserta di trip baru sudah tidak ada, jadi tidak bisa di-undo dari sini.';
  if (/STALE|BLOCKED/.test(message)) return 'Data di trip baru barusan berubah. Tutup jendela ini lalu buka lagi.';
  if (/undo_passenger_transfer|transfer_undos/.test(message)) return 'Fitur undo belum aktif di database brand ini.';
  return 'Undo gagal, tidak ada data yang berubah. ' + message;
}
