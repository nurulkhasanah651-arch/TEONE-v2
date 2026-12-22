// Pindah trip diperlakukan seperti REFUND di trip asal (khusus dashboard Accounting).
//   - Dana masuk     = semua payment peserta lama (termasuk yg is_transferred) → tetap Cash In trip asal
//   - Dana dialihkan = payment yg muncul di peserta baru (trip tujuan) hasil transfer → Cash Out "Refund Peserta"
//   - Dana hangus    = dana masuk − dana dialihkan (admin fee / denda, sama seperti rumus refund)
// Pure function — tidak mengubah data apa pun.

export function isTransferCopyFor(payment, oldPaxId) {
  if (!payment) return false;
  if (payment.type === 'Dana Pindahan') return true;
  return String(payment.notes || '').includes(`[Transferred from pax ${oldPaxId}]`);
}

/**
 * @param {Array} transferredPax  trip_passengers berstatus 'transferred' (punya id, transferred_to_passenger_id, transferred_to_trip_id)
 * @param {Array} payments        participant_payments (passenger_id, amount, type, notes, is_transferred) — utk pax lama & pax baru
 * @param {Object} partialByPax  oldPaxId → total refund sebagian yang sudah keluar sebelum pindah (bukan dana hangus)
 * @returns {Object} map oldPaxId → { masuk, dialihkan, hangus, toTripId, toPaxId }
 */
export function computeTransferRefunds(transferredPax = [], payments = [], partialByPax = {}) {
  const byPax = {};
  for (const p of payments) {
    const k = String(p.passenger_id);
    (byPax[k] = byPax[k] || []).push(p);
  }
  const out = {};
  for (const pax of transferredPax) {
    if (pax?.transfer_status !== 'transferred') continue;
    const own = byPax[String(pax.id)] || [];
    const masuk = own.reduce((s, x) => s + (Number(x.amount) || 0), 0);
    const newPays = pax.transferred_to_passenger_id ? (byPax[String(pax.transferred_to_passenger_id)] || []) : [];
    const copies = newPays.filter((x) => isTransferCopyFor(x, pax.id));
    let dialihkan = copies.length
      ? copies.reduce((s, x) => s + (Number(x.amount) || 0), 0)
      // fallback: payment lama yg ditandai sudah dipindah
      : own.filter((x) => x.is_transferred === true).reduce((s, x) => s + (Number(x.amount) || 0), 0);
    const sudahRefund = Math.min(Number(partialByPax[String(pax.id)]) || 0, masuk);
    dialihkan = Math.max(0, Math.min(dialihkan, masuk - sudahRefund));
    out[pax.id] = {
      masuk,
      dialihkan,
      hangus: Math.max(0, masuk - sudahRefund - dialihkan),
      toTripId: pax.transferred_to_trip_id || null,
      toPaxId: pax.transferred_to_passenger_id || null,
    };
  }
  return out;
}
