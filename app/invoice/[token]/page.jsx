// Round 110: Invoice page — SELALU tampil Total Dibayar + Sisa Tagihan
// Fix: roomTypeToKey smart mapping (Twin→double, dll)
// Fix: section "Sudah Dibayar + Sisa" SELALU tampil walaupun breakdown kosong

import SignedFileLink from '@/components/common/SignedFileLink';
import { signProof } from '@/lib/utils/proof-sign';
import CopyRekButton from '@/components/invoice/CopyRekButton';
import { normalizeBankAccounts } from '@/lib/shop/data';
import { notFound } from 'next/navigation';
import { createPublicClient as createClient } from '@/lib/supabase/server';
import { getExpectedAndPaidForPassenger } from '@/lib/actions/invoices';
import { getInvoiceBilling } from '@/lib/shop/invoice-bill';
import { partialReasonLabel } from '@/lib/utils/partial-refund';
import { invoiceAllInOutstanding } from '@/lib/shop/fulfillment';
import { getTourAddonTemplatesPublic } from '@/lib/shop/data';
import { detectTourAddon, isInfantRoom } from '@/lib/utils/umroh-plus';

export const dynamic = 'force-dynamic';
// Paksa SEMUA fetch di halaman invoice (termasuk fetch trip di getExpectedAndPaidForPassenger)
// bypass Data Cache. Tanpa ini, breakdown trip bisa terbaca dari cache lama (mis. sebelum harga
// kamar diisi) → harga kamar hilang di invoice walau master sudah benar.
export const fetchCache = 'force-no-store';
export const revalidate = 0;

function fmtRupiah(n) { return 'Rp ' + (Number(n) || 0).toLocaleString('id-ID'); }
function fmtDate(s) {
  if (!s) return '—';
  try { return new Date(s).toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }); }
  catch { return s; }
}

// Smart mapping room_type → breakdown key (dari lib/utils/price-breakdown.js)
function roomTypeToKey(roomType) {
  if (!roomType) return null;
  const t = String(roomType).toLowerCase().trim();
  if (t.includes('quad')) return 'quad';
  if (t.includes('triple')) return 'triple';
  if (t.includes('double') || t.includes('twin')) return 'double';
  if (t.includes('single')) return 'single';
  if (t.includes('family')) return 'family';
  if (t.includes('child')) return 'child_no_bed';
  if (t.includes('infant')) return 'infant';
  return null;
}

// 'double' -> 'Double Room', 'child no bed' -> 'Child no Bed', 'land tour quad' -> 'Land Tour Quad'
function labelKamar(rt) {
  const t = String(rt || '').trim();
  if (!t) return 'Room';
  const l = t.toLowerCase();
  if (l.includes('infant')) return 'Infant';
  if (l.includes('child')) return 'Child no Bed';
  const kapital = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());
  if (l.includes('land')) return kapital(l);
  if (/^(single|double|twin|triple|quad|family)$/.test(l)) return kapital(l) + ' Room';
  return kapital(l);
}

const STATUS_BADGE = {
  draft: { label: 'Draft', color: 'bg-slate-200 text-slate-700' },
  sent: { label: 'Belum Dibayar', color: 'bg-amber-100 text-amber-800' },
  paid: { label: '✅ LUNAS', color: 'bg-green-100 text-green-800' },
  overdue: { label: '⚠ Overdue', color: 'bg-red-100 text-red-800' },
  cancelled: { label: 'Cancelled', color: 'bg-slate-100 text-slate-500' },
};

async function loadClientComponents() {
  const result = { PaymentProofForm: null, PrintInvoiceButton: null, InvoicePayOnlineButton: null, errors: [] };
  try {
    const mod = await import('@/components/invoice/PaymentProofForm');
    result.PaymentProofForm = mod.default;
  } catch (e) { result.errors.push(`PaymentProofForm: ${e.message}`); }
  try {
    const mod = await import('@/components/invoice/InvoicePayOnlineButton');
    result.InvoicePayOnlineButton = mod.default;
  } catch (e) { result.errors.push(`InvoicePayOnlineButton: ${e.message}`); }
  try {
    const mod = await import('@/components/invoice/PrintInvoiceButton');
    result.PrintInvoiceButton = mod.default;
  } catch (e) { result.errors.push(`PrintInvoiceButton: ${e.message}`); }
  return result;
}

export default async function PublicInvoicePage({ params }) {
  const errors = [];
  let token = '';
  try {
    const p = await Promise.resolve(params);
    token = p?.token || '';
  } catch (e) { errors.push(`params: ${e.message}`); }

  if (!token) return <ErrorBox title="Token kosong" errors={['Tidak ada token di URL']} />;

  let supabase;
  try { supabase = createClient(); }
  catch (e) { return <ErrorBox title="DB init gagal" errors={[e.message]} />; }

  // Fetch invoice
  let inv = null;
  try {
    const { data, error } = await supabase
      .from('invoices').select('*').eq('public_token', token).maybeSingle();
    if (error) errors.push(`invoice: ${error.message}`);
    inv = data;
  } catch (e) { errors.push(`invoice fetch: ${e.message}`); }

  if (!inv) return <ErrorBox title="Invoice tidak ditemukan" errors={[`Token: ${token}`, ...errors]} />;

  // Self-heal: invoice belum lunas tapi sudah settle di Midtrans (webhook telat/terlewat) → proses lalu muat ulang.
  if (inv.status !== 'paid' && !inv.paid_at && inv.midtrans_order_id) {
    try {
      const { headers } = await import('next/headers');
      const { resolveBrandCode } = await import('@/lib/brand-shared');
      let _brand = 'teone';
      try { const h = headers(); _brand = h.get('x-brand') || resolveBrandCode({ host: h.get('host') }) || 'teone'; } catch {}
      const { reconcileInvoiceOnline } = await import('@/lib/shop/fulfillment');
      const healed = await reconcileInvoiceOnline(_brand, inv);
      if (healed) {
        const { data: fresh } = await supabase.from('invoices').select('*').eq('public_token', token).maybeSingle();
        if (fresh) inv = fresh;
      }
    } catch {}
  }

  // Fetch company
  let company = {};
  try {
    const { data } = await supabase.from('brands').select('*, company_name:name, company_logo_url:logo_url').eq('id', inv.brand_id || 1).maybeSingle();
    company = data || {};
  } catch (e) { errors.push(`company: ${e.message}`); }

  // Fetch payments untuk invoice ini
  let payments = [];
  try {
    const { data } = await supabase
      .from('invoice_payments').select('*')
      .eq('invoice_id', inv.id).order('created_at', { ascending: false });
    payments = data || [];
  } catch (e) { errors.push(`invoice_payments: ${e.message}`); }

  // Fetch trip
  let trip = null;
  let breakdown = {};
  if (inv.trip_id) {
    try {
      const { data } = await supabase.from('trips').select('*').eq('id', inv.trip_id).maybeSingle();
      trip = data;
      breakdown = (trip?.price_breakdown && typeof trip.price_breakdown === 'object') ? trip.price_breakdown : {};
    } catch (e) { errors.push(`trip: ${e.message}`); }
  }

  // KHASANAH: kalau trip "Umroh Plus <negara>", pecah pokok di invoice jadi Paket Umroh + Paket Tour.
  let _tourAddon = null;
  try {
    let _isKh = inv.brand_id === 2;
    if (!_isKh) { const { headers } = await import('next/headers'); const h = headers(); const b = h.get('x-brand') || (await import('@/lib/brand-shared')).resolveBrandCode({ host: h.get('host') }); if (b === 'khasanah') _isKh = true; }
    if (_isKh && (trip?.name || inv.trip_name)) {
      const _tpl = await getTourAddonTemplatesPublic();
      _tourAddon = detectTourAddon(trip?.name || inv.trip_name, _tpl);
    }
  } catch {}

  // Fetch passenger + participant_payments
  let passenger = null;
  let participantPayments = [];
  if (inv.passenger_id) {
    try {
      const { data } = await supabase.from('trip_passengers')
        .select('id, room_type, age_type, price_paid').eq('id', inv.passenger_id).maybeSingle();
      passenger = data;
    } catch (e) { errors.push(`passenger: ${e.message}`); }
    try {
      const { data } = await supabase.from('participant_payments')
        .select('*').eq('passenger_id', inv.passenger_id);
      participantPayments = data || [];
    } catch (e) { errors.push(`participant_payments: ${e.message}`); }
  }

  // === COMPUTE BREAKDOWN (smart mapping) ===
  const roomKey = roomTypeToKey(passenger?.room_type);
  const roomPrice = Number((roomKey && breakdown[roomKey]) || 0);
  const tips = Number(breakdown.tips || 0);
  const cityTax = Number(breakdown.city_tax || breakdown.cityTax || 0);
  const visaPrice = Number(breakdown.visa || 0);
  const asuransiPrice = Number(breakdown.asuransi || 0);
  const evisaPrice = Number(breakdown.visa_evisa || 0);

  const paidTypes = new Set(participantPayments.map((p) => p.type));

  // RUMUS SAMA DENGAN TEMPLATE WA — satu sumber: getExpectedAndPaidForPassenger
  let expectedTotalReal = 0;
  let totalPaidReal = 0;
  let pokokPaidReal = 0;
  let addonPaidReal = 0;
  let sisaReal = 0;
  let discountReal = 0;
  let ppnReal = 0, ppnLabelReal = '';
  let famRoom = 0, famTips = 0, famCity = 0, famFlight = 0, famBaggage = 0, famBase = 0, famVisa = 0, famAsuransi = 0, famCount = 1, famResolved = false;
  let famVisaCount = 0, famAsuransiCount = 0, famPerlengkapan = 0;
  let famEvisa = 0, famEvisaCount = 0;
  let famAsrTipsLocal = 0, famHandlingPerl = 0, famVisaAsr = 0;
  let famVisaPokok = 0, famAsuransiPokok = 0, famVisaPokokCount = 0, famAsuransiPokokCount = 0;
  let famAddonItems = [];
  let famMembers = [];
  let refundItems = [], refundCutPokok = 0;
  if (inv.trip_id && (inv.passenger_id || (Array.isArray(inv.covers_passenger_ids) && inv.covers_passenger_ids.length))) {
    try {
      const bill = await getInvoiceBilling(supabase, inv);
      expectedTotalReal = bill.expectedTotal;
      totalPaidReal = bill.totalPaid;
      pokokPaidReal = bill.pokokPaid;
      addonPaidReal = bill.addonPaid;
      sisaReal = bill.sisa;
      discountReal = bill.discount;
      ppnReal = Number(bill.ppnTotal) || 0;
      ppnLabelReal = bill.ppnLabel || '';
      famMembers = bill.members || [];
      refundItems = bill.refundItems || [];
      refundCutPokok = Number(bill.refundCutPokok) || 0;
      famRoom = bill.members.reduce((t, m) => t + (m.roomPrice || 0), 0);
      famTips = bill.members.reduce((t, m) => t + (m.tips || 0), 0);
      famCity = bill.members.reduce((t, m) => t + (m.cityTax || 0), 0);
      famFlight = bill.members.reduce((t, m) => t + (m.flight || 0), 0);
      famBaggage = bill.members.reduce((t, m) => t + (m.baggage || 0), 0);
      famBase = bill.members.reduce((t, m) => t + (m.baseFee || 0), 0);
      famPerlengkapan = bill.members.reduce((t, m) => t + (m.perlengkapan || 0), 0);
      famAsrTipsLocal = bill.members.reduce((t, m) => t + (m.asuransiTipsLocalGuide || 0), 0);
      famHandlingPerl = bill.members.reduce((t, m) => t + (m.handlingPerlengkapan || 0), 0);
      famVisaAsr = bill.members.reduce((t, m) => t + (m.visaAsuransi || 0), 0);
      famVisa = Number(bill.visaExpected) || 0;
      famAsuransi = Number(bill.asuransiExpected) || 0;
      famCount = bill.count || 1;
      famVisaCount = Number(bill.visaCount) || 0;
      famAsuransiCount = Number(bill.asuransiCount) || 0;
      famEvisa = Number(bill.evisaExpected) || 0;
      famEvisaCount = Number(bill.evisaCount) || 0;
      // Khasanah: visa & asuransi WAJIB, sudah termasuk pokok → tampil sbg rincian paket.
      famVisaPokok = Number(bill.visaPokok) || 0;
      famAsuransiPokok = Number(bill.asuransiPokok) || 0;
      famVisaPokokCount = Number(bill.visaPokokCount) || 0;
      famAddonItems = Array.isArray(bill.addonItems) ? bill.addonItems : [];
      famAsuransiPokokCount = Number(bill.asuransiPokokCount) || 0;
      famResolved = true;
    } catch (e) { errors.push(`summary: ${e.message}`); }
  } else {
    totalPaidReal = participantPayments.reduce((s, p) => s + Number(p.amount || 0), 0);
  }

  const optItems = [];
  // Visa & Asuransi HANYA dihitung di TOTAL PAKET bila invoice ini memang mencakupnya:
  //  - Pelunasan ALL-IN (is_allin), atau invoice khusus Visa / Asuransi.
  //  - Invoice "Pelunasan saja" / DP / cicilan pokok → visa & asuransi TIDAK dihitung.
  const _msLower = String(inv.milestone || '').toLowerCase();
  const _invAllIn = inv.is_allin === true;
  const invHasVisa = _invAllIn || _msLower.includes('visa');
  const invHasAsuransi = _invAllIn || _msLower.includes('asuransi');
  // Family-aware: jumlahkan visa/asuransi semua anggota yang mengambilnya (bukan 1 orang)
  // R228: Visa/Asuransi ikut TOTAL berdasarkan FLAG include peserta (include_visa/include_asuransi
  //        dari web/CS daily/master trip) — bukan lagi tergantung milestone invoice.
  //        famVisa/famAsuransi = bill.visaExpected/asuransiExpected yg sudah dihitung dari flag include.
  const visaAmt = famResolved ? famVisa : ((invHasVisa || paidTypes.has('Visa')) ? visaPrice : 0);
  const asuransiAmt = famResolved ? famAsuransi : ((invHasAsuransi || paidTypes.has('Asuransi')) ? asuransiPrice : 0);
  // Label pakai jumlah peserta yg BENAR-BENAR ditagih (bukan total anggota keluarga).
  // Mis. keluarga 6 org, 2 sudah 'ready visa' -> "Visa (4 peserta)".
  const _visaPax = famResolved ? famVisaCount : 1;
  const _asrPax = famResolved ? famAsuransiCount : 1;
  // Keterangan negara (opsional) dari master trip — mis. Visa USA, E-Visa Canada.
  const _visaLbl = (breakdown.visa_label || '').toString().trim();
  const _evisaLbl = (breakdown.visa_evisa_label || '').toString().trim();
  const _visaName = _visaLbl ? `Visa ${_visaLbl}` : 'Visa';
  const _evisaName = _evisaLbl ? `E-Visa ${_evisaLbl}` : 'E-Visa';
  if (visaAmt > 0) optItems.push({ label: _visaPax > 1 ? `${_visaName} (${_visaPax} peserta)` : _visaName, amount: visaAmt });
  if (asuransiAmt > 0) optItems.push({ label: _asrPax > 1 ? `Asuransi (${_asrPax} peserta)` : 'Asuransi', amount: asuransiAmt });
  // E-Visa = include TERPISAH (independen dari visa biasa). Canada: Visa biasa + E-Visa sekaligus.
  const invHasEvisa = _invAllIn || _msLower.includes('e-visa') || _msLower.includes('evisa');
  const evisaAmt = famResolved ? famEvisa : ((invHasEvisa || paidTypes.has('E-Visa')) ? evisaPrice : 0);
  const _evisaPax = famResolved ? famEvisaCount : 1;
  if (evisaAmt > 0) optItems.push({ label: _evisaPax > 1 ? `${_evisaName} (${_evisaPax} peserta)` : _evisaName, amount: evisaAmt });

  const isLunas = expectedTotalReal > 0 && sisaReal === 0;

  // Tour breakdown items
  const tourItems = [];
  const paxNote = famCount > 1 ? ` (${famCount} peserta)` : '';
  const rTips = famResolved ? famTips : tips;
  const rCity = famResolved ? famCity : cityTax;
  // expectedTotalReal sudah termasuk PPN → keluarkan PPN dulu supaya baris kamar/penyesuaian tidak ketambahan.
  const _pokokGross = (Number(expectedTotalReal) || 0) + (Number(discountReal) || 0) - (Number(ppnReal) || 0)
    + refundCutPokok; // biaya batal ditampilkan sbg baris sendiri di bawah, bukan "penyesuaian harga"
  const _extras = (rTips || 0) + (rCity || 0) + (famFlight || 0) + (famBaggage || 0) + (famBase || 0) + (famPerlengkapan || 0)
    + (famVisaPokok || 0) + (famAsuransiPokok || 0)
    + (famAsrTipsLocal || 0) + (famHandlingPerl || 0) + (famVisaAsr || 0);
  // Paket Tour = HARGA KAMAR dari Master Trip, dikelompokkan per tipe kamar & disebut tipenya.
  // Dulu dihitung mundur (total − komponen lain); kalau price_paid salah, baris ini ikut jadi
  // angka karangan (mis. trip 501: tampil 48jt utk 2 pax padahal double 27,9jt/orang).
  // FLAG price_breakdown._harga_final: harga per peserta = harga FINAL apa adanya (bukan template),
  // jadi baris kamar tampil sesuai harga peserta & TIDAK ada "Penyesuaian harga khusus".
  const _hargaFinal = !!(breakdown && breakdown._harga_final === true);
  const _mExtras = (m) => (Number(m.tips)||0)+(Number(m.cityTax)||0)+(Number(m.flight)||0)+(Number(m.baggage)||0)+(Number(m.baseFee)||0)+(Number(m.perlengkapan)||0)+(Number(m.visaPokok)||0)+(Number(m.asuransiPokok)||0)+(Number(m.asuransiTipsLocalGuide)||0)+(Number(m.handlingPerlengkapan)||0)+(Number(m.visaAsuransi)||0);
  const _roomAmt = (m) => _hargaFinal ? Math.max((Number(m.expectedTotal)||0) + (Number(m.refundCutPokok)||0) - (Number(m.ppn)||0) - _mExtras(m), 0) : (Number(m.roomPrice) || 0);
  const _grupKamar = (famResolved && famMembers.length)
    ? Object.values(famMembers.reduce((acc, m) => {
        const rt = String(m.roomType || passenger?.room_type || '').trim() || 'Room';
        const k = rt.toLowerCase();
        acc[k] = acc[k] || { roomType: rt, n: 0, amount: 0 };
        acc[k].n += 1;
        acc[k].amount += _roomAmt(m);
        return acc;
      }, {}))
    : [{ roomType: String(passenger?.room_type || '').trim() || 'Room', n: 1, amount: _hargaFinal ? Math.max((Number(_pokokGross)||0) - (Number(_extras)||0), 0) : (Number(roomPrice) || 0) }];
  const rRoom = _grupKamar.reduce((t, g) => t + g.amount, 0);
  // _harga_final + rincian per peserta (price_detail) → tampilkan breakdown komponen
  // persis tabel: Land Tour + Tiket + Visa + Add On (jumlah = harga all-in).
  const _hfDetail = (_hargaFinal && famResolved && famMembers.length && famMembers.every((m) => m.hargaDetail))
    ? famMembers.reduce((a, m) => ({
        landtour: a.landtour + (Number(m.hargaDetail.landtour) || 0),
        tiket: a.tiket + (Number(m.hargaDetail.tiket) || 0),
        visa: a.visa + (Number(m.hargaDetail.visa) || 0),
        addon: a.addon + (Number(m.hargaDetail.addon) || 0),
      }), { landtour: 0, tiket: 0, visa: 0, addon: 0 })
    : null;
  if (_hfDetail) {
    const _pn = famCount > 1 ? ` (${famCount} pax)` : '';
    if (_hfDetail.landtour > 0) tourItems.push({ label: `Land Tour${_pn}`, amount: _hfDetail.landtour });
    if (_hfDetail.tiket > 0) tourItems.push({ label: `Tiket${_pn}`, amount: _hfDetail.tiket });
    if (_hfDetail.visa > 0) tourItems.push({ label: `Visa${_pn}`, amount: _hfDetail.visa });
    if (_hfDetail.addon > 0) tourItems.push({ label: `Add On${_pn}`, amount: _hfDetail.addon });
  } else {
  for (const g of _grupKamar) {
    if (g.amount <= 0) continue;
    if (_tourAddon) {
      // Umroh Plus: pecah jadi Paket Umroh + Paket Tour <negara>. Infant TIDAK dipecah.
      const infant = isInfantRoom(g.roomType);
      const tourTotal = infant ? 0 : (Number(_tourAddon.amount) || 0) * g.n;
      const umroh = g.amount - tourTotal;
      if (tourTotal > 0 && umroh > 0) {
        tourItems.push({ label: `Paket Umroh · ${labelKamar(g.roomType)} (${g.n} pax)`, amount: umroh });
        tourItems.push({ label: `Paket Tour ${_tourAddon.label} (${g.n} pax)`, amount: tourTotal });
      } else {
        // infant / harga lebih kecil dari tour → tampil sbg Paket Umroh saja (tak dipecah)
        tourItems.push({ label: `Paket Umroh · ${labelKamar(g.roomType)} (${g.n} pax)`, amount: g.amount });
      }
    } else {
      tourItems.push({ label: `Paket Tour · ${labelKamar(g.roomType)} (${g.n} pax)`, amount: g.amount });
    }
  }
  }
  // Harga khusus/nego (price_paid beda dari harga Master Trip) -> tampilkan terpisah
  // supaya baris2 tetap menjumlah ke TOTAL PAKET, tanpa memalsukan harga kamar.
  const _selisihHarga = _pokokGross > 0 ? (_pokokGross - (rRoom + _extras)) : 0;
  if (!_hargaFinal && Math.abs(_selisihHarga) >= 1000) {
    tourItems.push({ label: _selisihHarga > 0 ? 'Penyesuaian harga khusus' : 'Penyesuaian harga khusus', amount: _selisihHarga, detail: 'harga nego' });
  }
  // Jumlah peserta per-komponen (infant/child-no-bed dikecualikan dari tips/city/dll)
  const _cntNote = (n) => (n > 1 ? ` (${n} peserta)` : '');
  const _cnt = (sel) => famResolved ? famMembers.filter(sel).length : 1;
  if (famBase > 0) tourItems.push({ label: `Harga Dasar${_cntNote(_cnt((m) => (m.baseFee || 0) > 0))}`, amount: famBase });
  if (famFlight > 0) tourItems.push({ label: `Tiket Pesawat Domestik${_cntNote(_cnt((m) => (m.flight || 0) > 0))}`, amount: famFlight });
  if (famBaggage > 0) tourItems.push({ label: `Bagasi Domestik${_cntNote(_cnt((m) => (m.baggage || 0) > 0))}`, amount: famBaggage });
  if (rTips > 0) tourItems.push({ label: `Tipping & Service${_cntNote(_cnt((m) => (m.tips || 0) > 0))}`, amount: rTips });
  if (rCity > 0) tourItems.push({ label: `City Tax${_cntNote(_cnt((m) => (m.cityTax || 0) > 0))}`, amount: rCity });
  if (famPerlengkapan > 0) tourItems.push({ label: `Perlengkapan${_cntNote(_cnt((m) => (m.perlengkapan || 0) > 0))}`, amount: famPerlengkapan });
  // Khasanah: 3 item wajib gabungan baru — tampil sebagai baris tersendiri (spt Tips/Perlengkapan).
  if (famAsrTipsLocal > 0) tourItems.push({ label: `Asuransi & Tips Local Guide${_cntNote(_cnt((m) => (m.asuransiTipsLocalGuide || 0) > 0))}`, amount: famAsrTipsLocal });
  if (famHandlingPerl > 0) tourItems.push({ label: `Handling & Perlengkapan${_cntNote(_cnt((m) => (m.handlingPerlengkapan || 0) > 0))}`, amount: famHandlingPerl });
  if (famVisaAsr > 0) tourItems.push({ label: `Visa & Asuransi${_cntNote(_cnt((m) => (m.visaAsuransi || 0) > 0))}`, amount: famVisaAsr });
  // Khasanah: visa & asuransi = biaya wajib, bagian dari total paket (bukan opt-in).
  if (famVisaPokok > 0) tourItems.push({ label: famVisaPokokCount > 1 ? `Visa (${famVisaPokokCount} peserta)` : 'Visa', amount: famVisaPokok });
  if (famAsuransiPokok > 0) tourItems.push({ label: famAsuransiPokokCount > 1 ? `Asuransi (${famAsuransiPokokCount} peserta)` : 'Asuransi', amount: famAsuransiPokok });
  for (const opt of optItems) tourItems.push({ label: opt.label, amount: opt.amount, detail: 'opt-in' });
  // Biaya tambahan di luar paket (jadwal ulang visa, translate, dll) — ditagihkan, bukan potongan.
  for (const ad of famAddonItems) if (Number(ad.amount) > 0) tourItems.push({ label: ad.type, amount: Number(ad.amount), detail: 'biaya tambahan' });
  if (discountReal > 0) tourItems.push({ label: 'Diskon', amount: -discountReal, detail: 'potongan' });
  if (refundCutPokok > 0) tourItems.push({ label: 'Biaya dibatalkan (sudah dikembalikan)', amount: -refundCutPokok, detail: 'refund' });
  // KHASANAH: PPN 1,1% atas paket tour (Umroh Plus, berangkat Okt 2026+). Ditagihkan.
  if (ppnReal > 0) tourItems.push({ label: `PPN 1,1% (Paket Tour${ppnLabelReal ? ' ' + ppnLabelReal : ''})`, amount: ppnReal, detail: 'pajak' });
  const tourTotal = tourItems.reduce((s2, it) => s2 + (Number(it.amount) || 0), 0);
  // RINGKASAN: utk invoice ALL-IN (Pelunasan+Visa+Asuransi) tampilkan total/dibayar/sisa SEMUA
  //   supaya konsisten dgn nominal invoice (tidak membingungkan peserta). Invoice biasa = pokok saja.
  // R228: kalau peserta include visa/asuransi (visaAmt/asuransiAmt > 0), Total Tagihan = pokok+visa+asuransi
  //        dan Sisa = total − semua yg sudah dibayar (pokok + addon). Nominal per-invoice tetap.
  const _adaBiayaTambahan = famAddonItems.some((a) => Number(a.amount) > 0);
  const _allInRingkas = _invAllIn || visaAmt > 0 || asuransiAmt > 0 || evisaAmt > 0 || _adaBiayaTambahan || (_msLower.includes('pelunasan') && (_msLower.includes('visa') || _msLower.includes('asuransi')));
  const ringkasTotal = _allInRingkas ? tourTotal : expectedTotalReal;
  const ringkasPaid = _allInRingkas ? ((Number(pokokPaidReal) || 0) + (Number(addonPaidReal) || 0)) : pokokPaidReal;
  const ringkasSisa = _allInRingkas ? Math.max(ringkasTotal - ringkasPaid, 0) : sisaReal;
  const ringkasLunas = ringkasTotal > 0 && ringkasSisa === 0;

  // Sisa untuk invoice ini
  const totalPaidThisInvoice = (payments || [])
    .filter((p) => p.status === 'verified')
    .reduce((s, p) => s + Number(p.amount || 0), 0);
  const sisaInvoice = Math.max(Number(inv.amount || 0) - totalPaidThisInvoice, 0);
  let allInAmount = 0;
  if (inv.status !== 'paid' && !inv.paid_at) { try { allInAmount = (await invoiceAllInOutstanding(inv.id))?.total || 0; } catch {} }
  const _statusDasar = STATUS_BADGE[inv.status] || STATUS_BADGE.sent;
  // 'LUNAS' HANYA bila seluruh tagihan trip sudah beres. Invoice ini terbayar tapi trip
  // masih ada sisa -> sebut milestone-nya ('DP sudah dibayar') supaya tak dikira lunas trip.
  const status = (inv.status === 'paid' && !ringkasLunas)
    ? { label: `✅ ${inv.milestone || 'Pembayaran'} sudah dibayar`, color: 'bg-sky-100 text-sky-800' }
    : _statusDasar;

  const { PaymentProofForm, PrintInvoiceButton, InvoicePayOnlineButton, errors: clientErrors } = await loadClientComponents();
  errors.push(...clientErrors);

  return (
    <div className="min-h-screen bg-slate-100 py-8 px-4">
      <style dangerouslySetInnerHTML={{ __html: `
        @media print {
          body { background: white !important; }
          .no-print { display: none !important; }
          .invoice-card { box-shadow: none !important; border: none !important; }
          .min-h-screen { min-height: auto !important; padding: 0 !important; }
        }
      `}} />

      {errors.length > 0 && (
        <div className="max-w-2xl mx-auto mb-4 bg-amber-50 border border-amber-300 rounded-lg p-4 no-print">
          <p className="text-xs font-bold text-amber-800 uppercase tracking-wider mb-2">⚠ Warnings (debug)</p>
          <ul className="text-xs text-amber-900 space-y-1 ml-4 list-disc">
            {errors.map((e, i) => <li key={i} className="font-mono">{e}</li>)}
          </ul>
        </div>
      )}

      <div className="max-w-2xl mx-auto bg-white rounded-xl shadow-lg overflow-hidden invoice-card">
        {/* Header */}
        <div className="bg-gradient-to-r from-brand-600 to-brand-800 text-white p-6">
          <div className="flex items-start justify-between flex-wrap gap-3">
            <div>
              {company.company_logo_url && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img src={company.company_logo_url} alt={company.company_name || 'Logo'} className="h-12 mb-2 bg-white rounded p-1" />
              )}
              <h1 className="text-2xl font-bold">{company.company_name || 'Traveling Eropa'}</h1>
              {company.company_address && <p className="text-xs mt-1 opacity-90 whitespace-pre-line">{company.company_address}</p>}
              {company.company_phone && <p className="text-xs opacity-90">📞 {company.company_phone}</p>}
              {company.company_email && <p className="text-xs opacity-90">✉ {company.company_email}</p>}
            </div>
            <div className="text-right">
              <p className="text-xs opacity-90">INVOICE</p>
              <p className="text-xl font-bold font-mono">{inv.invoice_no || '—'}</p>
              <span className={`mt-2 inline-block text-xs font-bold px-3 py-1 rounded-full ${status.color}`}>
                {status.label}
              </span>
            </div>
          </div>
        </div>

        {/* Customer & Trip Info */}
        <div className="p-6 border-b border-slate-200">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">Ditagih Kepada</p>
              <p className="font-bold text-slate-800">{inv.customer_name || passenger?.name || '—'}</p>
              {inv.customer_phone && <p className="text-xs text-slate-600">📞 {inv.customer_phone}</p>}
              {inv.customer_email && <p className="text-xs text-slate-600">✉ {inv.customer_email}</p>}
              {passenger?.room_type && <p className="text-xs text-slate-600 mt-1">🛏 {passenger.room_type}</p>}
            </div>
            <div className="text-right">
              <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">Trip</p>
              <p className="font-bold text-slate-800">{inv.trip_name || trip?.name || inv.trip_id || '—'}</p>
              {(inv.trip_kode || trip?.kode_trip) && <p className="text-xs text-slate-600 font-mono">{inv.trip_kode || trip?.kode_trip}</p>}
              {trip?.destination && <p className="text-xs text-slate-600 mt-0.5">{trip.destination}</p>}
              {trip?.departure && (
                <p className="text-xs text-slate-600 mt-0.5">
                  ✈ {fmtDate(trip.departure)}{trip.arrival ? ` → ${fmtDate(trip.arrival)}` : ''}
                </p>
              )}
              {inv.due_date && <p className="text-xs text-slate-600 mt-1">Due: <span className="font-bold">{fmtDate(inv.due_date)}</span></p>}
              {inv.paid_at && inv.status === 'paid' && (
                <p className="text-xs text-green-700 mt-1">Paid: <span className="font-bold">{fmtDate(inv.paid_at)}</span></p>
              )}
            </div>
          </div>
        </div>

        {/* BREAKDOWN PAKET TOUR (kalau ada breakdown) */}
        {tourItems.length > 0 && (
          <div className="p-6 border-b border-slate-200 bg-blue-50/30">
            <p className="text-xs font-bold text-blue-800 uppercase tracking-wider mb-3">📋 Breakdown Paket Tour</p>
            <table className="w-full">
              <tbody className="divide-y divide-blue-100">
                {tourItems.map((item, i) => (
                  <tr key={i}>
                    <td className="py-1.5 text-sm">
                      <p className="font-semibold text-slate-800">{item.label}</p>
                      {item.detail && <p className="text-[10px] text-slate-500">{item.detail}</p>}
                    </td>
                    <td className="py-1.5 text-right font-bold text-slate-800">{fmtRupiah(item.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-blue-300">
                <tr>
                  <td className="pt-2 text-sm font-bold text-blue-800">TOTAL PAKET</td>
                  <td className="pt-2 text-right font-bold text-lg text-blue-800">{fmtRupiah(tourTotal)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {/* Tagihan Saat Ini */}
        <div className="p-6">
          <p className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
            {inv.status === 'paid' ? '✅ Pembayaran Diterima' : '📄 Tagihan Saat Ini'}
          </p>
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr className="text-left text-xs font-bold text-slate-600 uppercase tracking-wider">
                <th className="px-3 py-2">Milestone</th>
                <th className="px-3 py-2 text-right">Jumlah</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <td className="px-3 py-3">
                  <p className="font-semibold text-slate-800">{inv.milestone || '—'}</p>
                  {inv.description && <p className="text-xs text-slate-500">{inv.description}</p>}
                </td>
                <td className="px-3 py-3 text-right font-bold text-slate-800">{fmtRupiah(inv.amount)}</td>
              </tr>
            </tbody>
            <tfoot className="bg-slate-50">
              <tr>
                <td className="px-3 py-3 text-right font-bold text-slate-700">TOTAL TAGIHAN INVOICE INI</td>
                <td className="px-3 py-3 text-right font-bold text-2xl text-brand-700">{fmtRupiah(inv.amount)}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        {/* ============================================== */}
        {/* SELALU TAMPIL: Total Dibayar + Sisa Tagihan    */}
        {/* ============================================== */}
        <div className={`p-6 border-t-2 border-b-2 ${ringkasLunas ? 'bg-green-50 border-green-300' : 'bg-amber-50 border-amber-300'}`}>
          <p className={`text-xs font-bold uppercase tracking-wider mb-3 ${ringkasLunas ? 'text-green-800' : 'text-amber-800'}`}>
            📊 Ringkasan Pembayaran Trip
          </p>
          <div className="space-y-2 text-sm">
            {expectedTotalReal > 0 && (
              <div className="flex justify-between">
                <span className="text-slate-700">{_allInRingkas ? 'Total Tagihan (paket + biaya tambahan):' : 'Total Tagihan Pokok Trip:'}</span>
                <span className="font-bold text-slate-800">{fmtRupiah(ringkasTotal)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-green-700 font-semibold">{_allInRingkas ? '✅ Dibayar:' : '✅ Dibayar (pokok):'}</span>
              <span className="font-bold text-green-700 text-lg">{fmtRupiah(ringkasPaid)}</span>
            </div>
            {!_allInRingkas && addonPaidReal > 0 && (
              <div className="flex justify-between">
                <span className="text-sky-700 font-semibold">➕ Pembayaran lain (visa/ongkir/optional):</span>
                <span className="font-bold text-sky-700">{fmtRupiah(addonPaidReal)}</span>
              </div>
            )}
            {participantPayments.length > 0 && (
              <div className="ml-3 text-xs text-slate-600 space-y-0.5 bg-white/50 rounded p-2">
                {participantPayments.map((p, i) => (
                  <div key={i} className="flex justify-between">
                    <span>✓ {p.type}{p.paid_at ? ` · ${fmtDate(p.paid_at)}` : ''}</span>
                    <span className="font-semibold">{fmtRupiah(p.amount)}</span>
                  </div>
                ))}
              </div>
            )}
            {refundItems.length > 0 && (
              <div className="ml-3 text-xs text-rose-700 space-y-0.5 bg-white/50 rounded p-2">
                {refundItems.map((r, i) => (
                  <div key={i} className="flex justify-between">
                    <span>↩ Refund {partialReasonLabel(r.reason)}{r.date ? ` · ${fmtDate(r.date)}` : ''}</span>
                    <span className="font-semibold">-{fmtRupiah(r.amount)}</span>
                  </div>
                ))}
              </div>
            )}
            {participantPayments.length === 0 && (
              <p className="ml-3 text-xs italic text-slate-500">Belum ada pembayaran tercatat</p>
            )}
            <div className={`flex justify-between pt-3 mt-2 border-t-2 ${ringkasLunas ? 'border-green-400' : 'border-amber-400'}`}>
              <span className={`font-bold text-base ${ringkasLunas ? 'text-green-800' : 'text-amber-800'}`}>
                {ringkasLunas ? (_allInRingkas ? '🎉 LUNAS' : '🎉 POKOK LUNAS') : (_allInRingkas ? '⚠ Sisa Pembayaran:' : '⚠ Sisa Pembayaran Pokok:')}
              </span>
              <span className={`font-bold text-2xl ${ringkasLunas ? 'text-green-700' : 'text-amber-700'}`}>
                {ringkasLunas ? '✓' : fmtRupiah(ringkasSisa)}
              </span>
            </div>
            {expectedTotalReal === 0 && (
              <p className="text-[11px] italic text-amber-700 mt-1">
                ⓘ Total tagihan trip belum di-set di sistem (price_breakdown / price_paid kosong)
              </p>
            )}
          </div>
        </div>

        {/* Bank Info */}
        {inv.status !== 'paid' && !inv.paid_at && normalizeBankAccounts(company).length > 0 && (
          <div className="px-6 pt-4 pb-4">
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
              <p className="text-xs font-bold text-blue-800 uppercase tracking-wider mb-2">💳 Transfer ke{normalizeBankAccounts(company).length > 1 ? ' (pilih salah satu)' : ''}:</p>
              <div className="space-y-3">
                {normalizeBankAccounts(company).map((a, i) => (
                  <div key={i} className={i > 0 ? 'pt-3 border-t border-blue-200' : ''}>
                    <p className="text-lg font-bold text-blue-900">{a.bank_name}</p>
                    <p className="font-mono text-xl font-bold text-blue-900 select-all">{a.account_no}</p>
                    {a.account_name && <p className="text-sm text-blue-800">a.n. {a.account_name}</p>}
                    <CopyRekButton value={a.account_no} />
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Action Buttons */}
        {PrintInvoiceButton && (
          <div className="px-6 pb-4 no-print">
            <div className="flex gap-2 flex-wrap">
              <PrintInvoiceButton invoiceNo={inv.invoice_no} />
            </div>
          </div>
        )}

        {/* Payment Proof Form — tampil utk SEMUA invoice yg belum lunas (pokok / visa / ongkir / cicilan) */}
        {inv.status !== 'paid' && !inv.paid_at && (
          <div className="px-6 pb-6 no-print">
            {InvoicePayOnlineButton && <InvoicePayOnlineButton token={inv.public_token} amount={sisaInvoice || inv.amount} allInAmount={allInAmount} />}
            {PaymentProofForm && (
              <>
                <p className="text-[11px] text-slate-500 mt-3 mb-1 font-semibold">🏦 Apabila menggunakan transfer bank, upload bukti transfer di bawah ini:</p>
                <PaymentProofForm token={inv.public_token} expectedAmount={sisaInvoice || inv.amount} allInAmount={allInAmount} />
              </>
            )}
          </div>
        )}

        {/* Payment History */}
        {payments && payments.length > 0 && (
          <div className="px-6 pb-6">
            <p className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">Riwayat Pembayaran Invoice Ini</p>
            <div className="space-y-2">
              {payments.map((p) => (
                <div key={p.id} className={`p-3 rounded border text-xs ${
                  p.status === 'verified' ? 'bg-green-50 border-green-200' :
                  p.status === 'rejected' ? 'bg-red-50 border-red-200' :
                  'bg-amber-50 border-amber-200'
                }`}>
                  <div className="flex justify-between flex-wrap gap-2">
                    <div>
                      <p className="font-bold">{fmtRupiah(p.amount)}</p>
                      <p className="text-[10px]">{fmtDate(p.payment_date)} · {p.payment_method || '—'}</p>
                    </div>
                    <div className="text-right">
                      <span className={`text-[10px] font-bold uppercase ${
                        p.status === 'verified' ? 'text-green-700' :
                        p.status === 'rejected' ? 'text-red-700' :
                        'text-amber-700'
                      }`}>
                        {p.status === 'verified' ? '✓ Diverifikasi' :
                         p.status === 'rejected' ? '✕ Ditolak' :
                         '⏳ Menunggu Verifikasi'}
                      </span>
                      {p.proof_url && (() => {
                        const _sg = signProof(p.proof_url);
                        return <SignedFileLink url={p.proof_url} sig={_sg?.s} exp={_sg?.e} className="block mt-1 text-[10px] underline no-print cursor-pointer">Lihat bukti</SignedFileLink>;
                      })()}
                    </div>
                  </div>
                  {p.note_from_customer && <p className="mt-1 italic text-slate-600">"{p.note_from_customer}"</p>}
                  {p.reject_reason && <p className="mt-1 text-red-700">Reason: {p.reject_reason}</p>}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="bg-slate-50 px-6 py-4 text-center text-xs text-slate-600 border-t border-slate-200">
          {company.invoice_footer_note || 'Terima kasih atas kepercayaan Anda.'}
        </div>
      </div>
    </div>
  );
}

function ErrorBox({ title, errors }) {
  return (
    <div className="min-h-screen bg-slate-100 py-8 px-4">
      <div className="max-w-2xl mx-auto bg-white rounded-xl shadow-lg p-6">
        <h1 className="text-xl font-bold text-red-700 mb-3">⚠ {title}</h1>
        <ul className="text-xs text-slate-700 space-y-1 ml-4 list-disc">
          {(errors || []).map((e, i) => <li key={i} className="font-mono">{e}</li>)}
        </ul>
        <p className="mt-4 text-xs text-slate-500">Kalau ini terus muncul, kontak admin TEONE.</p>
      </div>
    </div>
  );
}
