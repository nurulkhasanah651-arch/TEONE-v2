'use server';

// Round 187: WA notifikasi ke peserta — Invoice link + Bukti Payment received
// Path: lib/actions/wa-payment-notif.js

import { revalidatePath } from 'next/cache';
import { brandServiceRoleKey, brandSupabaseUrl, currentBrandCode } from '@/lib/supabase/service-env';
import { customerSiteUrlFor } from '@/lib/brand-shared';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { sendFonnte, normalizePhone } from '@/lib/utils/fonnte';
import { apicoidConfig } from '@/lib/utils/waba-apicoid';
import { getPicFonnteTokenById, getPicNameForTrip, isPicWaManualForTrip } from '@/lib/auth/pic-scope';
import { calcPokokPaid, roomTypeToKey, visaPriceFor } from '@/lib/utils/price-breakdown';
import { getInvoiceBilling } from '@/lib/shop/invoice-bill';
import { plainForBrand } from '@/lib/utils/wa-plain';
import { metaConfig } from '@/lib/utils/waba-meta';
import { trySendWabaForTrip, trySendWabaTemplateForTrip } from '@/lib/utils/waba-send';

function brandCode() { let c = 'teone'; try { c = currentBrandCode(); } catch {} return c; }
function isKhasanah() { return brandCode() === 'khasanah'; }
// Label header & footer per brand (sebelumnya hardcode 'TEONE' walau di Khasanah)
function brandLabel() { return isKhasanah() ? 'KHASANAH TRAVEL' : 'TEONE'; }
function brandFooter() { return isKhasanah() ? '_Khasanah Travel_' : '_TEONE — Traveling Eropa_'; }

function salamWord() {
  return isKhasanah() ? "Assalamu'alaikum" : 'Hai';
}
function financeIntro(picName, isFirst) {
  const brand = isKhasanah() ? 'Khasanah Travel' : 'Traveling Eropa';
  // Sistem PIC: perkenalan sebagai PIC trip. Tanpa PIC -> tanpa perkenalan.
  if (!picName) return '';
  // Khasanah: selalu "Saya <nama>, PIC trip kamu di Khasanah Travel"
  if (isKhasanah()) return `Saya *${picName}*, PIC trip kamu di ${brand} \ud83d\ude4f`;
  return isFirst
    ? `Perkenalkan, saya *${picName}*, PIC trip kamu di ${brand} \ud83d\ude4f`
    : `Saya *${picName}*, PIC trip kamu \ud83d\ude4f`;
}


// Antrekan pesan yang TIDAK dikirim otomatis (PIC kirim manual), supaya tidak hilang.
// Dipakai alur otomatis: pembayaran online & reminder cron.
async function queueManualWA(supabase, { phone, message, kind, tripId, meta }) {
  try {
    await supabase.from('wa_outbox').insert({
      brand: brandCode(),
      context: 'finance',
      kind: kind || 'manual_pending',
      status: 'pending',
      target_phone: phone || null,
      message: message || null,
      trip_id: tripId || null,
      meta: meta || null, // { customer_name, payment_type, amount, method, paid_at }
      reason: 'PIC kirim manual — nomor WA PIC belum tersambung',
    });
  } catch {}
}

function getServiceClient() {
  const url = brandSupabaseUrl();
  const key = brandServiceRoleKey();
  if (!url || !key) return null;
  return createServiceClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function getAppUrl() {
  let code = 'teone'; try { code = currentBrandCode(); } catch {}
  return customerSiteUrlFor(code);
}

function fmtRp(n) {
  return 'Rp ' + Number(n || 0).toLocaleString('id-ID');
}

function roomKeyOf(rt) { return roomTypeToKey(rt) || String(rt || '').toLowerCase().replace(/[^a-z_]/g, ''); }

// SUMBER TUNGGAL angka invoice WA — rumus sisa = cicilan pokok − diskon − dibayar pokok.
// Pembayaran addon (visa/ongkir/optional) TIDAK mengurangi sisa pokok.
function invoiceNumbers(pax, breakdown, payments) {
  const bd = (breakdown && typeof breakdown === 'object') ? breakdown : {};
  const rk = roomKeyOf(pax.room_type);
  const roomPrice = Number(bd[rk] || bd[pax.room_type] || 0);
  // INFANT: tanpa biaya wajib. CHILD NO BED: tanpa tips & city tax (tiket+bagasi+base tetap).
  const _rt = String(pax.room_type || '').toLowerCase();
  const _isInfant = (pax.age_type === 'infant') || _rt.includes('infant');
  const _isChildNoBed = !_isInfant && ((pax.age_type === 'child_no_bed') || _rt.includes('child'));
  const tips = (_isInfant || _isChildNoBed) ? 0 : Number(bd.tips || bd.Tips || 0);
  const cityTax = (_isInfant || _isChildNoBed) ? 0 : Number(bd.city_tax || bd.cityTax || bd.CityTax || 0);
  const flight = _isInfant ? 0 : Number(bd.domestic_flight || 0);
  const baggage = _isInfant ? 0 : Number(bd.domestic_baggage || 0);
  const baseFee = _isInfant ? 0 : Number(bd.harga_jual_base || 0);
  const perlengkapan = _isInfant ? 0 : Number(bd.perlengkapan || 0); // biaya WAJIB (spt tips/city tax)
  const discount = Number(pax.discount_amount || 0);
  let pokokGross = Number(pax.price_paid || 0);
  if (pokokGross <= 0) pokokGross = roomPrice + tips + cityTax + flight + baggage + baseFee + perlengkapan; // fallback kalau Harga Bayar belum diisi
  const pokokNet = Math.max(pokokGross - discount, 0);
  const totalBayar = (payments || []).reduce((s, p) => s + Number(p.amount || 0), 0);
  const pokokPaid = calcPokokPaid(payments || []);
  const addonPaid = Math.max(totalBayar - pokokPaid, 0);
  const sisa = Math.max(pokokNet - pokokPaid, 0);
  return { roomPrice, tips, cityTax, flight, baggage, baseFee, perlengkapan, discount, pokokGross, pokokNet, pokokPaid, addonPaid, sisa, totalBayar };
}
function detailPaketLines(n) {
  const L = [];
  // Paket = pokok (harga jual) - komponen lain, supaya baris menjumlah ke total
  const paket = Math.max((Number(n.pokokGross)||0) - (Number(n.tips)||0) - (Number(n.cityTax)||0) - (Number(n.flight)||0) - (Number(n.baggage)||0) - (Number(n.baseFee)||0) - (Number(n.perlengkapan)||0), 0);
  if (paket > 0) L.push(`   • Paket kamar: ${fmtRp(paket)}`);
  if (n.baseFee > 0) L.push(`   • Harga Dasar: ${fmtRp(n.baseFee)}`);
  if (n.flight > 0) L.push(`   • Tiket Pesawat Domestik: ${fmtRp(n.flight)}`);
  if (n.baggage > 0) L.push(`   • Bagasi Domestik: ${fmtRp(n.baggage)}`);
  if (n.tips > 0) L.push(`   • Tipping & Service: ${fmtRp(n.tips)}`);
  if (n.cityTax > 0) L.push(`   • City Tax: ${fmtRp(n.cityTax)}`);
  if (n.perlengkapan > 0) L.push(`   • Perlengkapan: ${fmtRp(n.perlengkapan)}`);
  return L;
}

// ============ Kirim Invoice ke WA peserta ============
export async function sendInvoiceWA(passengerId, previewOnly = false, opts = {}) {
  const authClient = createClient();
  const { data: { user } } = await authClient.auth.getUser();
  if (!user) return { error: 'Not authenticated' };

  const supabase = getServiceClient() || authClient;

  try {
    const { data: pax } = await supabase
      .from('trip_passengers')
      .select('id, trip_id, customer_id, price_paid, room_type, discount_amount, age_type')
      .eq('id', passengerId)
      .maybeSingle();
    if (!pax) return { error: 'Peserta gak ditemukan' };

    const [{ data: customer }, { data: trip }, { data: invoices }] = await Promise.all([
      supabase.from('customers').select('name, phone, whatsapp').eq('id', pax.customer_id).maybeSingle(),
      supabase.from('trips').select('kode_trip, name, departure, price_breakdown').eq('id', pax.trip_id).maybeSingle(),
      supabase.from('invoices').select('*').eq('passenger_id', pax.id).order('created_at', { ascending: false }),
    ]);

    if (!customer) return { error: 'Customer info gak ditemukan' };
    const phone = customer.whatsapp || customer.phone;
    if (!phone) return { error: `Peserta "${customer.name}" gak punya nomor HP/WA` };

    if (!invoices || invoices.length === 0) {
      return { error: `Peserta "${customer.name}" belum ada invoice — buat invoice dulu` };
    }

    // Ambil invoice terbaru yg belum dibayar (kalau ada), kalau gak ada ambil yg paling baru
    const unpaidInvoice = invoices.find(i => !i.paid_at);
    const targetInvoice = unpaidInvoice || invoices[0];

    const appUrl = getAppUrl().replace(/\/$/, '');
    const invoiceLink = `${appUrl}/invoice/${targetInvoice.public_token}`;

    const { data: payments } = await supabase
      .from('participant_payments')
      .select('amount, type')
      .eq('passenger_id', pax.id);
    let fn = invoiceNumbers(pax, trip?.price_breakdown, payments);
    if (targetInvoice?.is_family_invoice) {
      try {
        const bill = await getInvoiceBilling(supabase, targetInvoice);
        const sum = (k) => bill.members.reduce((t, m) => t + (m[k] || 0), 0);
        fn = {
          roomPrice: sum('roomPrice'), tips: sum('tips'), cityTax: sum('cityTax'),
          flight: sum('flight'), baggage: sum('baggage'), baseFee: sum('baseFee'), perlengkapan: sum('perlengkapan'),
          pokokGross: bill.expectedTotal + bill.discount, pokokNet: bill.expectedTotal, discount: bill.discount,
          pokokPaid: bill.pokokPaid, addonPaid: bill.addonPaid, sisa: bill.sisa, count: bill.count,
        };
      } catch {}
    }
    const n = fn;
    const famNote = (fn.count && fn.count > 1) ? ` (untuk ${fn.count} peserta keluarga)` : '';
    const _picNameInv = await getPicNameForTrip(supabase, pax.trip_id);

    const message = plainForBrand([
      `📋 *INVOICE PEMBAYARAN — ${brandLabel()}*`,
      ``,
      `${salamWord()} *${customer.name}*,`,
      financeIntro(_picNameInv, !(payments && payments.length)),
      `Berikut invoice trip kamu:`,
      ``,
      `🎫 Trip: *${trip?.kode_trip || ''} ${trip?.name || ''}*`.trim(),
      `🧾 No Invoice: *${targetInvoice?.invoice_no || '-'}*`,
      `💳 Pembayaran: *${targetInvoice?.milestone || '-'}*`,
      ...(targetInvoice?.due_date ? [`📅 Deadline: *${new Date(targetInvoice.due_date).toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' })}*`] : []),
      ``,
      `Detail invoice & cara pembayaran (nominal, bayar online, upload bukti transfer) klik link di bawah ini 👇`,
      `🔗 ${invoiceLink}`,
      ``,
      `Status pembayaran online otomatis ter-update. Atau konfirmasi manual dengan membalas pesan ini + bukti transfer.`,
      ``,
      `Terima kasih 🙏`,
      brandFooter(),
    ].join('\n'));

    // Param template invoice_khasanah: {{1}}nama {{2}}pic {{3}}trip {{4}}noInvoice {{5}}tagihan {{6}}link
    const _tripLabelInv = `${trip?.kode_trip || ''} ${trip?.name || ''}`.trim();
    const invoiceParams = [(customer.name ? 'Kak ' + customer.name : 'Kak'), _picNameInv || '-', _tripLabelInv || '-', targetInvoice?.invoice_no || '-', targetInvoice?.milestone || '-', invoiceLink || '-'];

    if (previewOnly) return { ok: true, preview: true, message, phone: normalizePhone(phone), customerName: customer.name };
    // WABA (Api.co.id) SELALU dicoba dulu utk PIC Khasanah bernomor. No-op TEONE -> lanjut ke bawah.
    {
      const _tplInv = process.env.WABA_TPL_INVOICE_KHASANAH || 'invoice_khasanah';
      let _waba = await trySendWabaTemplateForTrip(supabase, pax.trip_id, phone, _tplInv, invoiceParams, { kind: 'waba_invoice' });
      if (!_waba?.ok) { const t = await trySendWabaForTrip(supabase, pax.trip_id, phone, message); if (t?.ok) _waba = t; }
      if (_waba?.ok) {
        revalidatePath(`/finance/payments/${pax.trip_id}`);
        return { ok: true, target: normalizePhone(phone), via: 'waba', link: invoiceLink };
      }
    }
    // URUTAN: WABA (di atas) → Fonnte → manual.
    const _picTok = await getPicFonnteTokenById(supabase, pax.trip_id);
    if (_picTok) {
      const result = await sendFonnte(phone, message, { context: 'finance', token: _picTok });
      if (!result.error) { revalidatePath(`/finance/payments/${pax.trip_id}`); return { ok: true, target: normalizePhone(phone), link: invoiceLink, via: 'fonnte' }; }
    }
    if (!opts.forceSend) {
      if (opts.queueManual) await queueManualWA(supabase, { phone: normalizePhone(phone), message, kind: opts.queueKind, tripId: pax.trip_id, meta: opts.meta || null });
      return { ok: true, wa_manual: true, wa_message: message, wa_phone: normalizePhone(phone), customer_name: customer.name };
    }
    return { error: 'WA gagal terkirim (WABA & Fonnte)' };
  } catch (e) {
    return { error: 'Error: ' + (e?.message || 'unknown') };
  }
}

// ============ WABA resmi (Api.co.id) — coba kirim otomatis utk PIC bernomor WABA ============
// Balikan { ok:true } kalau terkirim via WABA, { ok:false } kalau gagal, atau null
// kalau WABA tidak aktif / bukan PIC pemilik nomor (mis. bukan Anis).
export async function tryWabaApproval(passengerId) {
  try {
    if ((!metaConfig() && !apicoidConfig()) || !passengerId) return null; // fallback manual/Fonnte kalau WABA (Api.co.id/Meta) tak aktif
    const supabase = getServiceClient() || createClient();
    const { data: pax } = await supabase.from('trip_passengers').select('trip_id').eq('id', passengerId).maybeSingle();
    if (!pax) return null;
    // Ambil nomor + parameter template konfirmasi.
    const preview = await sendPaymentReceivedWA(passengerId, true);
    if (!preview?.phone || !preview?.wabaParams) return null;
    const tplName = process.env.WABA_TPL_KHASANAH || 'konfirmasi_payment_khasanah';
    // Kirim TEMPLATE dulu (bisa ke peserta yang belum chat). Kalau gagal -> teks
    // (kalau sudah dalam 24 jam window). Kalau dua-duanya gagal -> null (manual).
    let r = await trySendWabaTemplateForTrip(supabase, pax.trip_id, preview.phone, tplName, preview.wabaParams, { kind: 'waba_approval' });
    if (!r?.ok && preview.message) {
      const t = await trySendWabaForTrip(supabase, pax.trip_id, preview.phone, preview.message);
      if (t?.ok) r = t;
    }
    if (r?.ok) return { ok: true, phone: preview.phone, customer_name: preview.customerName };
    return r;
  } catch (e) {
    console.error('[tryWabaApproval]', e?.message);
    return null;
  }
}

// Nominal 1 transfer. Family: bagian semua anggota dicatat dalam satu insert, jadi waktunya sama.
async function transferTotal(supabase, inv, last) {
  const own = Number(last.amount) || 0;
  const ids = inv?.is_family_invoice && Array.isArray(inv.covers_passenger_ids) ? inv.covers_passenger_ids : [];
  if (ids.length < 2 || !last.created_at) return own;
  const { data } = await supabase.from('participant_payments').select('amount')
    .in('passenger_id', ids).eq('type', last.type).eq('created_at', last.created_at);
  return (data || []).reduce((s, p) => s + (Number(p.amount) || 0), 0) || own;
}

// ============ Kirim Bukti Payment Received ke WA peserta ============
export async function sendPaymentReceivedWA(passengerId, previewOnly = false, opts = {}) {
  const authClient = createClient();
  const { data: { user } } = await authClient.auth.getUser();
  if (!user && !opts.system) return { error: 'Not authenticated' };

  const supabase = getServiceClient() || authClient;

  try {
    const { data: pax } = await supabase
      .from('trip_passengers')
      .select('id, trip_id, customer_id, price_paid, room_type, discount_amount, age_type, include_visa, visa_ready, include_asuransi, include_evisa, visa_type')
      .eq('id', passengerId)
      .maybeSingle();
    if (!pax) return { error: 'Peserta gak ditemukan' };

    const [{ data: customer }, { data: trip }, { data: payments }, { data: invoices }] = await Promise.all([
      supabase.from('customers').select('name, phone, whatsapp').eq('id', pax.customer_id).maybeSingle(),
      supabase.from('trips').select('kode_trip, name, departure, price_breakdown').eq('id', pax.trip_id).maybeSingle(),
      supabase.from('participant_payments').select('amount, type, paid_at, created_at').eq('passenger_id', pax.id).order('created_at', { ascending: false }),
      supabase.from('invoices').select('*').eq('passenger_id', pax.id).order('created_at', { ascending: false }),
    ]);

    if (!customer) return { error: 'Customer info gak ditemukan' };
    const phone = customer.whatsapp || customer.phone;
    if (!phone) return { error: `Peserta "${customer.name}" gak punya nomor HP/WA` };

    if (!payments || payments.length === 0) {
      return { error: `Peserta "${customer.name}" belum ada catatan pembayaran` };
    }

    const n = invoiceNumbers(pax, trip?.price_breakdown, payments);
    const lastPayment = payments[0];

    // Breakdown semua pembayaran
    const paymentBreakdown = payments.map((p, idx) => {
      const date = p.paid_at || p.created_at;
      const dateStr = date ? new Date(date).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }) : '-';
      return `   ${idx + 1}. ${p.type || 'Bayar'} — ${fmtRp(p.amount)} (${dateStr})`;
    }).join('\n');

    const appUrl = getAppUrl().replace(/\/$/, '');
    // Invoice yg di-link menentukan NOMINAL yg ditulis (_payAmount di bawah), jadi
    // harus invoice utk pembayaran INI — bukan sekadar yg terbaru. Kalau asal ambil
    // yg terbaru: peserta bayar P1 sementara invoice P1 belum dibuat -> kepilih
    // invoice DP -> pesan menulis "P1: <nominal DP>".
    // Urutan: milestone cocok persis -> cocok sebagian TAPI hanya bila tunggal
    // (>1 kandidat = ambigu, lebih baik jangan menebak) -> terbaru.
    const _pickByMilestone = (list, type) => {
      const t = String(type || '').trim().toLowerCase();
      if (!t || !Array.isArray(list) || !list.length) return null;
      const norm = (x) => String(x?.milestone || '').trim().toLowerCase();
      const exact = list.filter((x) => norm(x) === t);
      if (exact.length) return exact[0]; // list sudah urut created_at desc
      const partial = list.filter((x) => { const m = norm(x); return m && (m.includes(t) || t.includes(m)); });
      return partial.length === 1 ? partial[0] : null;
    };

    // Fallback: peserta tanpa invoice sendiri bisa tercakup di invoice KELUARGA.
    let _all = Array.isArray(invoices) ? [...invoices] : [];
    if (!_all.length) {
      try {
        const { data: famInv } = await supabase.from('invoices')
          .select('*')
          .eq('trip_id', pax.trip_id)
          .contains('covers_passenger_ids', JSON.stringify([pax.id]))
          .order('created_at', { ascending: false });
        if (famInv && famInv.length) _all = famInv;
      } catch {}
    }

    // DUA peran, sengaja dipisah:
    // _payInv  -> sumber NOMINAL. Hanya boleh invoice utk pembayaran INI. Kalau tak
    //             ada yg cocok, biarkan null: lebih baik jatuh ke nominal pembayaran
    //             asli drpd menulis angka invoice lain (dulu: bayar P1 -> kepilih
    //             invoice DP -> pesan menulis "P1: <nominal DP>").
    // _linkInv -> sumber LINK. Boleh invoice mana pun (peserta tetap terbantu
    //             melihat tagihannya), jadi link tak ikut hilang saat milestone
    //             belum punya invoice.
    const _payInv = _pickByMilestone(_all, lastPayment.type);
    const _linkInv = _payInv || _all[0] || null;
    const _invRow = _linkInv;
    const invoiceLink = _linkInv ? `${appUrl}/invoice/${_linkInv.public_token}` : null;

    // === TOTAL BIAYA (bukan cuma nominal DP) — supaya WA jadi tanda terima utuh. ===
    // Family: pakai getInvoiceBilling atas invoice keluarga (total semua anggota).
    // Individual / tanpa invoice: hitung dari peserta ini (pokok + visa + asuransi yg di-include).
    const _bd = trip?.price_breakdown || {};
    let totalBiaya = 0, sudahBayar = 0;
    let famPax = 1;
    if (_invRow && _invRow.is_family_invoice) {
      try {
        const bill = await getInvoiceBilling(supabase, _invRow);
        totalBiaya = (Number(bill.expectedTotal) || 0) + (Number(bill.visaExpected) || 0) + (Number(bill.asuransiExpected) || 0) + (Number(bill.evisaExpected) || 0);
        sudahBayar = Number(bill.totalPaid) || 0;
        famPax = Number(bill.count) || 1;
      } catch { /* fallback di bawah */ }
    }
    if (!(totalBiaya > 0)) {
      const _visaExp = (pax.include_visa && !pax.visa_ready) ? visaPriceFor(_bd, pax.visa_type) : 0;
      const _asrExp = pax.include_asuransi ? (Number(_bd.asuransi) || 0) : 0;
      const _evisaExp = pax.include_evisa ? (Number(_bd.visa_evisa) || 0) : 0;
      totalBiaya = (Number(n.pokokNet) || 0) + _visaExp + _asrExp + _evisaExp;
      sudahBayar = Number(n.totalBayar) || 0;
      famPax = 1;
    }
    const sisaBiaya = Math.max(totalBiaya - sudahBayar, 0);
    const isLunas = totalBiaya > 0 && sisaBiaya <= 0;

    const _payType = lastPayment.type || 'Bayar';
    // Nominal dari invoice utk pembayaran INI (family = total semua anggota, bukan 1 org).
    // Sengaja _payInv, BUKAN _invRow: invoice yg di-link boleh beda milestone.
    // KECUALI milestone ini dibayar bertahap: tulis nominal transfer INI, bukan nominal invoice penuh.
    const _bertahap = _payInv?.status === 'partial' || payments.filter((p) => p.type === lastPayment.type).length > 1;
    const _payAmount = _bertahap
      ? await transferTotal(supabase, _payInv, lastPayment)
      : (_payInv && Number(_payInv.amount) > 0) ? Number(_payInv.amount) : (Number(lastPayment.amount) || 0);
    const _picName = await getPicNameForTrip(supabase, pax.trip_id);

    // Khasanah: "Assalamu'alaikum <nama>, saya <PIC>, PIC trip kamu di Khasanah Travel.
    //            Berikut konfirmasi pembayaran <DP> kamu" + trip + nominal + link.
    // Format sama utk kedua brand: konfirmasi dari PIC + nominal + link tanda terima.
    // Yg beda hanya salam (Assalamu'alaikum / Hai) dan label brand.
    const _header = isLunas
      ? `✅ *PEMBAYARAN LUNAS — ${brandLabel()}*`
      : `✅ *KONFIRMASI PEMBAYARAN ${String(_payType).toUpperCase()} — ${brandLabel()}*`;

    const _bodyLine = isLunas
      ? `Pembayaran trip kamu sudah *LUNAS* 🎉`
      : `Berikut konfirmasi pembayaran *${_payType}* kamu:`;

    const message = plainForBrand([
      _header,
      ``,
      `${salamWord()} *${customer.name}*,`,
      financeIntro(_picName, /dp/i.test(String(_payType))),
      _bodyLine,
      ``,
      `🎫 Trip: *${trip?.kode_trip || ''} ${trip?.name || ''}*`.trim(),
      `💳 ${_payType}: *${fmtRp(_payAmount)}*`,
      ``,
      invoiceLink ? `Bukti pembayaran (tanda terima resmi) klik link di bawah ini 👇\n🔗 ${invoiceLink}\n` : '',
      `Terima kasih atas pembayarannya 🙏`,
      brandFooter(),
    ].filter(Boolean).join('\n'));

    // Parameter utk template WABA (konfirmasi_payment_khasanah): {{1}}nama {{2}}pic
    // {{3}}jenis {{4}}trip {{5}}nominal(tanpa Rp) {{6}}link
    const _tripLabelW = `${trip?.kode_trip || ''} ${trip?.name || ''}`.trim();
    const _amountW = String(fmtRp(_payAmount)).replace(/^Rp\s*/, '');
    const wabaParams = [(customer.name ? 'Kak ' + customer.name : 'Kak'), _picName || '-', _payType || 'Pembayaran', _tripLabelW || '-', _amountW || '-', invoiceLink || '-'];

    if (previewOnly) return { ok: true, preview: true, message, phone: normalizePhone(phone), customerName: customer.name, wabaParams };
    // WABA (Api.co.id) SELALU dicoba dulu: template konfirmasi -> teks -> baru manual/Fonnte.
    {
      const _tplK = process.env.WABA_TPL_KHASANAH || 'konfirmasi_payment_khasanah';
      let _waba = await trySendWabaTemplateForTrip(supabase, pax.trip_id, phone, _tplK, wabaParams, { kind: 'waba_approval' });
      if (!_waba?.ok) { const t = await trySendWabaForTrip(supabase, pax.trip_id, phone, message); if (t?.ok) _waba = t; }
      if (_waba?.ok) {
        try { if (_invRow?.id) await supabase.from('invoices').update({ wa_sent: true }).eq('id', _invRow.id); } catch {}
        revalidatePath(`/finance/payments/${pax.trip_id}`);
        return { ok: true, target: normalizePhone(phone), via: 'waba' };
      }
    }
    // URUTAN: WABA (di atas) → Fonnte → manual. Coba Fonnte dulu; kalau gagal/PIC tak
    // punya token, baru masuk antrean manual (kecuali forceSend).
    const _picTok = await getPicFonnteTokenById(supabase, pax.trip_id);
    if (_picTok) {
      const result = await sendFonnte(phone, message, { context: 'finance', token: _picTok });
      if (!result.error) { revalidatePath(`/finance/payments/${pax.trip_id}`); return { ok: true, target: normalizePhone(phone), lunas: isLunas, via: 'fonnte' }; }
    }
    if (!opts.forceSend) {
      if (opts.queueManual) await queueManualWA(supabase, { phone: normalizePhone(phone), message, kind: opts.queueKind, tripId: pax.trip_id, meta: opts.meta || null });
      return { ok: true, wa_manual: true, wa_message: message, wa_phone: normalizePhone(phone), customer_name: customer.name };
    }
    return { error: 'WA gagal terkirim (WABA & Fonnte)' };
  } catch (e) {
    return { error: 'Error: ' + (e?.message || 'unknown') };
  }
}

// ============ Bulk: Kirim invoice ke semua peserta yg belum lunas ============
export async function bulkSendInvoiceWA(tripId) {
  const authClient = createClient();
  const { data: { user } } = await authClient.auth.getUser();
  if (!user) return { error: 'Not authenticated' };

  const supabase = getServiceClient() || authClient;

  try {
    const { data: paxList } = await supabase
      .from('trip_passengers')
      .select('id, price_paid, discount_amount')
      .eq('trip_id', tripId);

    if (!paxList || paxList.length === 0) {
      return { ok: true, sent: 0, message: 'Tidak ada peserta' };
    }

    // Filter peserta yg masih ada sisa (belum lunas)
    let sent = 0, failed = 0, skipped = 0, manual = 0, errors = [];
    for (const p of paxList) {
      try {
        const { data: pays } = await supabase
          .from('participant_payments').select('amount, type').eq('passenger_id', p.id);
        const pokokPaid = calcPokokPaid(pays || []);
        const pokokNet = Math.max(Number(p.price_paid || 0) - Number(p.discount_amount || 0), 0);
        const sisa = pokokNet - pokokPaid;   // pokok − diskon − dibayar pokok
        if (sisa <= 0) { skipped++; continue; }

        const r = await sendInvoiceWA(p.id);
        if (r.error) { failed++; errors.push(`#${p.id}: ${r.error}`); }
        else if (r.wa_manual) { manual++; }
        else sent++;
      } catch (e) {
        failed++;
        errors.push(`#${p.id}: ${e?.message || 'unknown'}`);
      }
    }

    revalidatePath(`/finance/payments/${tripId}`);
    return {
      ok: true, sent, failed, skipped, manual, total: paxList.length, errors,
      message: `📨 ${sent} invoice terkirim · ${skipped} sudah lunas (skip)${manual > 0 ? ` · ${manual} PIC kirim manual (tidak dikirim)` : ''}${failed > 0 ? ` · ${failed} gagal` : ''}`,
    };
  } catch (e) {
    return { error: 'Error: ' + (e?.message || 'unknown') };
  }
}
