'use server';

// Round 125: Refund actions + auto-recalculate trip.sold setelah approve/undo
// File: lib/actions/refunds.js

import { createClient as createServiceClient } from '@supabase/supabase-js';
import { brandServiceRoleKey, brandSupabaseUrl } from '@/lib/supabase/service-env';
import { revalidatePath } from 'next/cache';
import { createClient as createAuthClient } from '@/lib/supabase/server';
import { assertStaff } from '@/lib/auth/require-staff';
import { getExpectedAndPaidForPassenger } from '@/lib/actions/invoices';
import { resolvePaymentDate } from '@/lib/utils/payment-date';
import { isAddonPayment } from '@/lib/utils/payment-types';
import { getAddonExpectedPrice } from '@/lib/utils/price-breakdown';
import {
  PARTIAL_HPP_SOURCE, PARTIAL_KINDS, buildPartialReason, fetchPartialRefunds,
  isPartialRefund, parsePartialReason, partialReasonLabel, refundedTotal,
} from '@/lib/utils/partial-refund';

function getServiceClient() {
  const url = brandSupabaseUrl();
  const key = brandServiceRoleKey();
  if (!url || !key) return null;
  return createServiceClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

// Helper: recalculate trip.sold (exclude transferred + refunded)
async function recalculateTripStats(supabase, tripId) {
  if (!tripId) return;
  try {
    const { data: paxList } = await supabase
      .from('trip_passengers')
      .select('id, transfer_status, refund_status')
      .eq('trip_id', tripId);

    const activeCount = (paxList || []).filter((p) => {
      const isTransferred = p.transfer_status === 'transferred';
      const isRefunded = p.refund_status === 'refunded' || p.refund_status === 'partial_refund';
      return !isTransferred && !isRefunded;
    }).length;

    const { data: trip } = await supabase
      .from('trips').select('quota').eq('id', tripId).maybeSingle();
    const quota = trip?.quota || 0;
    const seatLeft = Math.max(quota - activeCount, 0);

    await supabase.from('trips').update({
      sold: activeCount,
      seat_left: seatLeft,
    }).eq('id', tripId);
  } catch (e) {
    // Defensive
  }
}

export async function getPassengerTotalPaid(passengerId) {
  const supabase = getServiceClient();
  if (!supabase) return { error: 'Service role belum di-set', total: 0 };
  try {
    let query = supabase.from('participant_payments').select('amount').eq('passenger_id', passengerId);
    let data = null;
    try {
      const r = await query.eq('is_transferred', false);
      data = r.data;
    } catch {
      const r = await query;
      data = r.data;
    }
    // Uang yang sudah dikembalikan lewat refund sebagian tidak bisa direfund dua kali.
    const already = refundedTotal(await fetchPartialRefunds(supabase, { passengerIds: [passengerId] }));
    const total = (data || []).reduce((s, p) => s + Number(p.amount || 0), 0) - already;
    return { ok: true, total };
  } catch (e) {
    return { error: e?.message, total: 0 };
  }
}

export async function createRefund({
  passengerId, reason, reasonDetail = '', refundAmount, totalPaid,
  refundMethod = 'transfer', bankName = '', accountNo = '', accountName = '', notes = '',
}) {
  if (!passengerId) return { error: 'passengerId wajib' };
  if (!reason) return { error: 'reason wajib' };
  if (refundAmount == null || Number(refundAmount) < 0) return { error: 'refundAmount wajib' };

  const supabase = getServiceClient();
  if (!supabase) return { error: 'Service role belum di-set' };
  const _auth = createAuthClient();
  const { data: { user: _staff } } = await _auth.auth.getUser();
  const _guard = await assertStaff(_staff, '/invoices');
  if (_guard.error) return { error: _guard.error };

  try {
    const { data: pax, error: paxErr } = await supabase
      .from('trip_passengers').select('*').eq('id', passengerId).maybeSingle();
    if (paxErr || !pax) return { error: 'Peserta tidak ditemukan' };
    if (pax.refund_status === 'refunded') return { error: 'Peserta sudah di-refund sebelumnya' };

    const { data: trip } = await supabase
      .from('trips').select('id, name, kode_trip').eq('id', pax.trip_id).maybeSingle();

    let paxName = null;
    let paxPhone = null;
    if (pax.customer_id) {
      const { data: customer } = await supabase
        .from('customers').select('name, phone').eq('id', pax.customer_id).maybeSingle();
      paxName = customer?.name;
      paxPhone = customer?.phone;
    }

    let actualTotalPaid = Number(totalPaid || 0);
    if (!totalPaid) {
      const r = await getPassengerTotalPaid(passengerId);
      actualTotalPaid = r?.total || 0;
    }

    const refundAmt = Number(refundAmount);
    const adminFee = Math.max(actualTotalPaid - refundAmt, 0);

    const refundData = {
      passenger_id: passengerId,
      trip_id: pax.trip_id,
      passenger_name: paxName,
      passenger_phone: paxPhone,
      trip_name: trip?.name,
      trip_kode: trip?.kode_trip,
      reason, reason_detail: reasonDetail,
      total_paid: actualTotalPaid,
      refund_amount: refundAmt,
      admin_fee: adminFee,
      refund_method: refundMethod,
      refund_bank_name: bankName,
      refund_account_no: accountNo,
      refund_account_name: accountName,
      status: 'pending_approval',
      notes,
    };

    const { data: refund, error: insertErr } = await supabase
      .from('refunds').insert(refundData).select().single();
    if (insertErr) return { error: 'Insert refund gagal: ' + insertErr.message };

    revalidatePath('/refunds');
    revalidatePath('/invoices');
    revalidatePath(`/trips/${pax.trip_id}`);

    return {
      ok: true, refund,
      summary: { passenger: paxName || '—', totalPaid: actualTotalPaid, refundAmount: refundAmt, adminFee, status: 'pending_approval' },
    };
  } catch (e) {
    return { error: 'Create refund gagal: ' + (e?.message || 'unknown') };
  }
}

export async function approveRefund(refundId, userEmail = '', opts = {}) {
  if (!refundId) return { error: 'refundId wajib' };
  const supabase = getServiceClient();
  if (!supabase) return { error: 'Service role belum di-set' };
  const _auth = createAuthClient();
  const { data: { user: _staff } } = await _auth.auth.getUser();
  const _guard = await assertStaff(_staff, '/invoices');
  if (_guard.error) return { error: _guard.error };

  try {
    const { data: refund, error: fetchErr } = await supabase
      .from('refunds').select('*').eq('id', refundId).maybeSingle();
    if (fetchErr) return { error: 'Fetch refund gagal: ' + fetchErr.message };
    if (!refund) return { error: 'Refund tidak ditemukan' };
    if (refund.status !== 'pending_approval') {
      return { error: `Refund sudah di-${refund.status}` };
    }
    if (isPartialRefund(refund)) return await approvePartial(supabase, refund, _staff?.email || userEmail || 'system', opts?.refundDate);

    const approvedAt = new Date().toISOString();
    const errors = [];

    // 1. Create HPP item
    let hppItemId = null;
    try {
      const hppPayload = {
        trip_id: refund.trip_id,
        item_type: 'hpp',
        category: 'Refund',
        component: `Refund: ${refund.passenger_name || 'Peserta'} · ${refund.reason || ''}`,
        vendor_name: refund.passenger_name || '',
        basic_fare: refund.refund_amount,
        qty: 1,
        total_amount: refund.refund_amount,
        payment_status: 'lunas',
      };
      const { data: hppItem, error: hppErr } = await supabase
        .from('trip_finance_items').insert(hppPayload).select().single();
      if (hppErr) {
        errors.push(`HPP: ${hppErr.message}`);
      } else if (hppItem?.id != null) {
        hppItemId = String(hppItem.id);
      }
    } catch (e) {
      errors.push(`HPP exception: ${e?.message}`);
    }

    // 2. Update refund
    const refundUpdate = {
      status: 'approved',
      approved_at: approvedAt,
      approved_by: _staff?.email || userEmail || 'system',
      processed_at: approvedAt,
      processed_by: _staff?.email || userEmail || 'system',
    };
    if (hppItemId) refundUpdate.hpp_item_id = hppItemId;

    const { error: updErr } = await supabase
      .from('refunds').update(refundUpdate).eq('id', refundId);

    if (updErr) {
      delete refundUpdate.hpp_item_id;
      const retry = await supabase.from('refunds').update(refundUpdate).eq('id', refundId);
      if (retry.error) {
        return { error: 'Update refund: ' + updErr.message + ' / retry: ' + retry.error.message };
      }
      errors.push(`hpp_item_id skipped`);
    }

    // 3. Update passenger
    if (refund.passenger_id) {
      const isPartial = Number(refund.refund_amount) > 0 && Number(refund.refund_amount) < Number(refund.total_paid);
      try {
        await supabase.from('trip_passengers').update({
          refund_status: isPartial ? 'partial_refund' : 'refunded',
          refunded_at: approvedAt,
          refund_amount: refund.refund_amount,
          refund_reason: refund.reason,
          refund_reason_detail: refund.reason_detail,
        }).eq('id', refund.passenger_id);
      } catch (e) {
        errors.push(`pax update: ${e?.message}`);
      }
    }

    // 4. Cancel unpaid invoices
    if (refund.passenger_id) {
      try {
        const { data: invoices } = await supabase
          .from('invoices').select('*').eq('passenger_id', refund.passenger_id);
        for (const inv of (invoices || [])) {
          if (['sent', 'draft', 'overdue'].includes(inv.status)) {
            await supabase.from('invoices').update({
              status: 'cancelled',
              notes: (inv.notes || '') + `\n[Cancelled karena refund: ${refund.reason}]`,
            }).eq('id', inv.id);
          }
        }
      } catch {}
    }

    // ROUND 125: Recalculate trip.sold setelah refund approved
    if (refund.trip_id) {
      await recalculateTripStats(supabase, refund.trip_id);
    }

    revalidatePath('/refunds');
    revalidatePath('/invoices');
    revalidatePath('/trips');
    if (refund.trip_id) {
      revalidatePath(`/trips/${refund.trip_id}`);
      revalidatePath(`/finance/cashflow/${refund.trip_id}`);
      revalidatePath(`/finance/payments/${refund.trip_id}`);
      revalidatePath(`/accounting/groups/${refund.trip_id}`);
    }
    revalidatePath('/accounting');
    revalidatePath('/accounting/groups');

    return { ok: true, hppItemId, warnings: errors.length > 0 ? errors : null };
  } catch (e) {
    return { error: 'Approve gagal: ' + (e?.message || 'unknown') };
  }
}

export async function rejectRefund(refundId, rejectReason = '', userEmail = '') {
  if (!refundId) return { error: 'refundId wajib' };
  const supabase = getServiceClient();
  if (!supabase) return { error: 'Service role belum di-set' };
  const _auth = createAuthClient();
  const { data: { user: _staff } } = await _auth.auth.getUser();
  const _guard = await assertStaff(_staff, '/invoices');
  if (_guard.error) return { error: _guard.error };

  try {
    const { data: refund } = await supabase
      .from('refunds').select('*').eq('id', refundId).maybeSingle();
    if (!refund) return { error: 'Refund tidak ditemukan' };
    if (refund.status !== 'pending_approval') {
      return { error: `Refund sudah di-${refund.status}` };
    }

    const { error: updErr } = await supabase.from('refunds').update({
      status: 'rejected',
      rejected_at: new Date().toISOString(),
      rejected_by: _staff?.email || userEmail || 'system',
      reject_reason: rejectReason,
    }).eq('id', refundId);
    if (updErr) return { error: 'Reject gagal: ' + updErr.message };

    revalidatePath('/refunds');
    revalidatePath('/invoices');
    if (refund.trip_id) revalidatePath(`/trips/${refund.trip_id}`);
    return { ok: true };
  } catch (e) {
    return { error: 'Reject gagal: ' + (e?.message || 'unknown') };
  }
}

export async function undoRefund(refundId) {
  if (!refundId) return { error: 'refundId wajib' };
  const supabase = getServiceClient();
  if (!supabase) return { error: 'Service role belum di-set' };
  const _auth = createAuthClient();
  const { data: { user: _staff } } = await _auth.auth.getUser();
  const _guard = await assertStaff(_staff, '/invoices');
  if (_guard.error) return { error: _guard.error };

  try {
    const { data: refund } = await supabase
      .from('refunds').select('*').eq('id', refundId).maybeSingle();
    if (!refund) return { error: 'Refund tidak ditemukan' };
    if (isPartialRefund(refund)) return await undoPartial(supabase, refund);

    if (refund.hpp_item_id) {
      try {
        await supabase.from('trip_finance_items').delete().eq('id', refund.hpp_item_id);
      } catch {}
    }

    if (refund.passenger_id) {
      try {
        await supabase.from('trip_passengers').update({
          refund_status: 'active',
          refunded_at: null,
          refund_amount: null,
          refund_reason: null,
          refund_reason_detail: null,
        }).eq('id', refund.passenger_id);
      } catch {}
    }

    await supabase.from('refunds').delete().eq('id', refundId);

    // ROUND 125: Recalc stats
    if (refund.trip_id) {
      await recalculateTripStats(supabase, refund.trip_id);
    }

    revalidatePath('/refunds');
    revalidatePath('/invoices');
    if (refund.trip_id) {
      revalidatePath(`/trips/${refund.trip_id}`);
      revalidatePath(`/finance/cashflow/${refund.trip_id}`);
      revalidatePath(`/accounting/groups/${refund.trip_id}`);
    }
    revalidatePath('/accounting');
    return { ok: true };
  } catch (e) {
    return { error: e?.message };
  }
}

export async function getRefunds({ tripId = null, status = null, limit = 200 } = {}) {
  const supabase = getServiceClient();
  if (!supabase) return { error: 'Service role belum di-set', data: [] };

  try {
    let query = supabase.from('refunds').select('*');
    if (tripId) query = query.eq('trip_id', tripId);
    if (status) query = query.eq('status', status);
    query = query.order('created_at', { ascending: false }).limit(limit);

    const { data, error } = await query;
    if (error) return { error: error.message, data: [] };
    return { ok: true, data: data || [] };
  } catch (e) {
    return { error: e?.message, data: [] };
  }
}

// ============ REFUND SEBAGIAN (peserta TETAP ikut trip) ============
// Kelebihan transfer / optional yang batal. Beda dengan refund peserta batal di atas: status peserta,
// seat, dan invoice-nya TIDAK disentuh, dan participant_payments tidak pernah diubah (cash in tetap).
// Lihat lib/utils/partial-refund.js untuk aturan hitungannya.

function revalidatePartial(tripId) {
  for (const p of ['/refunds', '/invoices', '/accounting', '/accounting/groups', '/finance', '/finance/payments', '/finance/cashflow', '/operasional/profit-estimate']) revalidatePath(p);
  if (tripId) for (const p of ['/trips/', '/finance/cashflow/', '/finance/payments/', '/accounting/groups/']) revalidatePath(p + tripId);
}

// Kondisi pembayaran peserta untuk refund sebagian. Refund yang masih menunggu approval ikut
// mengurangi yang tersedia, supaya uang yang sama tidak diajukan dua kali.
async function partialState(supabase, passengerId) {
  const { data: pax } = await supabase.from('trip_passengers')
    .select('id, trip_id, customer_id, transfer_status, refund_status')
    .eq('id', passengerId).maybeSingle();
  if (!pax) return { error: 'Peserta tidak ditemukan' };
  if (pax.transfer_status === 'transferred') return { error: 'Peserta sudah pindah trip. Buka peserta ini di trip barunya.' };
  if (pax.refund_status === 'refunded' || pax.refund_status === 'partial_refund') return { error: 'Peserta sudah batal/refund.' };

  const [payRes, refRes, tripRes] = await Promise.all([
    supabase.from('participant_payments').select('type, amount, paid_at, is_addon').eq('passenger_id', passengerId),
    supabase.from('refunds').select('id, reason, reason_detail, refund_amount, status, created_at, processed_at')
      .eq('passenger_id', String(passengerId)).in('status', ['pending_approval', 'approved']).order('created_at', { ascending: true }),
    supabase.from('trips').select('id, name, kode_trip, price_breakdown').eq('id', pax.trip_id).maybeSingle(),
  ]);
  if (payRes.error || refRes.error) return { error: 'Gagal membaca pembayaran: ' + (payRes.error || refRes.error).message };
  const payments = payRes.data || [];
  const history = (refRes.data || []).filter(isPartialRefund);
  if ((refRes.data || []).some((r) => r.status === 'pending_approval' && !isPartialRefund(r))) {
    return { error: 'Peserta ini punya refund BATAL yang masih menunggu approval di menu Refunds. Selesaikan itu dulu.' };
  }

  const breakdown = (tripRes.data?.price_breakdown && typeof tripRes.data.price_breakdown === 'object') ? tripRes.data.price_breakdown : {};
  const byType = {};
  for (const p of payments) {
    const t = byType[p.type] = byType[p.type] || { type: p.type, paid: 0, refunded: 0, addon: isAddonPayment(p) };
    t.paid += Number(p.amount) || 0;
  }
  for (const r of history) {
    const t = byType[parsePartialReason(r.reason).type];
    if (t) t.refunded += Number(r.refund_amount) || 0;
  }
  const types = Object.values(byType).map((t) => ({
    ...t,
    available: Math.max(t.paid - t.refunded, 0),
    // Biaya tambahan tanpa harga di master trip ditagih sebesar yang dibayar, jadi tidak pernah
    // "kelebihan": uang yang balik selalu ikut menurunkan tagihannya.
    // Trip `_harga_final`: semuanya sudah di harga paket, jadi bisa kelebihan.
    optionalOnly: t.addon && breakdown._harga_final !== true && !(getAddonExpectedPrice(t.type, breakdown, []) > 0),
  })).filter((t) => t.available > 0);

  // Tagihan & dibayar memakai rumus invoice (sudah bersih dari refund yang di-approve).
  const s = await getExpectedAndPaidForPassenger(supabase, pax.trip_id, pax.id);
  const pendingRows = history.filter((r) => r.status === 'pending_approval');
  const bill = (Number(s.expectedTotal) || 0) + (Number(s.optExpected) || 0)
    + (s.addonItems || []).reduce((a, x) => a + (Number(x.amount) || 0), 0)
    - pendingRows.filter((r) => parsePartialReason(r.reason).kind === 'optional').reduce((a, r) => a + (Number(r.refund_amount) || 0), 0);
  const paid = (Number(s.totalPaid) || 0) - refundedTotal(pendingRows);

  return {
    ok: true, pax, trip: tripRes.data, byType, types, history,
    bill, paid, overpaid: Math.max(paid - bill, 0),
  };
}

async function staffService() {
  const supabase = getServiceClient();
  if (!supabase) return { error: 'Service role belum di-set' };
  const { data: { user } } = await createAuthClient().auth.getUser();
  const g = await assertStaff(user, '/invoices');
  if (g.error) return { error: g.error };
  return { supabase, user };
}

// Data untuk form "Refund Sebagian" di master trip.
export async function getPartialRefundInfo(passengerId) {
  const c = await staffService(); if (c.error) return { error: c.error };
  try {
    const st = await partialState(c.supabase, passengerId);
    if (st.error) return { error: st.error };
    const { types, history, bill, paid, overpaid } = st;
    return { ok: true, types, history, bill, paid, overpaid };
  } catch (e) {
    return { error: 'Gagal membaca pembayaran: ' + (e?.message || 'unknown') };
  }
}

export async function createPartialRefund({
  passengerId, kind, paymentType, amount, detail = '',
  refundMethod = 'transfer', bankName = '', accountNo = '', accountName = '',
}) {
  if (!passengerId) return { error: 'passengerId wajib' };
  if (!PARTIAL_KINDS[kind]) return { error: 'Pilih jenis refund' };
  const amt = Math.round(Number(amount) || 0);
  if (!(amt > 0)) return { error: 'Nominal refund wajib diisi' };
  const c = await staffService(); if (c.error) return { error: c.error };
  const { supabase, user } = c;

  try {
    const st = await partialState(supabase, passengerId);
    if (st.error) return { error: st.error };
    const src = st.types.find((t) => t.type === paymentType);
    if (!src) return { error: 'Pilih payment asal refund' };
    if (amt > src.available) {
      return { error: `Nominal melebihi sisa payment ${src.type} yang bisa direfund (Rp ${src.available.toLocaleString('id-ID')}).` };
    }
    const effKind = src.optionalOnly ? 'optional' : kind;

    let cust = null;
    if (st.pax.customer_id) {
      cust = (await supabase.from('customers').select('name, phone').eq('id', st.pax.customer_id).maybeSingle()).data;
    }
    const { data: refund, error } = await supabase.from('refunds').insert({
      passenger_id: String(passengerId),
      trip_id: st.pax.trip_id,
      passenger_name: cust?.name || null,
      passenger_phone: cust?.phone || null,
      trip_name: st.trip?.name,
      trip_kode: st.trip?.kode_trip,
      reason: buildPartialReason(effKind, src.type),
      reason_detail: String(detail || '').trim(),
      total_paid: st.paid,
      refund_amount: amt,
      admin_fee: 0,
      refund_method: refundMethod,
      refund_bank_name: bankName,
      refund_account_no: accountNo,
      refund_account_name: accountName,
      status: 'pending_approval',
      notes: `Diajukan oleh ${user?.email || 'staf'}`,
    }).select('id').single();
    if (error) return { error: 'Simpan refund gagal: ' + error.message };

    revalidatePartial(st.pax.trip_id);
    return { ok: true, id: refund.id };
  } catch (e) {
    return { error: 'Simpan refund gagal: ' + (e?.message || 'unknown') };
  }
}

// Approve = uangnya SUDAH ditransfer balik pada refundDate (kosong → hari ini).
async function approvePartial(supabase, refund, by, refundDate) {
  const d = resolvePaymentDate(refundDate);
  if (d.error) return { error: d.error.replace('Tanggal payment', 'Tanggal refund') };
  const amt = Number(refund.refund_amount) || 0;

  // Cek ulang: peserta masih aktif & payment asalnya masih cukup (bisa berubah sejak diajukan).
  const st = await partialState(supabase, refund.passenger_id);
  if (st.error) return { error: st.error };
  const { type } = parsePartialReason(refund.reason);
  const src = st.byType[type];
  const left = src ? src.paid - (src.refunded - amt) : 0; // refund ini sendiri ikut di src.refunded
  if (left < amt) {
    return { error: `Payment ${type} peserta ini tinggal Rp ${Math.max(left, 0).toLocaleString('id-ID')}, tidak cukup untuk refund ini. Reject lalu ajukan ulang.` };
  }

  // 1. Klaim dulu refund-nya, supaya klik dobel tidak membuat dua cash out.
  const now = new Date().toISOString();
  const { data: claimed, error: updErr } = await supabase.from('refunds').update({
    status: 'approved', approved_at: now, approved_by: by,
    processed_at: `${d.date}T12:00:00+07:00`, processed_by: by,
  }).eq('id', refund.id).eq('status', 'pending_approval').select('id');
  if (updErr) return { error: 'Approve gagal: ' + updErr.message };
  if (!claimed?.length) return { error: 'Refund ini sudah diproses. Refresh halaman.' };

  // 2. Cash out: 1 item HPP lunas bertanggal refund. Gagal → refund dikembalikan ke pending.
  const { data: hpp, error: hppErr } = await supabase.from('trip_finance_items').insert({
    trip_id: refund.trip_id,
    item_type: 'hpp',
    category: 'Refund',
    component: `Refund sebagian: ${refund.passenger_name || 'Peserta'} · ${partialReasonLabel(refund.reason)}`,
    vendor_name: refund.passenger_name || '',
    basic_fare: amt, qty: 1, total_amount: amt,
    payment_status: 'lunas',
    transfer_date: d.date, payoff_date: d.date,
    source: PARTIAL_HPP_SOURCE, source_id: String(refund.id),
    notes: refund.reason_detail || '',
  }).select('id').single();
  const linkErr = hppErr || (await supabase.from('refunds').update({ hpp_item_id: String(hpp.id) }).eq('id', refund.id)).error;
  if (linkErr) {
    if (hpp?.id) await supabase.from('trip_finance_items').delete().eq('id', hpp.id);
    await supabase.from('refunds').update({
      status: 'pending_approval', approved_at: null, approved_by: null, processed_at: null, processed_by: null,
    }).eq('id', refund.id);
    return { error: 'Cash out gagal dicatat, refund belum di-approve: ' + linkErr.message };
  }

  revalidatePartial(refund.trip_id);
  return { ok: true, hppItemId: String(hpp.id) };
}

async function undoPartial(supabase, refund) {
  if (refund.status === 'approved') {
    // Dana bersihnya sudah dipakai: disalin ke trip baru, atau jadi dasar refund batal. Kalau refund
    // sebagian dihapus sekarang, uang itu hilang dari catatan. Jadi urutannya harus dibalik dulu.
    const { data: pax, error: paxErr } = await supabase.from('trip_passengers')
      .select('transfer_status, refund_status').eq('id', refund.passenger_id).maybeSingle();
    if (paxErr) return { error: 'Undo gagal: ' + paxErr.message };
    if (pax?.transfer_status === 'transferred') return { error: 'Peserta sudah pindah trip dengan dana setelah refund ini. Batalkan pindah tripnya dulu, baru Undo refund.' };
    if (pax?.refund_status === 'refunded' || pax?.refund_status === 'partial_refund') return { error: 'Peserta sudah batal dan direfund sesudah refund ini. Undo refund batalnya dulu.' };

    const { error } = await supabase.from('trip_finance_items').delete()
      .eq('source', PARTIAL_HPP_SOURCE).eq('source_id', String(refund.id));
    if (error) return { error: 'Hapus cash out gagal: ' + error.message };
  }
  const { error } = await supabase.from('refunds').delete().eq('id', refund.id);
  if (error) return { error: 'Undo gagal: ' + error.message };
  revalidatePartial(refund.trip_id);
  return { ok: true };
}
