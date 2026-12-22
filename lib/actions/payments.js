'use server';

// Participant payment milestones — CRUD + group template management
// + auto-sync ke accounting saat toggle ON/OFF

import { revalidatePath } from 'next/cache';
import { assertStaff } from '@/lib/auth/require-staff';
import { createClient } from '@/lib/supabase/server';
import { autoCreateCashInFromPayment, autoDeleteCashInFromPayment } from '@/lib/actions/accounting';
import { mainExpectedPerPassenger, isPokokMilestone, visaPriceTpl } from '@/lib/utils/price-breakdown';
import { STD_PAYMENT_TYPES, guessIsAddon } from '@/lib/utils/payment-types';
import { resolvePaymentDate } from '@/lib/utils/payment-date';

const STANDARD_TYPES = ['DP', 'P1', 'P2', 'P3', 'Pelunasan', 'Visa', 'Asuransi'];

export async function addPayment(passengerId, tripId, formData) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const type = formData.get('type');
  const label = (formData.get('label') || '').trim() || null;
  const amount = parseInt(formData.get('amount')) || 0;
  const paid_at = formData.get('paid_at') || null;
  const due_at = formData.get('due_at') || null;
  const notes = (formData.get('notes') || '').trim() || null;
  // Tipe bebas: CS memilih apakah ini biaya tambahan (menambah tagihan) atau cicilan (mengurangi).
  const _kind = String(formData.get('addon_kind') || '').trim();
  const is_addon = STD_PAYMENT_TYPES.includes(type) ? null
    : (_kind === 'addon' ? true : _kind === 'cicilan' ? false : guessIsAddon(type));

  if (!type) return { error: 'Type payment wajib dipilih' };

  const created_by = user.user_metadata?.full_name || user.email || 'unknown';

  const { data: inserted, error } = await supabase.from('participant_payments').insert({
    passenger_id: passengerId, type, label, amount, paid_at, due_at, notes, created_by, is_addon,
  }).select().maybeSingle();

  if (error) return { error: error.message };

  // Kalau punya paid_at (= sudah lunas), auto-create cash_in
  if (inserted && paid_at && amount > 0) {
    await autoCreateCashInFromPayment({
      paymentId: inserted.id,
      tripId,
      passengerId,
      type,
      amount,
      date: paid_at,
    });
  }

  revalidatePath(`/finance/payments/${tripId}`);
  revalidatePath('/finance/payments');
  revalidatePath('/accounting');
  return { ok: true };
}

export async function deletePayment(paymentId, tripId) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  // Hapus accounting_entry yang linked dulu (kalau ada)
  await autoDeleteCashInFromPayment(paymentId);

  const { error } = await supabase.from('participant_payments').delete().eq('id', paymentId);
  if (error) return { error: error.message };

  revalidatePath(`/finance/payments/${tripId}`);
  revalidatePath('/accounting');
  return { ok: true };
}

// Catat 1 transfer (1 baris) + cash in ter-link, di tanggal uang masuk.
async function insertTransfer(supabase, { passengerId, tripId, type, amount, date, created_by }) {
  const { data: row, error } = await supabase.from('participant_payments')
    .insert({ passenger_id: passengerId, type, amount, paid_at: date, created_by }).select().maybeSingle();
  if (error) return { error: error.message };
  if (row?.id && amount > 0) {
    try { await autoCreateCashInFromPayment({ paymentId: row.id, tripId, passengerId, type, amount, date }); } catch {}
  }
  return { ok: true };
}

// Catat transfer dari Payment Checklist. Satu milestone boleh berisi beberapa transfer, masing-masing
// dengan tanggalnya. additional: false = finance mengira milestone ini masih kosong.
export async function addTransfer(passengerId, tripId, type, amount, paymentDate, { additional = false } = {}) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const amt = parseInt(amount) || 0;
  if (!passengerId || !type) return { error: 'Peserta & milestone wajib' };
  if (amt <= 0) return { error: 'Nominal harus lebih dari 0.' };
  const _d = resolvePaymentDate(paymentDate);
  if (_d.error) return { error: _d.error };

  if (!additional) {
    const { data: rows, error } = await supabase.from('participant_payments').select('id')
      .eq('passenger_id', passengerId).eq('type', type).limit(1);
    if (error) return { error: error.message };
    if (rows?.length) return { error: `${type} peserta ini baru saja terisi. Kalau ini transfer tambahan, pakai "+ transfer" di bawah centangnya.` };
  }

  const created_by = user.user_metadata?.full_name || user.email || 'unknown';
  const r = await insertTransfer(supabase, { passengerId, tripId, type, amount: amt, date: _d.date, created_by });
  if (r.error) return r;

  revalidatePath(`/finance/payments/${tripId}`);
  revalidatePath('/finance/payments');
  revalidatePath('/accounting');
  return { ok: true };
}

// Toggle a milestone for a passenger — if already exists, delete it; else insert with template amount
// + auto-sync ke accounting_entries
// paymentDate = tanggal uang masuk yang diisi finance (kosong -> hari ini WIB). Hanya dipakai saat ON.
export async function toggleMilestone(passengerId, tripId, type, templateAmount, paymentDate) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  // Check if a payment of this type already exists for this passenger
  const { data: rows, error: exErr } = await supabase
    .from('participant_payments')
    .select('id, amount')
    .eq('passenger_id', passengerId)
    .eq('type', type);
  if (exErr) return { error: exErr.message };
  if (rows.length > 1) {
    return { error: `${type} berisi ${rows.length} transfer. Buka detail peserta (klik namanya), lalu hapus transfer yang salah satu per satu.` };
  }
  const existing = rows[0];

  if (existing) {
    // Toggle OFF — hapus accounting_entry dulu, lalu hapus payment
    await autoDeleteCashInFromPayment(existing.id);
    const { error } = await supabase.from('participant_payments').delete().eq('id', existing.id);
    if (error) return { error: error.message };
  } else {
    // Toggle ON — insert with template amount + auto-create cash_in
    const created_by = user.user_metadata?.full_name || user.email || 'unknown';
    const _d = resolvePaymentDate(paymentDate);
    if (_d.error) return { error: _d.error };
    const amount = parseInt(templateAmount) || 0;

    const r = await insertTransfer(supabase, { passengerId, tripId, type, amount, date: _d.date, created_by });
    if (r.error) return r;
  }

  revalidatePath(`/finance/payments/${tripId}`);
  revalidatePath('/finance/payments');
  revalidatePath('/accounting');
  return { ok: true };
}

// Update the group payment template — accepts any key prefixed with tpl_
export async function updatePaymentTemplate(tripId, formData) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const template = {};
  const dues = {};
  // Iterate over ALL form entries: tpl_* = nominal, due_* = tanggal deadline
  for (const [name, value] of formData.entries()) {
    if (name.startsWith('tpl_')) {
      const key = name.slice(4);
      const v = parseInt(value);
      if (Number.isFinite(v) && v >= 0 && key) template[key] = v;
    } else if (name.startsWith('due_')) {
      const k = name.slice(4);
      const d = String(value || '').trim();
      if (k && d) dues[k] = d;
    }
  }

  // Sinkron ke jadwal web (web_payment_schedule) + DP — agar tampil & konsisten di web.
  const ORDER = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'Pelunasan'];
  const webSched = [];
  for (const k of ORDER) {
    const amt = Number(template[k]) || 0;
    const due = dues[k] || '';
    if (k === 'Pelunasan') { if (amt > 0 || due) webSched.push({ type: 'Pelunasan', amount: 0, due }); }
    else if (amt > 0 || due) webSched.push({ type: k, amount: amt, due });
  }

  const upd = { payment_template: template, web_payment_schedule: webSched };
  if (Object.prototype.hasOwnProperty.call(template, 'DP')) upd.dp_amount = Number(template.DP) || 0;

  // .select() supaya UPDATE yang ditolak RLS (0 baris, tanpa error) tidak terlihat sukses.
  const { data: updated, error } = await supabase.from('trips').update(upd).eq('id', tripId).select('id');
  if (error) return { error: error.message };
  if (!updated || updated.length === 0) {
    return { error: 'Template tidak tersimpan — kamu tidak punya izin mengubah trip ini (PIC hanya bisa mengubah trip miliknya sendiri).' };
  }

  revalidatePath(`/finance/payments/${tripId}`);
  return { ok: true };
}

// Update payment notes for a participant payment
export async function updatePaymentNotes(paymentId, tripId, notes) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const { error } = await supabase
    .from('participant_payments')
    .update({ notes: notes || null })
    .eq('id', paymentId);

  if (error) return { error: error.message };

  revalidatePath(`/finance/payments/${tripId}`);
  return { ok: true };
}

// Update amount of a specific payment row (override template for this peserta)
// Juga update amount di accounting_entry yang linked (kalau ada)
export async function updatePaymentAmount(paymentId, tripId, newAmount) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const amt = parseInt(newAmount) || 0;

  const { error } = await supabase
    .from('participant_payments')
    .update({ amount: amt })
    .eq('id', paymentId);

  if (error) return { error: error.message };

  // Sync amount ke accounting_entry yang linked
  await supabase
    .from('accounting_entries')
    .update({ amount: amt })
    .eq('linked_payment_id', paymentId);

  revalidatePath(`/finance/payments/${tripId}`);
  revalidatePath('/accounting');
  return { ok: true };
}


// Pelunasan ALL: lunasi sisa pokok + Visa + Asuransi (yang di-include & belum dibayar) sekaligus.
export async function settlePelunasanAll(passengerId, tripId, opts = {}) {
  const skipAsuransi = opts && opts.skipAsuransi === true;
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }
  const created_by = user.user_metadata?.full_name || user.email || 'unknown';
  const _d = resolvePaymentDate(opts?.paymentDate);
  if (_d.error) return { error: _d.error };
  const paidDate = _d.date;

  const { data: theP } = await supabase.from('trip_passengers').select('id, family_group_id, is_family_head').eq('id', passengerId).maybeSingle();
  if (!theP) return { error: 'Peserta tidak ditemukan' };

  // Family-aware: bila peserta bagian keluarga, lunasi SEMUA anggota keluarga sekaligus.
  let ids = [passengerId];
  if (theP.family_group_id) {
    const { data: fam } = await supabase.from('trip_passengers').select('id, is_family_head').eq('trip_id', tripId).eq('family_group_id', theP.family_group_id);
    if (fam && fam.length) ids = fam.map((x) => x.id);
  }

  const { data: trip } = await supabase.from('trips').select('price_breakdown, payment_template').eq('id', tripId).maybeSingle();
  const bd = trip?.price_breakdown || {};
  const tpl = (trip?.payment_template && typeof trip.payment_template === 'object') ? trip.payment_template : {};
  const vPrice = Number(tpl.Visa ?? tpl.visa) || Number(bd.visa) || 0;
  const aPrice = Number(tpl.Asuransi ?? tpl.asuransi) || Number(bd.asuransi) || 0;

  let grandPokok = 0, grandVisa = 0, grandAsr = 0;
  const plan = []; // dihitung & dicek dulu semuanya, baru ditulis
  for (const pid of ids) {
    const { data: pax } = await supabase.from('trip_passengers').select('id, room_type, age_type, price_paid, discount_amount, include_visa, include_asuransi, visa_ready, visa_type').eq('id', pid).maybeSingle();
    if (!pax) continue;
    const { data: pays } = await supabase.from('participant_payments').select('type, amount').eq('passenger_id', pid);
    const pokokExp = Math.max(mainExpectedPerPassenger(pax, bd) - (Number(pax.discount_amount) || 0), 0);
    const pokokPaid = (pays || []).filter((x) => isPokokMilestone(x.type)).reduce((a, x) => a + (Number(x.amount) || 0), 0);
    const pokok = Math.max(pokokExp - pokokPaid, 0);
    const hasVisa = (pays || []).some((x) => String(x.type).toLowerCase() === 'visa');
    const hasAsr = (pays || []).some((x) => String(x.type).toLowerCase() === 'asuransi');
    const visa = (pax.include_visa && !pax.visa_ready && !hasVisa) ? visaPriceTpl(tpl, bd, pax.visa_type) : 0;
    const asuransi = (!skipAsuransi && pax.include_asuransi && !hasAsr) ? aPrice : 0;
    for (const [type, amount] of [['Pelunasan', pokok], ['Visa', visa], ['Asuransi', asuransi]]) {
      if (amount > 0) plan.push({ passenger_id: pid, type, amount });
    }
    grandPokok += pokok; grandVisa += visa; grandAsr += asuransi;
  }

  if (grandPokok <= 0 && grandVisa <= 0 && grandAsr <= 0) return { error: 'Tidak ada sisa untuk dilunasi.' };

  // Sisa dihitung SETELAH payment yang sudah ada, jadi ini selalu transfer baru (baris sendiri).
  for (const { passenger_id, type, amount } of plan) {
    const r = await insertTransfer(supabase, { passengerId: passenger_id, tripId, type, amount, date: paidDate, created_by });
    if (r.error) return r;
  }

  // WA tanda terima lengkap ke kepala family (atau peserta).
  // PIC dgn WA manual -> sendPaymentReceivedWA balikan template (tidak dikirim).
  let _wa = null;
  try {
    const headPid = theP.is_family_head ? passengerId : (ids[0] || passengerId);
    const { sendPaymentReceivedWA } = await import('@/lib/actions/wa-payment-notif');
    _wa = await sendPaymentReceivedWA(headPid);
  } catch {}

  revalidatePath(`/finance/payments/${tripId}`);
  revalidatePath('/finance/payments');
  revalidatePath('/accounting');
  return {
    ok: true, settled: { pokok: grandPokok, visa: grandVisa, asuransi: grandAsr }, members: ids.length,
    ...(_wa && _wa.wa_manual ? { wa_manual: true, wa_message: _wa.wa_message, wa_phone: _wa.wa_phone, customer_name: _wa.customer_name } : {}),
  };
}
