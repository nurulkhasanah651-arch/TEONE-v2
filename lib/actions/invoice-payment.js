'use server';

// R201 v5: Invoice payment actions
// - syncPaymentToMatrix: handle FAMILY case (auto-spread ke semua member)
// - approve: 1 invoice family → centang semua family member
// - WA dikirim ke kepala kalo family, individual kalo bukan family

import { revalidatePath } from 'next/cache';
import { getPicFonnteTokenForTrip, isPicWaManualForTrip } from '@/lib/auth/pic-scope';
import { sendPaymentReceivedWA, tryWabaApproval } from '@/lib/actions/wa-payment-notif';
import { applyInvoiceAllInPaid, invoiceAllInOutstanding } from '@/lib/shop/fulfillment';
import { isRecapLocked, todayWIB } from '@/lib/utils/payment-date';
import { recapConflict, syncLinkedEntryDate, allInTargets } from '@/lib/utils/payment-rows';
import { assertStaff } from '@/lib/auth/require-staff';
import { getFonnteToken } from '@/lib/utils/fonnte';
import { currentBrandCode } from '@/lib/supabase/service-env';
import { brandServiceRoleKey, brandSupabaseUrl } from '@/lib/supabase/service-env';
import { createClient as createAuthClient, createPublicClient as createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';

function getServiceClient() {
  const url = brandSupabaseUrl();
  const key = brandServiceRoleKey();
  if (!url || !key) return null;
  return createServiceClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function fmtRupiah(n) {
  return 'Rp ' + (Number(n) || 0).toLocaleString('id-ID');
}

function normalizePhone(phone) {
  if (!phone) return '';
  let p = String(phone).replace(/[^0-9]/g, '');
  if (p.startsWith('0')) p = '62' + p.substring(1);
  if (p.startsWith('8')) p = '62' + p;
  return p;
}

async function sendFonnte(phone, message, tokenOverride) {
  let token;
  if (tokenOverride && String(tokenOverride).trim()) token = String(tokenOverride).trim();
  else ({ token } = getFonnteToken('finance', (()=>{try{return currentBrandCode();}catch{return '';}})()));
  if (!token) return { error: 'Fonnte token finance belum di-set (FONNTE_TOKEN_FINANCE / FONNTE_TOKEN)' };
  try {
    const res = await fetch('https://api.fonnte.com/send', {
      method: 'POST',
      headers: {
        'Authorization': token,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ target: phone, message, countryCode: '62' }),
    });
    const data = await res.json();
    if (!res.ok || data.status === false) {
      const _werr = 'Fonnte: ' + (data.reason || data.message || 'unknown');
      try { const _wm = await import('@/lib/wa-outbox-log'); await _wm.logWA({ context: 'finance', phone, message, status: 'failed', state: 'failed', reason: _werr, senderToken: token }); } catch {}
      return { error: _werr };
    }
    const _wfid = Array.isArray(data.id) ? data.id[0] : (data.id || null);
    try { const _wm = await import('@/lib/wa-outbox-log'); await _wm.logWA({ context: 'finance', phone, message, status: 'sent', state: 'sent', fonnteId: _wfid, senderToken: token }); } catch {}
    return { ok: true };
  } catch (e) {
    return { error: 'Network: ' + (e?.message || 'unknown') };
  }
}

function revalidateAll(tripId) {
  revalidatePath('/invoices');
  revalidatePath('/finance');
  revalidatePath('/finance/payments');
  revalidatePath('/accounting');
  revalidatePath('/dashboard');
  if (tripId) {
    revalidatePath(`/finance/payments/${tripId}`);
    revalidatePath(`/finance/cashflow/${tripId}`);
    revalidatePath(`/trips/${tripId}`);
  }
}

async function safeUpdate(supabase, table, updates, whereField, whereValue) {
  let { error } = await supabase.from(table).update(updates).eq(whereField, whereValue);
  if (error && /approved_at|rejected_at|updated_at|rejected_reason|approved_by|rejected_by/.test(error.message)) {
    const stripped = { ...updates };
    delete stripped.approved_at;
    delete stripped.rejected_at;
    delete stripped.updated_at;
    delete stripped.rejected_reason;
    delete stripped.approved_by;
    delete stripped.rejected_by;
    const retry = await supabase.from(table).update(stripped).eq(whereField, whereValue);
    error = retry.error;
  }
  return { error };
}

/**
 * UPSERT 1 participant_payment (passenger + type)
 */
async function upsertParticipantPayment(supabase, passengerId, type, amount, paidAt, noteText) {
  const { data: existing } = await supabase
    .from('participant_payments')
    .select('id, amount, created_at')
    .eq('passenger_id', passengerId)
    .eq('type', type)
    .maybeSingle();

  if (existing) {
    // Sudah direkap (nominal sama, sudah dicek recapConflict): jangan geser tanggalnya.
    if (isRecapLocked(existing)) return { ok: true, action: 'kept' };
    const { error } = await supabase
      .from('participant_payments')
      .update({
        amount,
        notes: noteText,
        paid_at: paidAt,
      })
      .eq('id', existing.id);
    if (!error) await syncLinkedEntryDate(supabase, existing.id, paidAt);
    return { ok: !error, action: 'updated', error: error?.message };
  }

  const { error } = await supabase
    .from('participant_payments')
    .insert({
      passenger_id: passengerId,
      type,
      amount,
      paid_at: paidAt,
      notes: noteText,
    });
  return { ok: !error, action: 'inserted', error: error?.message };
}

/**
 * Siapa saja yang dapat bagian dari 1 pembayaran invoice.
 * Kalau passenger ada di family_group → semua member, amount di-split equal.
 */
async function resolveMatrixShare(supabase, payment, headPassengerId) {
  // Cek apakah passenger ini ada di family_group
  const { data: headPax } = await supabase
    .from('trip_passengers')
    .select('id, family_group_id, trip_id')
    .eq('id', headPassengerId)
    .maybeSingle();

  let memberIds = [headPassengerId];
  const familyId = headPax?.family_group_id || null;

  if (familyId) {
    // Ambil semua member family ini (untuk trip yg sama)
    const { data: members } = await supabase
      .from('trip_passengers')
      .select('id')
      .eq('family_group_id', familyId)
      .eq('trip_id', headPax.trip_id);

    if (members && members.length > 0) {
      memberIds = members.map((m) => m.id);
    }
  }

  // Split amount equal per member (kalau family)
  const totalAmount = Number(payment.amount) || 0;
  const amountPerMember = memberIds.length > 0 ? Math.floor(totalAmount / memberIds.length) : totalAmount;
  return { memberIds, familyId, isFamily: !!familyId, amountPerMember };
}

const milestoneOf = (invoice) => (invoice.milestone || 'P1').toString();

/**
 * Sync ke matrix — handle FAMILY case. Tanggal = payment_date pembayaran, bukan tanggal approve.
 */
async function syncPaymentToMatrix(supabase, invoice, payment, approved_by, headPassengerId, share) {
  if (!headPassengerId || !share) return { ok: false, reason: 'passenger_id kosong' };

  const type = milestoneOf(invoice);
  const paidAt = payment.payment_date || todayWIB();
  const invoiceLabel = invoice.invoice_no || `#${invoice.id}`;
  const { memberIds, familyId, isFamily, amountPerMember } = share;

  // Upsert ke semua member
  const results = [];
  for (const pid of memberIds) {
    const noteText = isFamily
      ? `Family payment approved by ${approved_by} (Invoice ${invoiceLabel}, share ${memberIds.length} pax)`
      : `Approved by ${approved_by} (Invoice ${invoiceLabel})`;

    const r = await upsertParticipantPayment(supabase, pid, type, amountPerMember, paidAt, noteText);
    results.push({ passenger_id: pid, ...r });
  }

  const failed = results.filter((r) => !r.ok);
  return {
    ok: failed.length === 0,
    is_family: isFamily,
    family_id: familyId,
    member_count: memberIds.length,
    synced: results.filter((r) => r.ok).length,
    failed: failed.length,
    failures: failed,
  };
}

// ============================================================
// APPROVE INVOICE PAYMENT
// ============================================================
export async function approveInvoicePayment(paymentId) {
  const authClient = createAuthClient();
  const { data: { user } } = await authClient.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const supabase = getServiceClient() || authClient;
  const approved_by = user.user_metadata?.full_name || user.email || 'unknown';

  // Fetch payment + invoice
  const { data: payment } = await supabase
    .from('invoice_payments')
    .select('*, invoices(*)')
    .eq('id', paymentId)
    .maybeSingle();

  if (!payment) return { error: 'Payment tidak ditemukan' };
  if (payment.status === 'approved') return { error: 'Sudah ter-approve sebelumnya' };

  const invoice = payment.invoices;
  if (!invoice) return { error: 'Invoice link kosong' };

  // Cari passenger_id (kepala family atau individu)
  let passengerId = invoice.passenger_id || null;

  if (!passengerId && invoice.customer_id && invoice.trip_id) {
    const { data: pax } = await supabase
      .from('trip_passengers')
      .select('id')
      .eq('customer_id', invoice.customer_id)
      .eq('trip_id', invoice.trip_id)
      .maybeSingle();
    passengerId = pax?.id || null;
  }

  // Cek dulu SEBELUM ada yang ditulis: payment ini tidak boleh menimpa catatan yang sudah direkap.
  const share = (passengerId && !invoice.is_allin) ? await resolveMatrixShare(supabase, payment, passengerId) : null;
  {
    let conflict = null;
    if (invoice.is_allin) {
      conflict = await recapConflict(supabase, allInTargets(await invoiceAllInOutstanding(invoice.id)), { always: true });
    } else if (share) {
      // Invoice ini sudah punya payment lain yang di-approve → yang ini pasti payment tambahan.
      const { count: others } = await supabase.from('invoice_payments')
        .select('id', { count: 'exact', head: true })
        .eq('invoice_id', invoice.id).eq('status', 'approved').neq('id', paymentId);
      conflict = await recapConflict(
        supabase,
        share.memberIds.map((pid) => ({ passenger_id: pid, type: milestoneOf(invoice), amount: share.amountPerMember })),
        { always: (others || 0) > 0 },
      );
    }
    if (conflict) return { error: conflict };
  }

  // 1. Update payment status
  const { error: updErr } = await safeUpdate(
    supabase, 'invoice_payments',
    { status: 'approved', approved_by, approved_at: new Date().toISOString() },
    'id', paymentId
  );
  if (updErr) return { error: 'Update payment: ' + updErr.message };

  // ALL-IN invoice: lunasi pokok + visa + asuransi sekaligus + tanda terima lengkap
  if (invoice.is_allin) {
    const paidDate = payment.payment_date || todayWIB();
    await supabase.from('invoices').update({ status: 'paid', paid_at: paidDate }).eq('id', invoice.id);
    try { await applyInvoiceAllInPaid(invoice.id, payment.amount, payment.payment_method || 'Transfer', { paidDate }); } catch (e) {}
    revalidateAll(invoice.trip_id);
    return { ok: true, full: true, all_in: true };
  }

  // 2. Sync ke matrix (handle family case)
  const syncResult = await syncPaymentToMatrix(supabase, invoice, payment, approved_by, passengerId, share);

  // 3. Recompute invoice status
  const { data: allPayments } = await supabase
    .from('invoice_payments')
    .select('amount, status')
    .eq('invoice_id', invoice.id)
    .eq('status', 'approved');

  const totalPaid = (allPayments || []).reduce((s, p) => s + Number(p.amount || 0), 0);
  const invoiceAmount = Number(invoice.amount || 0);

  let newInvoiceStatus = invoice.status;
  if (totalPaid >= invoiceAmount && invoiceAmount > 0) {
    newInvoiceStatus = 'paid';
  } else if (totalPaid > 0) {
    newInvoiceStatus = 'partial';
  }
  if (newInvoiceStatus !== invoice.status) {
    await supabase.from('invoices').update({ status: newInvoiceStatus }).eq('id', invoice.id);
  }

  // Invoice MANUAL (tanpa trip) → catat Cash IN ke Accounting
  // (pembayaran peserta trip sudah masuk via matrix/participant_payments, jangan dobel)
  if (!invoice.trip_id) {
    try {
      await supabase.from('accounting_entries').insert({
        type: 'in',
        amount: Number(payment.amount) || 0,
        category: 'Invoice Manual',
        description: `${invoice.invoice_no || 'Invoice'} · ${invoice.milestone || ''} — ${invoice.customer_name || ''}`.trim(),
        trip_id: null,
        date: payment.payment_date || todayWIB(),
        created_by: approved_by,
      });
    } catch (e) { /* best-effort */ }
  }

  // 4. WA template LENGKAP (detail trip + riwayat + ringkasan tagihan + link invoice),
  // sama seperti konfirmasi pembayaran online dari web. Hanya bila pembayaran terkait peserta trip.
  if (passengerId) {
    // PIC dgn WA manual (device belum tersambung) -> jangan auto-kirim, balikan template.
    if (await isPicWaManualForTrip(supabase, invoice.trip_id)) {
      // Coba kirim otomatis via WABA resmi dulu (PIC yang nomornya sudah WABA, mis. Anis).
      const _waba = await tryWabaApproval(passengerId);
      if (_waba?.ok) {
        revalidateAll(invoice.trip_id);
        return {
          ok: true, checklist_synced: syncResult.ok, is_family: syncResult.is_family,
          member_count: syncResult.member_count, invoice_status: newInvoiceStatus,
          wa_sent: true, via: 'waba',
        };
      }
      let tpl = null;
      try { tpl = await sendPaymentReceivedWA(passengerId, true); } catch {}
      revalidateAll(invoice.trip_id);
      return {
        ok: true, checklist_synced: syncResult.ok, is_family: syncResult.is_family,
        member_count: syncResult.member_count, invoice_status: newInvoiceStatus,
        wa_manual: true, wa_sent: false,
        wa_message: tpl?.message || null, wa_phone: tpl?.phone || null, customer_name: tpl?.customerName || null,
      };
    }
    let _full = { error: 'init' };
    try { _full = await sendPaymentReceivedWA(passengerId); } catch (e) { _full = { error: e?.message || 'wa' }; }
    if (!_full?.error) {
      revalidateAll(invoice.trip_id);
      return { ok: true, checklist_synced: syncResult.ok, is_family: syncResult.is_family, member_count: syncResult.member_count, wa_sent: true, full: true, invoice_status: newInvoiceStatus };
    }
  }

  // Fallback (mis. invoice manual tanpa peserta trip): pesan ringkas
  let waResult = { ok: false };
  let phoneTarget = null;
  let nameTarget = invoice.customer_name || 'Bapak/Ibu';

  if (syncResult.is_family && syncResult.family_id) {
    // Ambil kepala family
    const { data: fam } = await supabase
      .from('family_groups')
      .select('id, name, head_passenger_id, head_customer_id')
      .eq('id', syncResult.family_id)
      .maybeSingle();

    if (fam?.head_customer_id) {
      const { data: headCust } = await supabase
        .from('customers')
        .select('name, phone, whatsapp')
        .eq('id', fam.head_customer_id)
        .maybeSingle();
      if (headCust) {
        phoneTarget = headCust.phone || headCust.whatsapp;
        nameTarget = headCust.name || nameTarget;
      }
    }
  }

  // Fallback: cari phone dari invoice atau passenger
  if (!phoneTarget) {
    phoneTarget = invoice.customer_phone || null;
    if (!phoneTarget && passengerId) {
      const { data: pax } = await supabase
        .from('trip_passengers')
        .select('customers(name, phone, whatsapp)')
        .eq('id', passengerId)
        .maybeSingle();
      if (pax?.customers) {
        phoneTarget = pax.customers.phone || pax.customers.whatsapp;
        nameTarget = pax.customers.name || nameTarget;
      }
    }
  }

  if (phoneTarget) {
    const { data: company } = await supabase
      .from('brands').select('*, company_name:name, company_logo_url:logo_url').eq('id', invoice.brand_id || 1).maybeSingle();
    const companyName = company?.company_name || 'Traveling Eropa';

    const milestone = invoice.milestone || 'Payment';
    const tripLabel = invoice.trip_kode || invoice.trip_id || '';
    const tripName = invoice.trip_name || '';
    const familyNote = syncResult.is_family
      ? `\n\n👨‍👩‍👧 Family — ${syncResult.member_count} pax tercatat`
      : '';

    const message = `Halo ${nameTarget},

✅ *Pembayaran ${milestone} Sudah Diterima*

Trip: ${tripName}${tripLabel ? ` (${tripLabel})` : ''}
Invoice: ${invoice.invoice_no || '#'+invoice.id}
Nominal: *${fmtRupiah(payment.amount)}*
Tanggal: ${payment.payment_date || '—'}
Metode: ${payment.payment_method || 'Transfer'}${familyNote}

Pembayaran Anda sudah kami verifikasi.
${newInvoiceStatus === 'paid' ? 'Invoice ini sudah *LUNAS* ✓' : 'Terima kasih atas pembayarannya 🙏'}

Terima kasih,
${companyName}`;

    let _picTok = null;
    try { if (inv.trip_id) { const { data: _tr } = await supabase.from('trips').select('pic_email').eq('id', inv.trip_id).maybeSingle(); _picTok = await getPicFonnteTokenForTrip(_tr); } } catch {}
    waResult = await sendFonnte(normalizePhone(phoneTarget), message, _picTok);
  } else {
    waResult = { ok: false, error: 'Phone customer/kepala family kosong' };
  }

  revalidateAll(invoice.trip_id);
  return {
    ok: true,
    checklist_synced: syncResult.ok,
    is_family: syncResult.is_family,
    member_count: syncResult.member_count,
    wa_sent: !!waResult.ok,
    wa_target: phoneTarget,
    wa_error: waResult.error || null,
    invoice_status: newInvoiceStatus,
  };
}

// ============================================================
// REJECT INVOICE PAYMENT
// ============================================================
export async function rejectInvoicePayment(paymentId, reason) {
  const authClient = createAuthClient();
  const { data: { user } } = await authClient.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const supabase = getServiceClient() || authClient;
  const rejected_by = user.user_metadata?.full_name || user.email || 'unknown';

  const { data: payment } = await supabase
    .from('invoice_payments')
    .select('id, status, invoice_id, invoices(trip_id)')
    .eq('id', paymentId).maybeSingle();
  if (!payment) return { error: 'Payment tidak ditemukan' };

  const { error } = await safeUpdate(
    supabase, 'invoice_payments',
    { status: 'rejected', rejected_by, rejected_at: new Date().toISOString(), rejected_reason: reason || null },
    'id', paymentId
  );

  if (error) {
    const { error: e2 } = await supabase
      .from('invoice_payments').update({ status: 'rejected' }).eq('id', paymentId);
    if (e2) return { error: 'Reject: ' + e2.message };
  }

  revalidateAll(payment.invoices?.trip_id);
  return { ok: true };
}

// ============================================================
// DELETE INVOICE PAYMENT
// ============================================================
export async function deleteInvoicePayment(paymentId) {
  const authClient = createAuthClient();
  const { data: { user } } = await authClient.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const supabase = getServiceClient() || authClient;
  const { error } = await supabase.from('invoice_payments').delete().eq('id', paymentId);
  if (error) return { error: error.message };

  revalidateAll(null);
  return { ok: true };
}
