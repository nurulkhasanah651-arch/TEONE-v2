// Status bayar per peserta — aturan SAMA dengan Payment Checklist (/finance/payments):
// - peserta aktif = bukan transferred, bukan refunded / partial_refund
// - payment yang dihitung = participant_payments dengan is_transferred !== true
// - EXPECTED = price_paid ("Harga Bayar") kalau diisi, kalau 0 fallback proyeksi harga kamar
// - LUNAS = expected > 0 && paid >= expected
// Dipakai Master Mitra supaya ceklis lunas/belum lunas selalu sinkron dengan Payment Checklist.
import { expectedPerPassenger } from '@/lib/utils/price-breakdown';

export function isActivePassenger(p) {
  if (!p) return false;
  if (p.transfer_status === 'transferred') return false;
  if (p.refund_status === 'refunded' || p.refund_status === 'partial_refund') return false;
  return true;
}

export function passengerPaymentStatus(passenger, breakdown = {}, payments = [], brand = '') {
  const pays = (Array.isArray(payments) ? payments : []).filter((x) => x && x.is_transferred !== true);
  const fixed = Number(passenger?.price_paid) || 0;
  const expected = fixed > 0 ? fixed : expectedPerPassenger(passenger, breakdown || {}, pays, brand);
  const paid = pays.reduce((s, x) => s + (Number(x.amount) || 0), 0);
  return { expected, paid, remaining: Math.max(expected - paid, 0), lunas: expected > 0 && paid >= expected };
}
