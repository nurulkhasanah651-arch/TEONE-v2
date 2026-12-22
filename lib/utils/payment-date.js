// Tanggal payment (cash in) = tanggal uang masuk yang diisi finance, BUKAN tanggal input.
// Berlaku untuk input mulai 22 Des 2026 (WIB). Modul polos: aman dipakai client & server.

const WIB_MS = 7 * 3600 * 1000;

// Baris yang DIBUAT sebelum 22 Des 2026 00:00 WIB sudah masuk rekap finance -> dikunci.
export const RECAP_LOCK_BEFORE = '2026-12-22T00:00:00+07:00';

export function todayWIB(now = Date.now()) {
  return new Date(Number(now) + WIB_MS).toISOString().slice(0, 10);
}

// ISO timestamp -> tanggal WIB (YYYY-MM-DD). Kosong/ngaco -> null.
export function toWIBDate(value) {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? todayWIB(t) : null;
}

function isYMD(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// Validasi tanggal dari form finance. Kosong -> hari ini (WIB).
export function resolvePaymentDate(input, now = Date.now()) {
  const today = todayWIB(now);
  const s = String(input ?? '').trim().slice(0, 10);
  if (!s) return { date: today };
  if (!isYMD(s)) return { error: 'Tanggal payment tidak valid.' };
  if (s > today) return { error: 'Tanggal payment tidak boleh lebih dari hari ini.' };
  return { date: s };
}

// Tanggal di bukti/request yang di-approve. Uang tidak mungkin masuk setelah hari approve,
// jadi salah ketik ke masa depan (atau kosong/ngaco) dicatat di hari ini.
export function approvedPaymentDate(input, now = Date.now()) {
  return resolvePaymentDate(input, now).date || todayWIB(now);
}

// true = baris lama yang sudah direkap: tanggal & nominalnya tidak boleh ikut berubah
// gara-gara payment baru. created_at tidak terbaca -> anggap terkunci (pilihan aman).
export function isRecapLocked(row) {
  const t = new Date(row?.created_at || '').getTime();
  if (!Number.isFinite(t)) return true;
  return t < new Date(RECAP_LOCK_BEFORE).getTime();
}

// Selisih pembulatan bagi rata keluarga (round vs floor) bukan payment berbeda.
export function sameAmount(a, b) {
  return Math.abs((Number(a) || 0) - (Number(b) || 0)) <= 1;
}
