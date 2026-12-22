// REFUND SEBAGIAN: uang yang dikembalikan ke peserta yang TETAP ikut trip
// (kelebihan transfer, atau optional/biaya yang batal).
//
// Disimpan di tabel `refunds` yang sama dengan refund peserta batal, dibedakan lewat `reason`:
//   sebagian:<kelebihan|optional>:<jenis payment asal>      mis. "sebagian:kelebihan:Pelunasan"
//
// Prinsip hitungan:
//   - participant_payments TIDAK PERNAH diubah -> cash in & tanggalnya tetap seperti yang direkap.
//   - Dibayar  = semua payment − semua refund sebagian.
//   - Tagihan  = turun hanya untuk `optional` (biayanya memang batal). `kelebihan` tidak mengubah tagihan.
//   - Cash out = 1 item HPP kategori "Refund" (trip_finance_items), dibuat saat refund di-approve.
// Modul polos: aman dipakai client & server.
import { POKOK_MILESTONES, STD_PAYMENT_TYPES, guessIsAddon } from '@/lib/utils/payment-types';

export const PARTIAL_PREFIX = 'sebagian:';
export const PARTIAL_KINDS = {
  kelebihan: { label: 'Kelebihan transfer', icon: '↩' },
  optional: { label: 'Optional / biaya batal', icon: '🎟' },
};
// Penanda di trip_finance_items.source untuk item cash out refund sebagian.
export const PARTIAL_HPP_SOURCE = 'refund_sebagian';

const num = (v) => Number(v) || 0;

export function buildPartialReason(kind, type) {
  return `${PARTIAL_PREFIX}${kind}:${String(type || '').trim()}`;
}

// null = bukan refund sebagian.
export function parsePartialReason(reason) {
  const s = String(reason || '');
  if (!s.startsWith(PARTIAL_PREFIX)) return null;
  const rest = s.slice(PARTIAL_PREFIX.length);
  const i = rest.indexOf(':');
  const kind = i < 0 ? rest : rest.slice(0, i);
  if (!PARTIAL_KINDS[kind]) return null;
  return { kind, type: i < 0 ? '' : rest.slice(i + 1) };
}

export function isPartialRefund(refund) {
  return !!parsePartialReason(refund?.reason);
}

export function partialReasonLabel(reason) {
  const p = parsePartialReason(reason);
  if (!p) return reason || '';
  return `${PARTIAL_KINDS[p.kind].label}${p.type ? ` (${p.type})` : ''}`;
}

// Payment jenis ini membayar POKOK (harga paket), bukan biaya tambahan?
// Khasanah: visa & asuransi wajib -> bagian pokok.
export function isPokokType(type, khasanah = false) {
  const t = String(type || '').trim();
  if (POKOK_MILESTONES.includes(t)) return true;
  if (STD_PAYMENT_TYPES.includes(t)) return !!khasanah; // Visa / Asuransi
  return !guessIsAddon(t);
}

export function refundedTotal(refunds = []) {
  return (refunds || []).reduce((s, r) => s + num(r.refund_amount), 0);
}

// Payment + refund sebagai baris negatif berjenis sama, supaya semua rumus "total dibayar" yang
// sudah ada (termasuk filter pokok/addon) otomatis bersih. HANYA untuk menghitung nominal:
// jangan dipakai untuk mengecek "sudah ada payment jenis X" atau untuk cash in.
export function withRefunds(payments = [], refunds = []) {
  if (!refunds?.length) return payments || [];
  const flag = {};
  for (const p of payments || []) if (typeof p?.is_addon === 'boolean') flag[p.type] = p.is_addon;
  return [
    ...(payments || []),
    ...refunds.map((r) => {
      const type = parsePartialReason(r.reason)?.type || '';
      return { passenger_id: r.passenger_id, type, amount: -num(r.refund_amount), is_addon: flag[type] ?? null, _refund: true };
    }),
  ];
}

// Tagihan yang ikut hilang karena biayanya batal. match(type) membatasi jenis (mis. pokok saja).
export function billCut(refunds = [], match = null) {
  return (refunds || []).reduce((s, r) => {
    const p = parsePartialReason(r.reason);
    if (p?.kind !== 'optional' || (match && !match(p.type))) return s;
    return s + num(r.refund_amount);
  }, 0);
}

// Tagihan yang ikut hilang dari HARGA PAKET (price_paid / harga master). Trip `_harga_final`: semua
// biaya sudah di dalam harga paket, jadi semua refund optional ikut memotong.
export function pokokCut(refunds = [], { breakdown = null, khasanah = false } = {}) {
  return billCut(refunds, breakdown?._harga_final === true ? null : (t) => isPokokType(t, khasanah));
}

// Refund yang uangnya TIDAK ada di proyeksi income: kelebihan transfer (di luar harga jual), dan
// refund milik peserta yang sudah tidak aktif (income-nya sudah tidak diproyeksikan).
// Dicatat juga sebagai income supaya cash out-nya tidak memotong profit yang tidak pernah dihitung.
export function projectionOffset(refunds = [], isActive = () => true) {
  return (refunds || []).reduce((s, r) => {
    const p = parsePartialReason(r.reason);
    if (!p || (p.kind === 'optional' && isActive(String(r.passenger_id)))) return s;
    return s + num(r.refund_amount);
  }, 0);
}

export function partialByPassenger(refunds = []) {
  const out = {};
  for (const r of refunds || []) {
    if (!isPartialRefund(r)) continue;
    const k = String(r.passenger_id);
    (out[k] = out[k] || []).push(r);
  }
  return out;
}

// Nominal tiap payment setelah refund (urutan sama dgn input). Dipotong dari jenis asalnya dulu,
// sisanya dari payment lain. Dipakai saat dana peserta disalin ke trip lain.
export function netAmounts(payments = [], refunds = []) {
  const net = (payments || []).map((p) => num(p.amount));
  for (const r of refunds || []) {
    let left = num(r.refund_amount);
    const type = parsePartialReason(r.reason)?.type;
    const idx = net.map((_, i) => i);
    const order = [...idx.filter((i) => payments[i].type === type), ...idx.filter((i) => payments[i].type !== type)];
    for (const i of order) {
      if (left <= 0) break;
      const cut = Math.min(Math.max(net[i], 0), left);
      net[i] -= cut; left -= cut;
    }
  }
  return net;
}

// Refund sebagian yang SUDAH di-approve (uang sudah keluar). Gagal baca -> dianggap tidak ada,
// supaya layar pembayaran tetap tampil seperti sebelum fitur ini.
export async function fetchPartialRefunds(db, { tripId = null, passengerIds = null } = {}) {
  const ids = passengerIds ? [...new Set(passengerIds.filter((x) => x != null).map(String))] : null;
  if (ids && !ids.length) return [];
  const chunks = ids ? [] : [null];
  for (let i = 0; ids && i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
  const out = [];
  try {
    for (const chunk of chunks) {
      for (let from = 0; ; from += 1000) {
        let q = db.from('refunds')
          .select('id, passenger_id, trip_id, reason, reason_detail, refund_amount, status, hpp_item_id, processed_at, approved_at')
          .eq('status', 'approved').like('reason', `${PARTIAL_PREFIX}%`);
        if (tripId) q = q.eq('trip_id', tripId);
        if (chunk) q = q.in('passenger_id', chunk);
        const { data, error } = await q.order('id', { ascending: true }).range(from, from + 999);
        if (error) throw new Error(error.message);
        out.push(...(data || []));
        if (!data || data.length < 1000) break;
      }
    }
  } catch (e) {
    console.error('[partial-refund] gagal baca refunds:', e?.message);
    return [];
  }
  return out;
}

// Beberapa layar mengambil trip_finance_items tanpa paginasi (berhenti di 1000 baris), jadi cash out
// refund sebagian bisa tidak ikut terambil. Tambahkan yang belum ada; baris lain tidak disentuh.
// `items` harus memuat kolom id.
export async function withPartialHpp(db, items = [], cols = '*') {
  const list = items || [];
  try {
    const have = new Set(list.map((i) => String(i.id)));
    const extra = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from('trip_finance_items').select(cols)
        .eq('source', PARTIAL_HPP_SOURCE).eq('item_type', 'hpp')
        .order('id', { ascending: true }).range(from, from + 999);
      if (error) throw new Error(error.message);
      extra.push(...(data || []).filter((i) => !have.has(String(i.id))));
      if (!data || data.length < 1000) break;
    }
    return extra.length ? [...list, ...extra] : list;
  } catch (e) {
    console.error('[partial-refund] gagal baca cash out refund:', e?.message);
    return list;
  }
}

// Item cash out refund sebagian terikat dengan refund-nya: kalau dihapus/diubah sendirian, cicilan
// peserta tetap berkurang padahal cash out-nya hilang. Balikan pesan error, atau null kalau bukan.
export async function partialHppLock(db, itemId) {
  const { data } = await db.from('trip_finance_items').select('source').eq('id', itemId).maybeSingle();
  return data?.source === PARTIAL_HPP_SOURCE
    ? 'Ini cash out dari refund sebagian peserta. Untuk membatalkan, klik Undo di menu Refunds, lalu input ulang kalau nominalnya salah.'
    : null;
}
