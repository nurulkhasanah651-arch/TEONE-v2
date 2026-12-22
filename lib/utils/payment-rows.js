// Baca/tulis tanggal di participant_payments tanpa menggeser catatan yang sudah direkap.
import { isRecapLocked, sameAmount } from '@/lib/utils/payment-date';

const fmtRp = (n) => 'Rp ' + (Number(n) || 0).toLocaleString('id-ID');

// Sistem menyimpan SATU baris per peserta per milestone. Kalau baris lama sudah direkap
// lalu ada payment lain di milestone yang sama, menimpanya akan mengubah rekap lama.
// targets: [{ passenger_id, type, amount }]. Balikan pesan error, atau null kalau aman.
// always: true = pemanggil sudah tahu ini PASTI payment lain (bukan input ulang), jadi baris yang
// sudah ada tidak pernah ditimpa, termasuk yang belum direkap.
// anyEra: true = nominal beda ditolak juga utk baris yang belum direkap.
export async function recapConflict(supabase, targets, { always = false, anyEra = false } = {}) {
  for (const t of targets || []) {
    if (!t?.passenger_id || !t.type || !(Number(t.amount) > 0)) continue;
    const { data: ex, error } = await supabase
      .from('participant_payments').select('id, amount, paid_at, created_at')
      .eq('passenger_id', t.passenger_id).eq('type', t.type).maybeSingle();
    if (error) return `Gagal cek payment ${t.type} yang sudah ada: ${error.message}`;
    if (!ex) continue;
    if (!always && ((!anyEra && !isRecapLocked(ex)) || sameAmount(ex.amount, t.amount))) continue;
    let name = `peserta #${t.passenger_id}`;
    try {
      const { data: px } = await supabase.from('trip_passengers').select('customers(name)').eq('id', t.passenger_id).maybeSingle();
      if (px?.customers?.name) name = px.customers.name;
    } catch {}
    return `${t.type} ${name} sudah tercatat ${fmtRp(ex.amount)} tanggal ${ex.paid_at || '-'}${isRecapLocked(ex) ? ' dan sudah direkap' : ''}, jadi tidak ditimpa. `
      + 'Kalau ini payment tambahan, buat invoice dengan milestone lain (mis. P berikutnya atau Custom). '
      + 'Kalau ini koreksi nominal, ubah nominalnya di Payment Checklist.';
  }
  return null;
}

// Invoice ini sudah punya pembayaran lain yang diterima? ('approved' = panel /invoices,
// 'verified' = /invoices/[id] & Mark LUNAS.)
export async function hasAcceptedPayment(supabase, invoiceId, exceptPaymentId = 0) {
  const { count } = await supabase.from('invoice_payments')
    .select('id', { count: 'exact', head: true })
    .eq('invoice_id', invoiceId).in('status', ['approved', 'verified']).neq('id', exceptPaymentId);
  return (count || 0) > 0;
}

// Rincian invoice All-in (hasil invoiceAllInOutstanding) -> targets utk recapConflict.
export function allInTargets(out) {
  return (out?.members || []).flatMap((m) => [
    { passenger_id: m.pid, type: 'Pelunasan', amount: m.pokok },
    { passenger_id: m.pid, type: 'Visa', amount: m.visa },
    { passenger_id: m.pid, type: 'Asuransi', amount: m.asuransi },
  ]).filter((t) => Number(t.amount) > 0);
}

// Cash in manual yang ter-link harus setanggal dengan payment-nya. Kalau beda, tab Accounting
// menampilkannya sebagai baris terpisah di hari lain (dobel).
export async function syncLinkedEntryDate(supabase, paymentId, date) {
  if (!paymentId || !date) return;
  try {
    await supabase.from('accounting_entries').update({ date }).eq('linked_payment_id', paymentId);
  } catch {}
}
