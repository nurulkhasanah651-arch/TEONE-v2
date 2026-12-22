'use server';

// Round 106 + R205: WA template + FIX phone lookup
// FIX: fresh fetch customer.phone dari customers table (bukan snapshot di invoices.customer_phone)

import { revalidatePath } from 'next/cache';
import { assertStaff } from '@/lib/auth/require-staff';
import { isPicWaManualForTrip, getPicFonnteTokenForTrip, getPicNameForTrip } from '@/lib/auth/pic-scope';
import { sendPaymentReceivedWA, tryWabaApproval } from '@/lib/actions/wa-payment-notif';
import { trySendWabaForTrip, trySendWabaTemplateForTrip } from '@/lib/utils/waba-send';
import { applyInvoiceAllInPaid, invoiceAllInOutstanding } from '@/lib/shop/fulfillment';
import { approvedPaymentDate, isRecapLocked, resolvePaymentDate, todayWIB } from '@/lib/utils/payment-date';
import { allInTargets, hasAcceptedPayment, recapConflict, syncLinkedEntryDate } from '@/lib/utils/payment-rows';
import { getFonnteToken } from '@/lib/utils/fonnte';
import { siteUrlFor, customerSiteUrlFor } from '@/lib/brand-shared';
import { currentBrandCode as getBrandCodeSafe } from '@/lib/supabase/service-env';
import { createClient, createPublicClient } from '@/lib/supabase/server';
import { getBrandId } from '@/lib/brand';
import { paxRoomKey, mainExpectedPerPassenger, isPokokMilestone, visaPriceFor, visaPriceTpl } from '@/lib/utils/price-breakdown';
import { plainForBrand } from '@/lib/utils/wa-plain';
import { STD_PAYMENT_TYPES, isAddonPayment } from '@/lib/utils/payment-types';
import { tourPpnReg } from '@/lib/utils/umroh-plus';
import { billCut, fetchPartialRefunds, withRefunds } from '@/lib/utils/partial-refund';

function genToken() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let t = '';
  for (let i = 0; i < 32; i++) t += chars[Math.floor(Math.random() * chars.length)];
  return t;
}

function fmtRupiah(n) { return 'Rp ' + (Number(n) || 0).toLocaleString('id-ID'); }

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
  else ({ token } = getFonnteToken('finance', getBrandCodeSafe()));
  if (!token) return { error: 'Fonnte token finance belum di-set (FONNTE_TOKEN_FINANCE / FONNTE_TOKEN)' };
  try {
    const res = await fetch('https://api.fonnte.com/send', {
      method: 'POST',
      headers: { 'Authorization': token, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ target: phone, message, countryCode: '62' }),
    });
    const data = await res.json();
    if (!res.ok || data.status === false) {
      const _werr = 'Fonnte error: ' + (data.reason || data.message || 'unknown');
      try { const _wm = await import('@/lib/wa-outbox-log'); await _wm.logWA({ context: 'finance', phone, message, status: 'failed', state: 'failed', reason: _werr, senderToken: token }); } catch {}
      return { error: _werr };
    }
    const _wfid = Array.isArray(data.id) ? data.id[0] : (data.id || null);
    try { const _wm = await import('@/lib/wa-outbox-log'); await _wm.logWA({ context: 'finance', phone, message, status: 'sent', state: 'sent', fonnteId: _wfid, senderToken: token }); } catch {}
    return { ok: true };
  } catch (e) {
    return { error: 'Network error: ' + (e?.message || 'unknown') };
  }
}

function revalidateAll(tripId) {
  revalidatePath('/invoices');
  revalidatePath('/finance');
  revalidatePath('/finance/payments');
  revalidatePath('/finance/cashflow');
  revalidatePath('/accounting');
  revalidatePath('/dashboard');
  if (tripId) {
    revalidatePath(`/finance/payments/${tripId}`);
    revalidatePath(`/finance/cashflow/${tripId}`);
    revalidatePath(`/trips/${tripId}`);
  }
}

/**
 * R205 NEW: Fresh fetch phone dari customers table
 * Fallback chain: invoice.customer_phone → customers.phone → customers.whatsapp
 */
async function resolveCustomerPhone(supabase, inv) {
  // R236: MASTER customer adalah sumber kebenaran nomor HP.
  // Snapshot invoice.customer_phone hanya cadangan bila master tak ketemu/kosong.
  // Sebelumnya snapshot diprioritaskan -> saat nomor diubah di Master Trip,
  // finance & WA tetap pakai nomor lama (mis. Diah Ayu 231). Karena sendInvoiceWA
  // menulis ulang snapshot dari hasil fungsi ini, snapshot ikut sembuh tiap kirim.

  // 1. Fresh lookup dari customers table via customer_id
  if (inv.customer_id) {
    const { data: cust } = await supabase
      .from('customers')
      .select('phone, whatsapp')
      .eq('id', inv.customer_id)
      .maybeSingle();
    const fresh = cust ? (cust.phone || cust.whatsapp || null) : null;
    if (fresh && String(fresh).trim()) return fresh;
  }

  // 2. Fallback: lookup via passenger → customer (master juga)
  if (inv.passenger_id) {
    const { data: pax } = await supabase
      .from('trip_passengers')
      .select('customer_id, customers(phone, whatsapp)')
      .eq('id', inv.passenger_id)
      .maybeSingle();
    if (pax?.customers) {
      const fresh2 = pax.customers.phone || pax.customers.whatsapp || null;
      if (fresh2 && String(fresh2).trim()) return fresh2;
    }
  }

  // 3. Last resort: snapshot lama di invoice (hanya kalau master benar-benar kosong)
  if (inv.customer_phone && String(inv.customer_phone).trim()) {
    return inv.customer_phone;
  }

  return null;
}

export async function getExpectedAndPaidForPassenger(supabase, trip_id, passenger_id) {
  const [tripRes, paxRes, paysRes, refunds] = await Promise.all([
    supabase.from('trips').select('price_breakdown, payment_template, name, departure').eq('id', trip_id).maybeSingle(),
    supabase.from('trip_passengers').select('room_type, age_type, discount_amount, price_paid, price_detail, visa_type, include_visa, include_asuransi, include_evisa, visa_ready, family_group_id, joined_at').eq('id', passenger_id).maybeSingle(),
    supabase.from('participant_payments').select('type, amount, is_addon').eq('passenger_id', passenger_id),
    fetchPartialRefunds(supabase, { passengerIds: [passenger_id] }),
  ]);

  const breakdown = (tripRes.data?.price_breakdown && typeof tripRes.data.price_breakdown === 'object') ? tripRes.data.price_breakdown : {};
  const template = (tripRes.data?.payment_template && typeof tripRes.data.payment_template === 'object') ? tripRes.data.payment_template : {};

  // Anggota keluarga yang tipe kamarnya belum diisi ikut tipe kamar KEPALA keluarga.
  // Tanpa ini harga kamarnya terhitung Rp 0 dan invoice keluarga jadi kurang.
  let roomType = paxRes.data?.room_type || '';
  if (!roomType && paxRes.data?.family_group_id) {
    try {
      const { data: fg } = await supabase.from('family_groups').select('head_passenger_id').eq('id', paxRes.data.family_group_id).maybeSingle();
      if (fg?.head_passenger_id && fg.head_passenger_id !== passenger_id) {
        const { data: head } = await supabase.from('trip_passengers').select('room_type').eq('id', fg.head_passenger_id).maybeSingle();
        roomType = head?.room_type || '';
      }
    } catch {}
  }
  const pays = paysRes.data || [];
  const paidTypes = new Set(pays.map((p) => p.type));

  // Refund sebagian: dibayar dihitung bersih (netPays); paidTypes & tagihan tetap dari payment asli.
  const netPays = withRefunds(pays, refunds);
  const totalPaid = netPays.reduce((s, p) => s + Number(p.amount || 0), 0);

  const roomKey = paxRoomKey({ room_type: roomType, age_type: paxRes.data?.age_type });
  const roomPrice = Number(
    breakdown[roomKey] || breakdown[roomType] || breakdown[String(roomType).toLowerCase()] || 0
  );
  const tips = Number(breakdown.tips || breakdown.Tips || 0);
  const cityTax = Number(breakdown.city_tax || breakdown.cityTax || breakdown.CityTax || 0);
  const flight = Number(breakdown.domestic_flight || 0);
  const baggage = Number(breakdown.domestic_baggage || 0);
  const baseFee = Number(breakdown.harga_jual_base || 0);
  const perlengkapan = Number(breakdown.perlengkapan || 0);

  // POKOK = kamar + biaya wajib. INFANT: harga dasar saja (tanpa biaya wajib).
  // CHILD NO BED (anak <7th): tanpa tips & city tax, tapi tiket+bagasi domestik & base TETAP ditagih.
  const ageType = paxRes.data?.age_type;
  const isInfant = (ageType === 'infant') || String(roomType).toLowerCase().includes('infant');
  const isChildNoBed = !isInfant && ((ageType === 'child_no_bed') || String(roomType).toLowerCase().includes('child'));
  // LAND TOUR: diperlakukan sama seperti full trip (semua biaya wajib ditagihkan)
  const effTips = (isInfant || isChildNoBed) ? 0 : tips;
  const effCity = (isInfant || isChildNoBed) ? 0 : cityTax;
  const effFlight = isInfant ? 0 : flight;
  const effBaggage = isInfant ? 0 : baggage;
  const effBase = isInfant ? 0 : baseFee;
  // Perlengkapan = biaya WAJIB (spt tips/city tax). Infant bebas biaya wajib; child no bed tetap kena.
  const effPerlengkapan = isInfant ? 0 : perlengkapan;

  // KHASANAH: visa & asuransi juga biaya WAJIB → masuk pokok, bukan addon opsional.
  // Infant bebas; peserta 'visa ready' bebas biaya visa (asuransi tetap kena).
  const _isKh = getBrandCodeSafe() === 'khasanah';
  // _harga_final: price_paid = tagihan all-in per peserta (landtour+tiket+visa+addon sudah termasuk).
  // Semua pembayaran (DP/Visa/Tiket dll) dihitung sbg BAYAR tagihan all-in, tanpa tagihan terpisah.
  const _hf = !!(breakdown && breakdown._harga_final === true);
  const _visaPrice = visaPriceFor(breakdown, paxRes.data?.visa_type);
  const _asrPrice = Number(breakdown.asuransi || 0);
  const _evisaPrice = Number(breakdown.visa_evisa || 0);
  const effVisaPokok = (_isKh && !isInfant && !paxRes.data?.visa_ready) ? _visaPrice : 0;
  const effAsuransiPokok = (_isKh && !isInfant) ? _asrPrice : 0;

  // KHASANAH: 3 item wajib gabungan baru (Asuransi & Tips Local Guide, Handling &
  // Perlengkapan, Visa & Asuransi). Wajib POKOK kalau diisi. Infant & Child-no-bed BEBAS.
  const _khCombo = (k) => (_isKh && !isInfant && !isChildNoBed) ? (Number(breakdown[k]) || 0) : 0;
  const effAsrTipsLocal = _khCombo('asuransi_tips_local_guide');
  const effHandlingPerlengkapan = _khCombo('handling_perlengkapan');
  const effVisaAsuransi = _khCombo('visa_asuransi');

  const mainExpected = roomPrice + effTips + effCity + effFlight + effBaggage + effBase + effPerlengkapan
    + effVisaPokok + effAsuransiPokok + effAsrTipsLocal + effHandlingPerlengkapan + effVisaAsuransi;

  // Tampil sbg tagihan bila peserta MEMILIH include (opt-in) ATAU sudah ada pembayarannya
  const _incVisa = !!paxRes.data?.include_visa && !paxRes.data?.visa_ready;
  const _incAsr = !!paxRes.data?.include_asuransi;
  // E-Visa = include TERPISAH (independen dari visa biasa). Canada: bisa Visa biasa + E-Visa sekaligus.
  const _incEvisa = !!paxRes.data?.include_evisa;
  const _cut = (t) => billCut(refunds, (x) => x === t);
  const visaExpected = (_isKh || _hf) ? 0 : ((_incVisa || paidTypes.has('Visa')) ? Math.max(_visaPrice - _cut('Visa'), 0) : 0);
  const asuransiExpected = (_isKh || _hf) ? 0 : ((_incAsr || paidTypes.has('Asuransi')) ? Math.max(_asrPrice - _cut('Asuransi'), 0) : 0);
  const evisaExpected = (_isKh || _hf) ? 0 : ((_incEvisa || paidTypes.has('E-Visa')) ? Math.max(_evisaPrice - _cut('E-Visa'), 0) : 0);
  let optExpected = visaExpected + asuransiExpected + evisaExpected;

  // POKOK trip = paket utama (room + tips + city tax + tiket/bagasi domestik + base, jika diisi). Visa/asuransi/ongkir/optional = ADDON terpisah.
  // Pembayaran addon TIDAK mengurangi sisa pokok, tapi tetap dicatat (lihat addonPaid + totalPaid).
  const milestonesPokok = ['DP','P1','P2','P3','P4','P5','P6','P7','Pelunasan'];
  if (_isKh) milestonesPokok.push('Visa', 'Asuransi'); // wajib → pembayarannya mengurangi sisa pokok
  // Tipe bebas ada 2 macam: cicilan berlabel bebas ("Payment ke 2 & 3") -> POKOK,
  // dan biaya tambahan ("Jadwal Ulang") -> ADDON (ditagihkan terpisah, lihat addonItems).
  const _isCicilanBebas = (p) => !STD_PAYMENT_TYPES.includes(p.type) && isAddonPayment(p) === false;
  // _harga_final: SEMUA pembayaran (DP/Visa/Tiket/dll) = bayar tagihan all-in → masuk pokokPaid.
  const pokokPaid = _hf ? totalPaid : netPays
    .filter((p) => milestonesPokok.includes(p.type) || _isCicilanBebas(p))
    .reduce((s, p) => s + Number(p.amount || 0), 0);
  const addonPaid = _hf ? 0 : Math.max(totalPaid - pokokPaid, 0);
  // Biaya tambahan: dikelompokkan per jenis supaya bisa MUNCUL sbg baris tagihan di invoice.
  // Tanpa ini, bayarannya mengurangi sisa tapi biayanya tak pernah ditagih (bocor).
  // _harga_final: tidak ada biaya tambahan terpisah (semua sudah di dalam harga all-in).
  const addonItems = _hf ? [] : (() => {
    const m = {};
    for (const p of pays) {
      if (milestonesPokok.includes(p.type) || _isCicilanBebas(p)) continue;
      if (STD_PAYMENT_TYPES.includes(p.type)) continue;   // Visa/Asuransi opt-in → sudah jadi optItems
      if (!isAddonPayment(p)) continue;
      m[p.type] = (m[p.type] || 0) + Number(p.amount || 0);
    }
    return Object.entries(m).map(([type, amount]) => ({ type, amount: Math.max(amount - _cut(type), 0) })).filter((x) => x.amount > 0);
  })();
  // cicilan pokok = Harga Bayar (price_paid) kalau diisi, kalau 0 pakai mainExpected (room+tips+citytax)
  const discount = Number(paxRes.data?.discount_amount || 0);
  // KHASANAH: harga SELALU dari Master Trip (kamar + biaya wajib) → price_paid DIABAIKAN.
  // Nego/potongan lewat kolom Diskon (discount_amount), bukan lewat price_paid. Ini menghapus
  // "Penyesuaian harga khusus" akibat price_paid yg beda dari master. TEONE tetap perilaku lama.
  // GUARD: kalau harga KAMAR di master belum diisi (roomPrice 0) sedangkan price_paid lebih besar
  // dari biaya wajib, pakai price_paid supaya harga kamar TIDAK HILANG dari invoice (cegah
  // undercharge). Idealnya harga kamar diisi di Master Trip agar tampil rapi tanpa penyesuaian.
  const _khRoomMissing = _isKh && roomPrice <= 0 && Number(paxRes.data?.price_paid || 0) > mainExpected;
  const pokokGross = _isKh
    ? (_khRoomMissing ? Number(paxRes.data.price_paid) : mainExpected)
    : (Number(paxRes.data?.price_paid || 0) > 0 ? Number(paxRes.data.price_paid) : mainExpected);

  // PPN 1,1% — trip BERANGKAT mulai Okt 2026. Ditambahkan ke tagihan (Total & Sisa).
  //  - KHASANAH: 1,1% dari PAKET TOUR (add-on negara lain), infant BEBAS.
  //  - TEONE: 1,1% dari HARGA PAKET per kamar, SEMUA pax (termasuk infant/child no bed/land tour).
  // PPN (per 2 Agu 2026): Khasanah DIBATALKAN → 0. TEONE hanya PENDAFTAR BARU (joined_at >= 2 Agu 2026).
  // Peserta lama otomatis tanpa PPN.
  let ppn = 0, ppnBase = 0, ppnLabel = '';
  try {
    if (!_isKh && roomPrice > 0) {
      const _p = tourPpnReg(roomPrice, 'teone', paxRes.data?.joined_at);
      if (_p > 0) { ppn = _p; ppnBase = roomPrice; ppnLabel = ''; } // TEONE: label kosong → "PPN 1,1% (Paket Tour)"
    }
  } catch {}

  // Biaya di dalam pokok yang batal & uangnya sudah dikembalikan → tidak ditagih lagi.
  const _isPokok = (t) => milestonesPokok.includes(t) || _isCicilanBebas(pays.find((p) => p.type === t) || { type: t });
  const refundCutPokok = billCut(refunds, _hf ? null : _isPokok);
  const expectedTotal = Math.max(pokokGross - discount - refundCutPokok, 0) + ppn;  // pokok − diskon − biaya batal + PPN tour
  const sisa = Math.max(expectedTotal - pokokPaid, 0);             // sisa termasuk PPN
  // PPN dianggap dibayar PALING AKHIR: pembayaran menutup pokok dulu, kelebihannya baru PPN.
  // Peserta yang baru lunas pokok (belum nambah bayar PPN) → ppnPaid = 0.
  const _pokokNet = Math.max(pokokGross - discount - refundCutPokok, 0);
  const ppnPaid = ppn > 0 ? Math.min(Math.max(pokokPaid - _pokokNet, 0), ppn) : 0;

  const milestones = ['DP', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'Pelunasan'];
  let nextMilestone = null;
  for (const m of milestones) {
    if (!paidTypes.has(m) && Number(template[m]) > 0) {
      nextMilestone = { type: m, amount: Number(template[m]) };
      break;
    }
  }
  if (!nextMilestone && sisa > 0) {
    nextMilestone = { type: 'Pelunasan', amount: sisa };
  }

  return { expectedTotal, totalPaid, pokokPaid, addonPaid, addonItems, sisa, discount, mainExpected, optExpected, nextMilestone, roomPrice, tips: effTips, cityTax: effCity, flight: effFlight, baggage: effBaggage, baseFee: effBase, perlengkapan: effPerlengkapan, roomType, visaExpected, asuransiExpected, evisaExpected,
    visaPokok: effVisaPokok, asuransiPokok: effAsuransiPokok,
    asuransiTipsLocalGuide: effAsrTipsLocal, handlingPerlengkapan: effHandlingPerlengkapan, visaAsuransi: effVisaAsuransi,
    hargaDetail: (paxRes.data?.price_detail && typeof paxRes.data.price_detail === 'object') ? paxRes.data.price_detail : null,
    ppn, ppnBase, ppnLabel, ppnPaid,
    refundCutPokok, refundItems: refunds.map((r) => ({ reason: r.reason, amount: Number(r.refund_amount) || 0, date: r.processed_at || r.approved_at || null })) };
}

// Pembagian 1 pembayaran invoice ke peserta: [{ passenger_id, type, amount }].
function invoiceTargets(inv, paidAmount) {
  if (!inv?.milestone) return [];
  const totalAmount = Number(paidAmount || inv.amount) || 0;
  if (totalAmount <= 0) return [];

  let pesertaIds = [];
  if (inv.is_family_invoice && Array.isArray(inv.covers_passenger_ids) && inv.covers_passenger_ids.length > 0) {
    pesertaIds = inv.covers_passenger_ids;
  } else if (inv.passenger_id) {
    pesertaIds = [inv.passenger_id];
  }

  const perPaxMap = (inv.passenger_amounts && typeof inv.passenger_amounts === 'object') ? inv.passenger_amounts : {};
  const hasCustomPerPax = Object.keys(perPaxMap).length > 0;

  return pesertaIds.map((pid) => ({
    passenger_id: pid,
    type: inv.milestone,
    amount: hasCustomPerPax
      ? (Number(perPaxMap[String(pid)] ?? perPaxMap[pid]) || 0)
      : (pesertaIds.length > 1 ? Math.round(totalAmount / pesertaIds.length) : totalAmount),
  })).filter((t) => t.amount > 0);
}

// paidDate = tanggal uang masuk (YYYY-MM-DD), bukan tanggal input.
// keepDates: baris yang sudah ada tidak digeser tanggalnya (jalur DP: tanggalnya sudah benar per anggota).
async function syncInvoiceToMatrix(supabase, inv, paidAmount, { paidDate, keepDates = false } = {}) {
  const targets = invoiceTargets(inv, paidAmount);
  if (!targets.length) return;
  const totalAmount = Number(paidAmount || inv.amount) || 0;
  const paid_at = paidDate || todayWIB();
  const coverCount = inv.is_family_invoice ? (inv.covers_passenger_ids?.length || 1) : 1;

  const noteText = inv.is_family_invoice
    ? `Synced dari Family Invoice ${inv.invoice_no} (cover ${coverCount} peserta, total Rp ${totalAmount.toLocaleString('id-ID')})`
    : `Synced dari Invoice ${inv.invoice_no}`;

  for (const { passenger_id, type, amount } of targets) {
    const { data: existing } = await supabase
      .from('participant_payments').select('id, amount, paid_at, created_at')
      .eq('passenger_id', passenger_id).eq('type', type).maybeSingle();

    if (existing) {
      if (isRecapLocked(existing)) continue; // sudah direkap: tanggal & nominal tetap
      const patch = {};
      if (Number(existing.amount) !== amount) { patch.amount = amount; patch.notes = noteText; }
      if (!keepDates && existing.paid_at !== paid_at) patch.paid_at = paid_at;
      if (Object.keys(patch).length) {
        await supabase.from('participant_payments').update(patch).eq('id', existing.id);
        if (patch.paid_at) await syncLinkedEntryDate(supabase, existing.id, paid_at);
      }
    } else {
      await supabase.from('participant_payments').insert({
        passenger_id, type, amount, paid_at, notes: noteText,
      });
    }
  }
}

async function generateInvoiceNo(supabase, tripId, bump = 0) {
  const { data: trip } = await supabase.from('trips').select('kode_trip, id').eq('id', tripId).maybeSingle();
  const kode = (trip?.kode_trip || tripId).replace(/[^A-Z0-9]/gi, '').toUpperCase();
  // Ambil nomor tertinggi yg sudah ada utk trip ini → +1 (bukan count, agar tak bentrok bila ada invoice yg dihapus)
  const { data: rows } = await supabase.from('invoices').select('invoice_no').eq('trip_id', tripId);
  let maxSeq = 0;
  for (const r of (rows || [])) {
    const m = String(r.invoice_no || '').match(/(\d+)\s*$/);
    if (m) { const n = parseInt(m[1], 10); if (Number.isFinite(n) && n > maxSeq) maxSeq = n; }
  }
  const seq = String(maxSeq + 1 + (bump || 0)).padStart(3, '0');
  const prefix = getBrandCodeSafe() === 'khasanah' ? 'KT' : 'TEONE';
  return `${prefix}-${kode}-${seq}`;
}

export async function createInvoice(params) {
  let {
    trip_id, passenger_id, customer_id, milestone, amount, due_date, description,
    family_group_id = null, covers_passenger_ids = null, is_family_invoice = false,
    passenger_amounts = null, allIn = false, skipAsuransi = false,
  } = params;

  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  // ALL-IN: hitung total semua sisa (pokok + visa + asuransi yg di-include) server-side
  if (allIn) {
    const ids = (is_family_invoice && Array.isArray(covers_passenger_ids) && covers_passenger_ids.length) ? covers_passenger_ids : (passenger_id ? [passenger_id] : []);
    const { data: _trip } = await supabase.from('trips').select('price_breakdown, payment_template').eq('id', trip_id).maybeSingle();
    const bd = _trip?.price_breakdown || {};
    const _tpl = (_trip?.payment_template && typeof _trip.payment_template === 'object') ? _trip.payment_template : {};
    const _vp = Number(_tpl.Visa ?? _tpl.visa) || Number(bd.visa) || 0;
    const _ap = Number(_tpl.Asuransi ?? _tpl.asuransi) || Number(bd.asuransi) || 0;
    const _evp = Number(_tpl.visa_evisa ?? _tpl.Visa_Evisa) || Number(bd.visa_evisa) || 0;
    // Khasanah: visa & asuransi WAJIB → sudah termasuk pokok, jangan ditambah lagi.
    const _khBrand = getBrandCodeSafe() === 'khasanah' ? 'khasanah' : '';
    let total = 0;
    for (const pid of ids) {
      const { data: px } = await supabase.from('trip_passengers').select('room_type, age_type, price_paid, discount_amount, include_visa, include_asuransi, include_evisa, visa_ready, visa_type').eq('id', pid).maybeSingle();
      if (!px) continue;
      const { data: pys } = await supabase.from('participant_payments').select('type, amount').eq('passenger_id', pid);
      const _refunds = await fetchPartialRefunds(supabase, { passengerIds: [pid] });
      const pokokExp = Math.max(mainExpectedPerPassenger(px, bd, _khBrand) - (Number(px.discount_amount) || 0) - billCut(_refunds, (t) => isPokokMilestone(t) || (!!_khBrand && ['visa', 'asuransi'].includes(String(t).toLowerCase()))), 0);
      const pokokPaid = withRefunds(pys, _refunds).filter((x) => isPokokMilestone(x.type)
        || (_khBrand && ['visa', 'asuransi'].includes(String(x.type).toLowerCase()))).reduce((a, x) => a + (Number(x.amount) || 0), 0);
      const visaOwed = _khBrand ? 0 : ((px.include_visa && !px.visa_ready && !(pys || []).some((x) => String(x.type).toLowerCase() === 'visa')) ? visaPriceTpl(_tpl, bd, px.visa_type) : 0);
      const asrOwed = _khBrand ? 0 : ((!skipAsuransi && px.include_asuransi && !(pys || []).some((x) => String(x.type).toLowerCase() === 'asuransi')) ? _ap : 0);
      const evisaOwed = _khBrand ? 0 : ((px.include_evisa && !(pys || []).some((x) => String(x.type).toLowerCase() === 'e-visa')) ? _evp : 0);
      total += Math.max(pokokExp - pokokPaid, 0) + visaOwed + asrOwed + evisaOwed;
    }
    amount = total;
    milestone = _khBrand ? 'Pelunasan' : (skipAsuransi ? 'Pelunasan + Visa' : 'Pelunasan + Visa + Asuransi');
    passenger_amounts = null;
  }

  if (!trip_id || !milestone || !amount) return { error: 'trip_id, milestone, amount wajib' };

  const [tripRes, custRes] = await Promise.all([
    supabase.from('trips').select('name, kode_trip').eq('id', trip_id).maybeSingle(),
    customer_id ? supabase.from('customers').select('name, phone, whatsapp, email').eq('id', customer_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);

  const trip = tripRes.data; const cust = custRes.data;
  const invoice_no = await generateInvoiceNo(supabase, trip_id);
  const token = genToken();

  const payload = {
    invoice_no, trip_id,
    passenger_id: passenger_id || null,
    customer_id: customer_id || null,
    milestone, amount: Number(amount) || 0,
    due_date: due_date || null, status: 'draft',
    description: description || `${milestone} — ${trip?.name || trip_id}`,
    public_token: token,
    created_by: user.user_metadata?.full_name || user.email || 'unknown',
    customer_name: cust?.name || null,
    customer_phone: cust?.phone || cust?.whatsapp || null, // R205: fallback ke whatsapp juga
    customer_email: cust?.email || null,
    trip_name: trip?.name || null, trip_kode: trip?.kode_trip || null,
    family_group_id: family_group_id || null,
    covers_passenger_ids: is_family_invoice && Array.isArray(covers_passenger_ids) ? covers_passenger_ids : [],
    is_family_invoice: !!is_family_invoice,
    passenger_amounts: passenger_amounts && typeof passenger_amounts === 'object' ? passenger_amounts : {},
    is_allin: !!allIn,
  };

  let { data, error } = await supabase.from('invoices').insert(payload).select('id, invoice_no, public_token').single();

  if (error && /family_group_id|covers_passenger_ids|is_family_invoice|passenger_amounts|is_allin/.test(error.message)) {
    const stripped = { ...payload };
    delete stripped.family_group_id;
    delete stripped.covers_passenger_ids;
    delete stripped.is_family_invoice;
    delete stripped.passenger_amounts;
    delete stripped.is_allin;
    const retry = await supabase.from('invoices').insert(stripped).select('id, invoice_no, public_token').single();
    data = retry.data; error = retry.error;
  }

  // Retry kalau nomor invoice bentrok (unique invoice_no) — regenerate & coba lagi
  let dupTries = 0;
  while (error && /invoice_no|duplicate key|23505/i.test(error.message || '') && dupTries < 5) {
    dupTries++;
    payload.invoice_no = await generateInvoiceNo(supabase, trip_id, dupTries);
    const r2 = await supabase.from('invoices').insert(payload).select('id, invoice_no, public_token').single();
    data = r2.data; error = r2.error;
  }

  if (error) return { error: error.message };

  revalidateAll(trip_id);
  return { ok: true, invoice_id: data.id, invoice_no: data.invoice_no, token: data.public_token };
}

// ============================================================
// WA template (no change) — masih pakai inv.customer_phone untuk display
// Tapi build content tetap pakai data dari DB
// ============================================================
async function buildWAMessage(supabase, inv) {
  const baseUrl = customerSiteUrlFor(getBrandCodeSafe());
  const invoiceLink = `${baseUrl}/invoice/${inv.public_token}`;
  const { data: company } = await supabase.from('brands').select('*, company_name:name, company_logo_url:logo_url').eq('id', inv.brand_id || 1).maybeSingle();
  const companyName = company?.company_name || 'Traveling Eropa';
  const _bcode = getBrandCodeSafe();
  const _picName = await getPicNameForTrip(supabase, inv.trip_id);
  const _isDP = /dp/i.test(String(inv.milestone || ''));
  const greet = (nm) => {
    const salam = _bcode === 'khasanah' ? "Assalamu'alaikum" : 'Halo';
    const who = _picName ? `saya *${_picName}*, PIC trip kamu` : `tim ${companyName}`;
    return `${salam} ${nm || 'Bapak/Ibu'} \ud83d\ude4f\nPerkenalkan, ${who} di ${companyName}.`;
  };
  const familyTag = inv.is_family_invoice && Array.isArray(inv.covers_passenger_ids)
    ? ` (${inv.covers_passenger_ids.length} pax)` : '';

  let breakdownText = '';
  if (inv.is_family_invoice && inv.passenger_amounts && typeof inv.passenger_amounts === 'object' && Object.keys(inv.passenger_amounts).length > 0) {
    const pids = Object.keys(inv.passenger_amounts);
    const { data: pax } = await supabase.from('trip_passengers').select('id, customer_id').in('id', pids.map(Number));
    const customerIds = (pax || []).map((p) => p.customer_id).filter(Boolean);
    const { data: custs } = await supabase.from('customers').select('id, name').in('id', customerIds);
    const custMap = Object.fromEntries((custs || []).map((c) => [c.id, c.name]));
    const paxMap = Object.fromEntries((pax || []).map((p) => [p.id, custMap[p.customer_id] || `#${p.id}`]));
    const lines = pids.map((pid) => {
      const name = paxMap[Number(pid)] || `#${pid}`;
      const amt = Number(inv.passenger_amounts[pid]) || 0;
      return `• ${name}: ${fmtRupiah(amt)}`;
    });
    if (lines.length > 0) breakdownText = '\n\n📋 Breakdown per peserta:\n' + lines.join('\n');
  }

  if (inv.status === 'paid') {
    let summarySection = '';
    let nextSection = '';
    if (inv.trip_id && inv.passenger_id) {
      // Agregat KELUARGA: jumlahkan SEMUA peserta yg ditanggung invoice ini (bukan cuma pemesan).
      const memberIds = (inv.is_family_invoice && Array.isArray(inv.covers_passenger_ids) && inv.covers_passenger_ids.length)
        ? inv.covers_passenger_ids
        : [inv.passenger_id];
      let expectedTotal = 0, pokokPaid = 0, addonPaid = 0, tips = 0, cityTax = 0, flight = 0, baggage = 0, baseFee = 0, perlengkapan = 0, discount = 0, firstRoom = '';
      let visaPokokSum = 0, asuransiPokokSum = 0;
      let asrTipsLocalSum = 0, handlingPerlSum = 0, visaAsrSum = 0;
      let nextType = null, nextAmt = 0;
      for (const pid of memberIds) {
        const s = await getExpectedAndPaidForPassenger(supabase, inv.trip_id, pid);
        expectedTotal += Number(s.expectedTotal) || 0;
        pokokPaid += Number(s.pokokPaid) || 0;
        addonPaid += Number(s.addonPaid) || 0;
        tips += Number(s.tips) || 0;
        cityTax += Number(s.cityTax) || 0;
        flight += Number(s.flight) || 0;
        baggage += Number(s.baggage) || 0;
        baseFee += Number(s.baseFee) || 0;
        perlengkapan += Number(s.perlengkapan) || 0;
        visaPokokSum += Number(s.visaPokok) || 0;
        asuransiPokokSum += Number(s.asuransiPokok) || 0;
        asrTipsLocalSum += Number(s.asuransiTipsLocalGuide) || 0;
        handlingPerlSum += Number(s.handlingPerlengkapan) || 0;
        visaAsrSum += Number(s.visaAsuransi) || 0;
        discount += Number(s.discount) || 0;
        if (!firstRoom) firstRoom = s.roomType || '';
        if (s.nextMilestone) { if (!nextType) nextType = s.nextMilestone.type; if (s.nextMilestone.type === nextType) nextAmt += Number(s.nextMilestone.amount) || 0; }
      }
      const sisa = Math.max(expectedTotal - pokokPaid, 0);
      const roomType = memberIds.length > 1 ? `${memberIds.length} pax` : firstRoom;
      const nextMilestone = nextType ? { type: nextType, amount: nextAmt } : null;
      const paketShown = Math.max(expectedTotal + discount - tips - cityTax - flight - baggage - baseFee - perlengkapan - visaPokokSum - asuransiPokokSum - asrTipsLocalSum - handlingPerlSum - visaAsrSum, 0);

      if (expectedTotal > 0) {
        summarySection = `

━━━━━━━━━━━━━━━━━━━━━━
📊 *RINGKASAN PEMBAYARAN ANDA*
━━━━━━━━━━━━━━━━━━━━━━

💰 Total Tagihan Pokok: *${fmtRupiah(expectedTotal)}*
✅ Dibayar (pokok): *${fmtRupiah(pokokPaid)}*${addonPaid > 0 ? `\n➕ Pembayaran lain (visa/ongkir/optional): *${fmtRupiah(addonPaid)}*` : ''}`;

        if (sisa === 0) {
          summarySection += `

🎉 *PEMBAYARAN LUNAS!* 🎉
Semua tagihan trip ini sudah selesai. Terima kasih!`;
        } else {
          summarySection += `

⚠ *SISA PEMBAYARAN POKOK:*
🟡 *${fmtRupiah(sisa)}*`;

          if (nextMilestone) {
            nextSection = `

📅 *Payment Selanjutnya:*
${nextMilestone.type}: ${fmtRupiah(nextMilestone.amount)}`;
          }
        }
      }
    }

    return plainForBrand(`${greet(inv.customer_name)}

Berikut kami sampaikan konfirmasi pembayaran Anda 🙏

✅ *Pembayaran Sudah Diterima*

Trip: ${inv.trip_name}${inv.trip_kode ? ` (${inv.trip_kode})` : ''}
Receipt: *${inv.invoice_no}*
Pembayaran: *${inv.milestone}*${familyTag}
Tanggal: ${inv.paid_at ? new Date(inv.paid_at).toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }) : '—'}

📄 Bukti pembayaran (receipt) klik link di bawah ini:
${invoiceLink}

Terima kasih,
${companyName}`);
  }

  let invoiceBreakdownText = '';
  if (inv.trip_id && inv.passenger_id) {
    // Total KELUARGA: jumlahkan semua anggota yang ditanggung invoice ini
    const memberIds = (inv.is_family_invoice && Array.isArray(inv.covers_passenger_ids) && inv.covers_passenger_ids.length)
      ? inv.covers_passenger_ids
      : [inv.passenger_id];
    let roomSum = 0, tipsSum = 0, citySum = 0, expSum = 0, pokokPaidSum = 0, sisaSum = 0, addonSum = 0, discSum = 0, flightSum = 0, baggageSum = 0, baseSum = 0, perlengkapanSum = 0, firstRoom = '';
    let visaPokokSum2 = 0, asuransiPokokSum2 = 0;
    let asrTipsLocalSum2 = 0, handlingPerlSum2 = 0, visaAsrSum2 = 0;
    for (const pid of memberIds) {
      const s = await getExpectedAndPaidForPassenger(supabase, inv.trip_id, pid);
      roomSum += Number(s.roomPrice) || 0;
      tipsSum += Number(s.tips) || 0;
      citySum += Number(s.cityTax) || 0;
      expSum += Number(s.expectedTotal) || 0;
      pokokPaidSum += Number(s.pokokPaid) || 0;
      sisaSum += Number(s.sisa) || 0;
      addonSum += Number(s.addonPaid) || 0;
      discSum += Number(s.discount) || 0;
      flightSum += Number(s.flight) || 0;
      baggageSum += Number(s.baggage) || 0;
      baseSum += Number(s.baseFee) || 0;
      perlengkapanSum += Number(s.perlengkapan) || 0;
      visaPokokSum2 += Number(s.visaPokok) || 0;
      asuransiPokokSum2 += Number(s.asuransiPokok) || 0;
      asrTipsLocalSum2 += Number(s.asuransiTipsLocalGuide) || 0;
      handlingPerlSum2 += Number(s.handlingPerlengkapan) || 0;
      visaAsrSum2 += Number(s.visaAsuransi) || 0;
      if (!firstRoom) firstRoom = s.roomType || '';
    }
    if (expSum > 0) {
      const lbl = memberIds.length > 1 ? ` (${memberIds.length} pax)` : (firstRoom ? ` (${firstRoom})` : '');
      const paketSum = Math.max(expSum + discSum - tipsSum - citySum - flightSum - baggageSum - baseSum - perlengkapanSum - visaPokokSum2 - asuransiPokokSum2 - asrTipsLocalSum2 - handlingPerlSum2 - visaAsrSum2, 0);
      invoiceBreakdownText = `

━━━━━━━━━━━━━━━━━━━━━━
📋 *RINGKASAN TAGIHAN*
━━━━━━━━━━━━━━━━━━━━━━

💰 Total Paket (Pokok): *${fmtRupiah(expSum)}*
${pokokPaidSum > 0 ? `✅ Dibayar (pokok): *${fmtRupiah(pokokPaidSum)}*\n⚠ Sisa Pokok: *${fmtRupiah(sisaSum)}*` : ''}${addonSum > 0 ? `\n➕ Pembayaran lain (visa/ongkir/optional): *${fmtRupiah(addonSum)}*` : ''}`;
    }
  }

  return plainForBrand(`${greet(inv.customer_name)}

Berikut kami sampaikan invoice tagihan trip Anda 🙏

📄 *Invoice ${inv.invoice_no}*

Trip: ${inv.trip_name}${inv.trip_kode ? ` (${inv.trip_kode})` : ''}
Tagihan: *${inv.milestone}*${familyTag}${inv.due_date ? `\nDeadline: ${inv.due_date}` : ''}

📄 Detail invoice & cara pembayaran (nominal, bayar online, upload bukti) klik link di bawah ini:
${invoiceLink}

Setelah transfer, mohon upload bukti di link di atas atau balas pesan ini.

Terima kasih,
${companyName}`);
}

// ============================================================
// SEND INVOICE WA — R205 FIX: resolveCustomerPhone fallback chain
// ============================================================
export async function previewInvoiceWA(invoiceId) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }
  const { data: inv } = await supabase.from('invoices').select('*').eq('id', invoiceId).maybeSingle();
  if (!inv) return { error: 'Invoice tidak ditemukan' };
  const resolvedPhone = await resolveCustomerPhone(supabase, inv);
  let message = '';
  try { message = await buildWAMessage(supabase, inv); } catch (e) { return { error: 'Gagal render pesan: ' + (e?.message || 'unknown') }; }
  return {
    ok: true,
    message,
    phone: resolvedPhone ? normalizePhone(resolvedPhone) : null,
    customerName: inv.customer_name || '',
    invoiceNo: inv.invoice_no || '',
    isPaid: inv.status === 'paid',
    noPhone: !resolvedPhone,
  };
}

export async function sendInvoiceWA(invoiceId, opts = {}) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const { data: inv } = await supabase.from('invoices').select('*').eq('id', invoiceId).maybeSingle();
  if (!inv) return { error: 'Invoice tidak ditemukan' };

  // Invoice sudah LUNAS/PAID -> ini "tanda terima" (pembayaran diterima), bukan penagihan.
  // Kirim template KONFIRMASI (via sendPaymentReceivedWA), bukan template invoice.
  if (inv.status === 'paid' && inv.passenger_id && !opts.forceInvoiceTemplate) {
    try {
      const _rcpt = await sendPaymentReceivedWA(inv.passenger_id);
      if (_rcpt && !_rcpt.error) return _rcpt;
    } catch {}
  }

  // R205 NEW: Resolve phone dgn fallback chain (snapshot → customer → passenger.customer)
  const resolvedPhone = await resolveCustomerPhone(supabase, inv);
  if (!resolvedPhone) {
    return { error: 'Peserta belum punya no HP (cek customer profile)' };
  }

  // Update invoice.customer_phone supaya snapshot ke depan up-to-date
  if (!inv.customer_phone || inv.customer_phone !== resolvedPhone) {
    await supabase.from('invoices').update({ customer_phone: resolvedPhone }).eq('id', invoiceId);
    inv.customer_phone = resolvedPhone;
  }

  const message = await buildWAMessage(supabase, inv);
  const phone = normalizePhone(resolvedPhone);

  // Param template invoice_khasanah: {{1}}nama {{2}}pic {{3}}trip {{4}}noInvoice {{5}}tagihan {{6}}link
  let _picNameInv = '';
  try { _picNameInv = await getPicNameForTrip(supabase, inv.trip_id); } catch {}
  const _tripLabelInv = `${inv.trip_kode || ''} ${inv.trip_name || ''}`.trim();
  const _invLink = `${customerSiteUrlFor(getBrandCodeSafe())}/invoice/${inv.public_token}`;
  const invoiceParams = [(inv.customer_name ? 'Kak ' + inv.customer_name : 'Kak'), _picNameInv || '-', _tripLabelInv || '-', inv.invoice_no || '-', inv.milestone || '-', _invLink || '-'];

  // PIC dgn WA manual: jangan kirim, balikan template supaya di-copy manual.
  if (!opts.forceSend && await isPicWaManualForTrip(supabase, inv.trip_id)) {
    // WABA: template invoice dulu (bisa ke peserta belum chat), lalu teks (24h), lalu manual.
    const _tplInv = process.env.WABA_TPL_INVOICE_KHASANAH || 'invoice_khasanah';
    let _waba = await trySendWabaTemplateForTrip(supabase, inv.trip_id, phone, _tplInv, invoiceParams, { kind: 'waba_invoice' });
    if (!_waba?.ok) { const t = await trySendWabaForTrip(supabase, inv.trip_id, phone, message); if (t?.ok) _waba = t; }
    if (_waba?.ok) {
      await supabase.from('invoices')
        .update({ status: inv.status === 'paid' ? 'paid' : 'sent', sent_at: new Date().toISOString(), sent_via: 'waba' })
        .eq('id', invoiceId);
      revalidateAll(inv?.trip_id);
      return { ok: true, via: 'waba', wa_phone: phone };
    }
    if (opts.queueManual) {
      try {
        await supabase.from('wa_outbox').insert({
          brand: (() => { try { return currentBrandCode(); } catch { return null; } })(),
          context: 'finance', kind: opts.queueKind || 'manual_pending', status: 'pending',
          target_phone: phone, message, trip_id: inv.trip_id || null,
          reason: 'PIC kirim manual — nomor WA PIC belum tersambung',
        });
      } catch {}
    }
    await supabase.from('invoices')
      .update({ status: inv.status === 'paid' ? 'paid' : 'sent', sent_at: new Date().toISOString(), sent_via: 'manual' })
      .eq('id', invoiceId);
    revalidateAll(inv?.trip_id);
    return { ok: true, wa_manual: true, wa_message: message, wa_phone: phone, customer_name: inv.customer_name || '' };
  }

  // WABA (Api.co.id) utk PIC Khasanah yg punya nomor WABA — coba SEBELUM Fonnte.
  // No-op utk TEONE / PIC tanpa nomor WABA (apicoidConfig/getPicApicoidPhone -> null),
  // jadi alur lama (Fonnte) tak berubah utk mereka.
  {
    const _tplInv2 = process.env.WABA_TPL_INVOICE_KHASANAH || 'invoice_khasanah';
    let _waba2 = await trySendWabaTemplateForTrip(supabase, inv.trip_id, phone, _tplInv2, invoiceParams, { kind: 'waba_invoice' });
    if (!_waba2?.ok) { const t2 = await trySendWabaForTrip(supabase, inv.trip_id, phone, message); if (t2?.ok) _waba2 = t2; }
    if (_waba2?.ok) {
      await supabase.from('invoices')
        .update({ status: inv.status === 'paid' ? 'paid' : 'sent', sent_at: new Date().toISOString(), sent_via: 'waba' })
        .eq('id', invoiceId);
      revalidateAll(inv?.trip_id);
      return { ok: true, via: 'waba', wa_phone: phone };
    }
  }

  let _picTok = null;
  try { if (inv.trip_id) { const { data: _tr } = await supabase.from('trips').select('pic_email').eq('id', inv.trip_id).maybeSingle(); _picTok = await getPicFonnteTokenForTrip(_tr); } } catch {}
  const result = await sendFonnte(phone, message, _picTok);
  if (result?.error) return { error: result.error };

  await supabase.from('invoices')
    .update({ status: inv.status === 'paid' ? 'paid' : 'sent', sent_at: new Date().toISOString(), sent_via: 'whatsapp' })
    .eq('id', invoiceId);

  revalidateAll(inv?.trip_id);
  return { ok: true };
}

export async function uploadPaymentProof(token, formData) {
  // Pakai service role (bukan anon): customer publik tak bergantung pada policy anon.
  const supabase = createPublicClient();
  const { data: inv } = await supabase.from('invoices').select('id, status, amount, trip_id, is_allin').eq('public_token', token).maybeSingle();
  if (!inv) return { error: 'Invoice tidak ditemukan' };

  let amount = parseInt(formData.get('amount')) || inv.amount;

  // R229: peserta pilih "bayar semua sekaligus" di transfer manual → tandai invoice all-in
  // supaya saat di-approve tercatat Pelunasan + Visa + Asuransi (bukan cuma milestone invoice).
  if (String(formData.get('all_in') || '') === '1' && !inv.is_allin && inv.status !== 'paid') {
    try {
      const { invoiceAllInOutstanding } = await import('@/lib/shop/fulfillment');
      const _out = await invoiceAllInOutstanding(inv.id);
      const _allTotal = Number(_out?.total) || 0;
      if (_allTotal > 0) {
        await supabase.from('invoices').update({ is_allin: true, milestone: 'Pelunasan + Visa + Asuransi', amount: _allTotal }).eq('id', inv.id);
        if (!parseInt(formData.get('amount'))) amount = _allTotal;
      }
    } catch {}
  }
  const payment_method = formData.get('payment_method') || 'transfer';
  const payment_date = formData.get('payment_date') || new Date().toISOString().slice(0, 10);
  const note = formData.get('note') || null;
  const proof_url = formData.get('proof_url') || null;
  const proof_file_name = formData.get('proof_file_name') || null;

  const { error } = await supabase.from('invoice_payments').insert({
    invoice_id: inv.id, amount, payment_date, payment_method,
    proof_url, proof_file_name, note_from_customer: note, status: 'pending',
  });
  if (error) return { error: error.message };

  revalidateAll(inv?.trip_id);
  return { ok: true };
}

export async function approveInvoicePayment(paymentId) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const verified_by = user.user_metadata?.full_name || user.email || 'unknown';

  const { data: pay } = await supabase.from('invoice_payments').select('*, invoices(*)').eq('id', paymentId).maybeSingle();
  if (!pay) return { error: 'Payment record tidak ditemukan' };
  const inv = pay.invoices;
  if (!inv) return { error: 'Invoice tidak ditemukan' };

  const paidDate = approvedPaymentDate(pay.payment_date);
  {
    const conflict = inv.is_allin
      ? await recapConflict(supabase, allInTargets(await invoiceAllInOutstanding(inv.id)), { always: true })
      // Sudah ada payment lain yang diterima di invoice ini → yang ini pasti payment tambahan.
      : await recapConflict(supabase, invoiceTargets(inv, pay.amount), { always: await hasAcceptedPayment(supabase, inv.id, paymentId) });
    if (conflict) return { error: conflict };
  }

  if (inv.is_allin) {
    await supabase.from('invoice_payments').update({ status: 'verified', verified_by, verified_at: new Date().toISOString() }).eq('id', paymentId);
    await supabase.from('invoices').update({ status: 'paid', paid_at: paidDate, paid_by_check: verified_by }).eq('id', inv.id);
    try { await applyInvoiceAllInPaid(inv.id, pay.amount, 'Transfer', { paidDate }); } catch (e) {}
    revalidateAll(inv?.trip_id);
    return { ok: true, all_in: true };
  }

  await supabase.from('invoice_payments').update({ status: 'verified', verified_by, verified_at: new Date().toISOString() }).eq('id', paymentId);
  await supabase.from('invoices').update({ status: 'paid', paid_at: paidDate, paid_by_check: verified_by }).eq('id', inv.id);

  await syncInvoiceToMatrix(supabase, inv, pay.amount, { paidDate });

  // Template LENGKAP (detail + link invoice) bila pembayaran terkait peserta trip.
  {
    let _pid = inv.passenger_id || null;
    if (!_pid && inv.customer_id && inv.trip_id) {
      const { data: _p } = await supabase.from('trip_passengers').select('id').eq('customer_id', inv.customer_id).eq('trip_id', inv.trip_id).maybeSingle();
      _pid = _p?.id || null;
    }
    if (_pid) {
      // PIC dgn WA manual -> jangan auto-kirim, balikan template utk di-copy.
      if (await isPicWaManualForTrip(supabase, inv.trip_id)) {
        const _waba = await tryWabaApproval(_pid);
        if (_waba?.ok) { revalidateAll(inv?.trip_id); return { ok: true, via: 'waba' }; }
        let tpl = null;
        try { tpl = await sendPaymentReceivedWA(_pid, true); } catch {}
        revalidateAll(inv?.trip_id);
        return { ok: true, wa_manual: true, wa_message: tpl?.message || null, wa_phone: tpl?.phone || null, customer_name: tpl?.customerName || null };
      }
      let _f = { error: 'init' };
      try { _f = await sendPaymentReceivedWA(_pid); } catch (e) { _f = { error: e?.message || 'wa' }; }
      if (!_f?.error) { revalidateAll(inv?.trip_id); return { ok: true, full: true }; }
    }
  }

  // R205: Resolve phone dgn fallback chain
  const phoneForWA = await resolveCustomerPhone(supabase, inv);
  if (phoneForWA) {
    const updatedInv = { ...inv, status: 'paid', paid_at: paidDate, customer_phone: phoneForWA };
    const message = await buildWAMessage(supabase, updatedInv);
    let _picTok = null;
    try { if (inv.trip_id) { const { data: _tr } = await supabase.from('trips').select('pic_email').eq('id', inv.trip_id).maybeSingle(); _picTok = await getPicFonnteTokenForTrip(_tr); } } catch {}
    await sendFonnte(normalizePhone(phoneForWA), message, _picTok);
  }

  revalidateAll(inv?.trip_id);
  return { ok: true };
}

export async function rejectInvoicePayment(paymentId, reason) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const { data: pay } = await supabase.from('invoice_payments').select('invoices(trip_id)').eq('id', paymentId).maybeSingle();

  const { error } = await supabase.from('invoice_payments')
    .update({
      status: 'rejected', reject_reason: reason || 'Bukti tidak valid',
      verified_by: user.user_metadata?.full_name || user.email,
      verified_at: new Date().toISOString(),
    }).eq('id', paymentId);
  if (error) return { error: error.message };

  revalidateAll(pay?.invoices?.trip_id);
  return { ok: true };
}

// paymentDate = tanggal uang masuk yang diisi finance (kosong -> hari ini WIB).
export async function markInvoicePaidManual(invoiceId, paymentDate) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const verified_by = user.user_metadata?.full_name || user.email || 'unknown';

  const { data: inv } = await supabase.from('invoices').select('*').eq('id', invoiceId).maybeSingle();
  if (!inv) return { error: 'Invoice tidak ditemukan' };

  const _d = resolvePaymentDate(paymentDate);
  if (_d.error) return { error: _d.error };
  const paidDate = _d.date;
  // Buktinya sudah pernah di-approve: nominal & tanggalnya sudah tercatat, Mark LUNAS tinggal
  // menutup invoice. Kalau nominalnya beda (baru sebagian), jangan menimpa payment pertama.
  const alreadyRecorded = await hasAcceptedPayment(supabase, invoiceId);
  {
    const conflict = inv.is_allin
      ? await recapConflict(supabase, allInTargets(await invoiceAllInOutstanding(invoiceId)), { always: true })
      : await recapConflict(supabase, invoiceTargets(inv, inv.amount), { anyEra: alreadyRecorded });
    if (conflict) return { error: conflict };
  }

  if (inv.is_allin) {
    await supabase.from('invoices').update({ status: 'paid', paid_at: paidDate, paid_by_check: verified_by }).eq('id', invoiceId);
    try { await applyInvoiceAllInPaid(invoiceId, inv.amount, 'manual', { paidDate }); } catch (e) {}
    revalidateAll(inv?.trip_id);
    return { ok: true, all_in: true };
  }

  await supabase.from('invoice_payments').insert({
    invoice_id: invoiceId, amount: inv.amount,
    payment_date: paidDate,
    payment_method: 'manual_mark', status: 'verified',
    verified_by, verified_at: new Date().toISOString(),
    note_from_customer: 'Marked paid manually by ' + verified_by,
  });

  await supabase.from('invoices').update({ status: 'paid', paid_at: paidDate, paid_by_check: verified_by }).eq('id', invoiceId);

  await syncInvoiceToMatrix(supabase, inv, inv.amount, { paidDate, keepDates: alreadyRecorded });

  // Template LENGKAP (detail + link invoice) bila pembayaran terkait peserta trip.
  {
    let _pid = inv.passenger_id || null;
    if (!_pid && inv.customer_id && inv.trip_id) {
      const { data: _p } = await supabase.from('trip_passengers').select('id').eq('customer_id', inv.customer_id).eq('trip_id', inv.trip_id).maybeSingle();
      _pid = _p?.id || null;
    }
    if (_pid) {
      // PIC dgn WA manual -> jangan auto-kirim, balikan template utk di-copy.
      if (await isPicWaManualForTrip(supabase, inv.trip_id)) {
        const _waba = await tryWabaApproval(_pid);
        if (_waba?.ok) { revalidateAll(inv?.trip_id); return { ok: true, via: 'waba' }; }
        let tpl = null;
        try { tpl = await sendPaymentReceivedWA(_pid, true); } catch {}
        revalidateAll(inv?.trip_id);
        return { ok: true, wa_manual: true, wa_message: tpl?.message || null, wa_phone: tpl?.phone || null, customer_name: tpl?.customerName || null };
      }
      let _f = { error: 'init' };
      try { _f = await sendPaymentReceivedWA(_pid); } catch (e) { _f = { error: e?.message || 'wa' }; }
      if (!_f?.error) { revalidateAll(inv?.trip_id); return { ok: true, full: true }; }
    }
  }

  // R205: Resolve phone dgn fallback chain
  const phoneForWA = await resolveCustomerPhone(supabase, inv);
  if (phoneForWA) {
    const updatedInv = { ...inv, status: 'paid', paid_at: paidDate, customer_phone: phoneForWA };
    const message = await buildWAMessage(supabase, updatedInv);
    let _picTok = null;
    try { if (inv.trip_id) { const { data: _tr } = await supabase.from('trips').select('pic_email').eq('id', inv.trip_id).maybeSingle(); _picTok = await getPicFonnteTokenForTrip(_tr); } } catch {}
    await sendFonnte(normalizePhone(phoneForWA), message, _picTok);
  }

  revalidateAll(inv?.trip_id);
  return { ok: true };
}

export async function deleteInvoice(invoiceId) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const { data: invMeta } = await supabase.from('invoices').select('trip_id').eq('id', invoiceId).maybeSingle();
  const { error } = await supabase.from('invoices').delete().eq('id', invoiceId);
  if (error) return { error: error.message };

  revalidateAll(invMeta?.trip_id);
  return { ok: true };
}

export async function saveCompanySettings(formData) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const payload = {
    name: formData.get('company_name') || 'Traveling Eropa',
    company_address: formData.get('company_address') || null,
    company_phone: formData.get('company_phone') || null,
    company_email: formData.get('company_email') || null,
    company_npwp: formData.get('company_npwp') || null,
    logo_url: formData.get('company_logo_url') || null,
    bank_name: formData.get('bank_name') || 'BCA',
    bank_account_no: formData.get('bank_account_no') || null,
    bank_account_name: formData.get('bank_account_name') || null,
    invoice_footer_note: formData.get('invoice_footer_note') || null,
    updated_at: new Date().toISOString(),
  };

  const brandId = await getBrandId();
  const { error } = await supabase.from('brands').update(payload).eq('id', brandId);
  if (error) return { error: error.message };

  revalidatePath('/settings');
  revalidatePath('/invoices');
  return { ok: true };
}

export async function createInvoiceAsPaid(params) {
  const {
    trip_id, passenger_id, customer_id, milestone, amount, payment_date, description,
    family_group_id = null, covers_passenger_ids = null, is_family_invoice = false,
    passenger_amounts = null,
    // Dari approve DP: baris peserta sudah ditulis dgn tanggalnya masing-masing, jangan digeser.
    keep_payment_dates = false,
  } = params;

  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }
  if (!trip_id || !milestone || !amount) return { error: 'trip_id, milestone, amount wajib' };

  const invShape = {
    passenger_id, milestone,
    is_family_invoice: !!is_family_invoice,
    covers_passenger_ids: Array.isArray(covers_passenger_ids) ? covers_passenger_ids : [],
    passenger_amounts: passenger_amounts && typeof passenger_amounts === 'object' ? passenger_amounts : {},
  };
  let paidDate = approvedPaymentDate(payment_date);
  if (!keep_payment_dates) {
    const _d = resolvePaymentDate(payment_date);
    if (_d.error) return { error: _d.error };
    paidDate = _d.date;
    const conflict = await recapConflict(supabase, invoiceTargets(invShape, amount));
    if (conflict) return { error: conflict };
  }

  const [tripRes, custRes] = await Promise.all([
    supabase.from('trips').select('name, kode_trip').eq('id', trip_id).maybeSingle(),
    customer_id ? supabase.from('customers').select('name, phone, whatsapp, email').eq('id', customer_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);

  const trip = tripRes.data; const cust = custRes.data;
  const invoice_no = await generateInvoiceNo(supabase, trip_id);
  const token = genToken();
  const verified_by = user.user_metadata?.full_name || user.email || 'unknown';

  const payload = {
    invoice_no, trip_id,
    passenger_id: passenger_id || null,
    customer_id: customer_id || null,
    milestone, amount: Number(amount) || 0,
    status: 'paid',
    paid_at: paidDate,
    paid_by_check: verified_by,
    description: description || `Receipt ${milestone} — ${trip?.name || trip_id}`,
    public_token: token, created_by: verified_by,
    customer_name: cust?.name || null,
    customer_phone: cust?.phone || cust?.whatsapp || null, // R205: fallback ke whatsapp
    customer_email: cust?.email || null,
    trip_name: trip?.name || null, trip_kode: trip?.kode_trip || null,
    family_group_id: family_group_id || null,
    covers_passenger_ids: is_family_invoice && Array.isArray(covers_passenger_ids) ? covers_passenger_ids : [],
    is_family_invoice: !!is_family_invoice,
    passenger_amounts: passenger_amounts && typeof passenger_amounts === 'object' ? passenger_amounts : {},
  };

  let { data, error } = await supabase.from('invoices').insert(payload).select('id, invoice_no, public_token').single();

  if (error && /family_group_id|covers_passenger_ids|is_family_invoice|passenger_amounts/.test(error.message)) {
    const stripped = { ...payload };
    delete stripped.family_group_id;
    delete stripped.covers_passenger_ids;
    delete stripped.is_family_invoice;
    delete stripped.passenger_amounts;
    const retry = await supabase.from('invoices').insert(stripped).select('id, invoice_no, public_token').single();
    data = retry.data; error = retry.error;
  }
  // Retry kalau nomor invoice bentrok (unique invoice_no)
  let dupTries2 = 0;
  while (error && /invoice_no|duplicate key|23505/i.test(error.message || '') && dupTries2 < 5) {
    dupTries2++;
    payload.invoice_no = await generateInvoiceNo(supabase, trip_id, dupTries2);
    const r3 = await supabase.from('invoices').insert(payload).select('id, invoice_no, public_token').single();
    data = r3.data; error = r3.error;
  }
  if (error) return { error: error.message };

  await supabase.from('invoice_payments').insert({
    invoice_id: data.id, amount: Number(amount) || 0,
    payment_date: paidDate,
    payment_method: 'verified_manual', status: 'verified',
    verified_by, verified_at: new Date().toISOString(),
    note_from_customer: 'Receipt — sudah dibayar saat invoice digenerate',
  });

  await syncInvoiceToMatrix(supabase, { ...invShape, invoice_no: data.invoice_no }, Number(amount) || 0, {
    paidDate, keepDates: keep_payment_dates,
  });

  revalidateAll(trip_id);
  return { ok: true, invoice_id: data.id, invoice_no: data.invoice_no, token: data.public_token };
}

// ============================================================
// INVOICE MANUAL (di luar trip) — mis. Visa Only, Asuransi, dll.
// ============================================================
export async function createManualInvoice(formData) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  { const _g = await assertStaff(user, '/invoices'); if (_g.error) return { error: _g.error }; }

  const customer_name = (formData.get('customer_name') || '').toString().trim();
  const customer_phone = (formData.get('customer_phone') || '').toString().trim() || null;
  const customer_email = (formData.get('customer_email') || '').toString().trim() || null;
  const milestone = (formData.get('milestone') || '').toString().trim() || 'Tagihan';
  const description = (formData.get('description') || '').toString().trim() || null;
  const amount = parseInt(String(formData.get('amount') || '').replace(/\D/g, '')) || 0;
  const due_date = formData.get('due_date') || null;

  if (!customer_name) return { error: 'Nama wajib diisi' };
  if (amount <= 0) return { error: 'Jumlah harus lebih dari 0' };

  // Nomor invoice manual (trip_id null) — pakai nomor tertinggi + 1 (kebal terhadap invoice yg dihapus)
  const manPrefix = getBrandCodeSafe() === 'khasanah' ? 'KT' : 'TEONE';
  const { data: manRows } = await supabase.from('invoices').select('invoice_no').is('trip_id', null).like('invoice_no', `${manPrefix}-INV-%`);
  let maxMan = 0;
  for (const r of (manRows || [])) {
    const m = String(r.invoice_no || '').match(/(\d+)\s*$/);
    if (m) { const n = parseInt(m[1], 10); if (Number.isFinite(n) && n > maxMan) maxMan = n; }
  }
  let invoice_no = `${manPrefix}-INV-${String(maxMan + 1).padStart(4, '0')}`;
  const token = genToken();

  const payload = {
    invoice_no, trip_id: null, passenger_id: null, customer_id: null,
    milestone, amount, due_date: due_date || null, status: 'sent',
    description: description || milestone,
    public_token: token,
    created_by: user.user_metadata?.full_name || user.email || 'unknown',
    customer_name, customer_phone, customer_email,
    trip_name: null, trip_kode: null,
  };

  let { data, error } = await supabase.from('invoices').insert(payload).select('id, invoice_no, public_token').single();
  let mTries = 0;
  while (error && /invoice_no|duplicate key|23505/i.test(error.message || '') && mTries < 5) {
    mTries++;
    payload.invoice_no = `${manPrefix}-INV-${String(maxMan + 1 + mTries).padStart(4, '0')}`;
    const r = await supabase.from('invoices').insert(payload).select('id, invoice_no, public_token').single();
    data = r.data; error = r.error;
  }
  if (error) return { error: error.message };

  revalidatePath('/invoices');
  return { ok: true, invoice_id: data.id, invoice_no: data.invoice_no, token: data.public_token };
}
