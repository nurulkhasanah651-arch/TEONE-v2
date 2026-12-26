'use server';

// Umroh Private (KHUSUS Khasanah): estimasi untuk customer, submit ke Request Trip,
// dan pengaturan harga oleh tim. Di brand lain semua fungsi ini menolak.
// Modal, kurs, dan margin hanya dibaca di server.
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { currentBrandCode, serviceClientFor } from '@/lib/supabase/service-env';
import { assertStaff } from '@/lib/auth/require-staff';
import { buildSheet, calcEstimate, parsePriceKey, PRICE_SECTIONS, publicEstimate, RESTRICTED_KEYS, sheetResult } from '@/lib/private-umroh/calc';
import { defaultOfferExcluded, defaultOfferIncluded, defaultOfferNote, firstError, normalizeChoices, paxTotal, summaryRows, ticketFromCity } from '@/lib/private-umroh/options';
import { getLiveFare, liveFareOn } from '@/lib/private-umroh/live-fare';

const PATH = '/set-private-umroh';
const RATE_ROLES = ['owner', 'accounting'];
const isKhasanah = () => currentBrandCode() === 'khasanah';
const db = () => serviceClientFor('khasanah');

async function loadPricing(client) {
  const [a, b] = await Promise.all([
    client.from('private_umroh_prices').select('key, value, updated_at'),
    client.from('private_umroh_periods').select('id, name, start_date, end_date').order('start_date'),
  ]);
  if (a.error || b.error) return { error: a.error || b.error, prices: {}, updated: {}, periods: [] };
  const prices = {}, updated = {};
  for (const r of a.data || []) { prices[r.key] = Number(r.value); updated[r.key] = r.updated_at; }
  return { prices, updated, periods: b.data || [] };
}

const tableTicket = (c, prices) => prices[`${c.flight === 'direct' ? 'td' : 'tt'}@${c.start.slice(0, 7)}`] || null;
// Satu alamat internet paling banyak 5 submit per hari yang memicu pencarian tiket baru.
async function maySearch(client, ip) {
  if (!liveFareOn() || !ip) return false;
  const { count, error } = await client.from('private_trip_requests').select('id', { count: 'exact', head: true }).eq('ip_address', ip).gt('created_at', new Date(Date.now() - 86400000).toISOString());
  return !error && typeof count === 'number' && count < 5;
}

// Kalau tabel harga belum ada atau gagal dibaca, customer tetap bisa submit dan CS yang menghitung.
// search = true hanya saat submit yang sah, supaya kuota pencarian tiket tidak habis oleh orang yang sekadar melihat.
async function estimateFor(client, choices, { search = false } = {}) {
  const pricing = await loadPricing(client);
  if (pricing.error) { console.error('[private-umroh] harga gagal dibaca', pricing.error.message); return { manual: true, reason: 'price', sheet: buildSheet(choices, {}, []) }; }
  const base = calcEstimate(choices, pricing.prices, pricing.periods);
  if (!liveFareOn()) return base;
  // Tiket live hanya dicari kalau hasilnya memang bisa jadi estimasi.
  if (calcEstimate(choices, pricing.prices, pricing.periods, { price: 1 }).manual) return base;
  const fare = await getLiveFare(client, choices, { search, reference: tableTicket(choices, pricing.prices) });
  return fare ? calcEstimate(choices, pricing.prices, pricing.periods, fare) : base;
}

// ============ CUSTOMER (publik) ============
export async function estimatePrivateUmroh(raw) {
  if (!isKhasanah()) return { error: 'Tidak tersedia.' };
  const choices = normalizeChoices(raw);
  const err = firstError(choices);
  if (err) return { error: err };
  const client = db();
  const estimate = client ? publicEstimate(await estimateFor(client, choices)) : { manual: true, reason: 'price' };
  return { ok: true, estimate, ticketCheck: liveFareOn() && !estimate.manual && !estimate.ticket };
}

export async function submitPrivateUmroh(raw, contact) {
  if (!isKhasanah()) return { error: 'Tidak tersedia.' };
  if (contact?.website_url) return { ok: true, id: null, estimate: { manual: true, reason: 'price' } }; // bot
  const choices = normalizeChoices(raw);
  const err = firstError(choices);
  if (err) return { error: err };

  const name = String(contact?.name || '').trim().slice(0, 100);
  const phone = String(contact?.phone || '').trim().slice(0, 25);
  const digits = phone.replace(/\D/g, '');
  if (name.length < 2) return { error: 'Isi nama kamu dulu.' };
  if (digits.length < 9 || digits.length > 15) return { error: 'Nomor WhatsApp belum benar.' };

  const client = db();
  const failed = { error: 'Gagal mengirim. Coba lagi, atau hubungi CS lewat WhatsApp.' };
  if (!client) return failed;

  const { data: recent } = await client.from('private_trip_requests').select('id').eq('phone', phone)
    .gt('created_at', new Date(Date.now() - 60000).toISOString()).limit(1);
  if (recent?.length) return { error: 'Request kamu baru saja terkirim. Tunggu sebentar sebelum mengirim lagi.' };

  const h = headers();
  const ip = h.get('x-forwarded-for') || h.get('x-real-ip') || null;
  const est = await estimateFor(client, choices, { search: await maySearch(client, ip) }); // dihitung ulang di server, angka dari browser tidak dipakai
  const shown = publicEstimate(est);
  const rows = summaryRows(choices);
  const utm = (v, d) => String(v || d).slice(0, 100);
  const row = {
    name, phone, destination: 'Umroh Private', trip_type: 'umroh', pax_count: paxTotal(choices),
    start_date: choices.start, end_date: choices.end,
    duration_days: Math.round((Date.parse(choices.end) - Date.parse(choices.start)) / 86400000) + 1,
    accommodation_type: `hotel_${Math.min(choices.hotelMakkah, 5)}`,
    estimate_budget: shown.manual ? null : shown.total, budget_type: 'total',
    itinerary_idea: rows.map(([k, v]) => `${k}: ${v}`).join('\n'),
    utm_source: utm(contact?.utm_source, 'storefront'), utm_medium: utm(contact?.utm_medium, 'web'), utm_campaign: utm(contact?.utm_campaign, 'umroh_private'),
    ip_address: ip, user_agent: h.get('user-agent') || null,
    status: 'new',
    umroh_detail: { version: 1, choices, estimate: { ...shown, periods: est.periods || [] } },
  };
  let res = await client.from('private_trip_requests').insert(row).select('id').single();
  if (res.error && ['PGRST204', '42703'].includes(res.error.code)) {
    // Kolom umroh_detail belum dibuat: jangan sampai request customer hilang.
    const { umroh_detail: _skip, ...basic } = row;
    res = await client.from('private_trip_requests').insert(basic).select('id').single();
  }
  if (res.error) { console.error('[submitPrivateUmroh]', res.error.message); return failed; }
  // Lembar HPP langsung terisi supaya tim tinggal mengubah harganya. Gagal di sini tidak menggagalkan request.
  const saved = await client.from('private_umroh_costs').insert({ request_id: res.data.id, original: est.sheet });
  if (saved.error) console.error('[submitPrivateUmroh] lembar HPP tidak tersimpan', saved.error.message);
  revalidatePath('/private-trips');
  return { ok: true, id: res.data.id, estimate: shown };
}

// ============ TIM (login) ============
async function staff() {
  if (!isKhasanah()) return { error: 'Halaman ini khusus Khasanah.' };
  const { data: { user } } = await createClient().auth.getUser();
  const guard = await assertStaff(user, PATH);
  if (guard.error) return { error: guard.error };
  const client = db();
  if (!client) return { error: 'Database tidak tersedia.' };
  return { client, role: guard.role, by: user.email || user.id, canRate: RATE_ROLES.includes(guard.role) };
}
const FAIL = 'Gagal menyimpan. Coba lagi.';
const done = () => { revalidatePath(PATH); return { ok: true }; };

export async function getPrivateUmrohPricing() {
  const s = await staff();
  if (s.error) return { error: s.error };
  const p = await loadPricing(s.client);
  if (p.error) return { error: 'Tabel harga belum tersedia di database Khasanah.' };
  if (!s.canRate) for (const k of RESTRICTED_KEYS) { delete p.prices[k]; delete p.updated[k]; }
  return { ok: true, prices: p.prices, updated: p.updated, periods: p.periods, canRate: s.canRate };
}

// ============ HPP DAN PENAWARAN PER REQUEST ============
async function loadRequest(client, requestId) {
  const id = Number(requestId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const { data } = await client.from('private_trip_requests').select('id, umroh_detail').eq('id', id).maybeSingle();
  return data?.umroh_detail ? { id, choices: normalizeChoices(data.umroh_detail.choices) } : null;
}
// Untuk tim: "Ambil harga terbaru" ikut mengecek tiket lagi kalau simpanannya lebih dari 1 jam.
async function freshSheet(client, choices, { search = false } = {}) {
  const p = await loadPricing(client);
  const fare = await getLiveFare(client, choices, { search, maxAge: search ? 3600000 : 86400000, reference: tableTicket(choices, p.prices) });
  return buildSheet(choices, p.prices, p.periods, fare);
}

// Lembar HPP: hanya untuk role yang boleh membuka Set Private Umroh. Kurs dan margin di sini berlaku untuk request ini saja.
export async function getPrivateUmrohSheet(requestId, { fresh = false, search = fresh } = {}) {
  const s = await staff();
  if (s.error) return { error: s.error };
  const req = await loadRequest(s.client, requestId);
  if (!req) return { error: 'Request tidak ditemukan.' };
  if (fresh) return { ok: true, sheet: await freshSheet(s.client, req.choices, { search: search === true }), saved: false };
  const { data } = await s.client.from('private_umroh_costs').select('original, sheet, updated_at, updated_by').eq('request_id', req.id).maybeSingle();
  return {
    ok: true, sheet: data?.sheet || data?.original || await freshSheet(s.client, req.choices),
    saved: !!data?.sheet, updated_at: data?.sheet ? data.updated_at : null, updated_by: data?.sheet ? data.updated_by : null,
  };
}

const amount = (v, max = 1e11) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null);

const textBlock = (v) => String(v || '').trim().slice(0, 1500);

// input = { base: 'stored' | 'fresh', prices: { idBaris: angka }, custom, kurs, margin, infantPrice, included, excluded, note }
// Jumlah (malam, kamar, mobil) selalu dari server, browser hanya mengirim harga.
export async function savePrivateUmrohSheet(requestId, input) {
  const s = await staff();
  if (s.error) return { error: s.error };
  const req = await loadRequest(s.client, requestId);
  if (!req) return { error: 'Request tidak ditemukan.' };
  const current = await getPrivateUmrohSheet(req.id, { fresh: input?.base === 'fresh', search: false });
  if (current.error) return current;
  const custom = (Array.isArray(input?.custom) ? input.custom : []).slice(0, 30).map((x, i) => ({
    id: `x${i + 1}`, label: String(x?.label || '').trim().slice(0, 80), scope: x?.scope === 'person' ? 'person' : 'shared',
    cur: x?.cur === 'SAR' ? 'SAR' : 'IDR', qty: 1, unit: x?.scope === 'person' ? 'per orang' : 'per rombongan', price: amount(x?.price),
  }));
  if (custom.some((x) => !x.label)) return { error: 'Isi nama biaya lainnya dulu.' };
  const sheet = {
    ...current.sheet, custom,
    lines: current.sheet.lines.map((l) => ({ ...l, price: amount(input?.prices?.[l.id]) })),
    kurs: amount(input?.kurs, 1e6) || null, margin: amount(input?.margin, 100),
    infantPrice: current.sheet.infants ? amount(input?.infantPrice) : 0,
    included: textBlock(input?.included), excluded: textBlock(input?.excluded), note: textBlock(input?.note),
  };
  const updated_at = new Date().toISOString();
  const { data, error } = await s.client.from('private_umroh_costs').update({ sheet, updated_at, updated_by: s.by }).eq('request_id', req.id).select('request_id');
  if (error) return { error: FAIL };
  if (!data?.length) {
    const ins = await s.client.from('private_umroh_costs').insert({ request_id: req.id, original: current.sheet, sheet, updated_at, updated_by: s.by });
    if (ins.error) return { error: FAIL };
  }
  revalidatePath(`/private-trips/${req.id}`);
  return { ok: true, sheet, updated_at, updated_by: s.by };
}

// Harga jual yang sudah disimpan tim, tanpa HPP, kurs, atau margin. Untuk semua staf yang bisa buka Request Trip.
export async function getPrivateUmrohOffer(requestId) {
  if (!isKhasanah()) return null;
  const { data: { user } } = await createClient().auth.getUser();
  if ((await assertStaff(user, '/private-trips')).error) return null;
  const client = db();
  const req = client && await loadRequest(client, requestId);
  if (!req) return null;
  const { data } = await client.from('private_umroh_costs').select('sheet, updated_at').eq('request_id', req.id).maybeSingle();
  const r = data?.sheet ? sheetResult(data.sheet) : null;
  if (!r?.complete) return null;
  const { included, excluded, note } = data.sheet;
  return {
    adult: r.adult, child: r.child, infant: r.infant, total: r.total, updated_at: data.updated_at, fromCity: ticketFromCity(req.choices, data.sheet.fare),
    included: included ?? defaultOfferIncluded(req.choices, data.sheet.fare), excluded: excluded ?? defaultOfferExcluded(req.choices, data.sheet.fare), note: note ?? defaultOfferNote(),
  };
}

export async function savePrivateUmrohPrice(key, value) {
  const s = await staff();
  if (s.error) return { error: s.error };
  const parsed = parsePriceKey(key);
  if (!parsed) return { error: 'Harga ini tidak dikenal.' };
  if (parsed.section.restricted && !s.canRate) return { error: 'Kurs dan margin hanya bisa diubah owner dan accounting.' };
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e10 || (key === 'ku' && value === 0) || (key === 'mg' && value > 100)) return { error: 'Angkanya belum benar.' };
  if (parsed.section.scope === 'period') {
    const { data } = await s.client.from('private_umroh_periods').select('id').eq('id', parsed.scope).maybeSingle();
    if (!data) return { error: 'Periodenya sudah tidak ada. Muat ulang halaman.' };
  }
  const updated_at = new Date().toISOString();
  const { error } = await s.client.from('private_umroh_prices').upsert({ key, value, updated_at, updated_by: s.by }, { onConflict: 'key' });
  return error ? { error: FAIL } : { ...done(), updated_at };
}

function periodInput(v) {
  const name = String(v?.name || '').trim().slice(0, 60);
  const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d));
  if (!name) return { error: 'Isi nama periodenya.' };
  if (!ok(v?.start_date) || !ok(v?.end_date)) return { error: 'Isi tanggal mulai dan selesai.' };
  if (v.end_date < v.start_date) return { error: 'Tanggal selesai harus setelah tanggal mulai.' };
  return { row: { name, start_date: v.start_date, end_date: v.end_date } };
}
const periodError = (e) => ({ error: e.code === '23P01' ? 'Tanggalnya bentrok dengan periode lain.' : FAIL });

export async function savePrivateUmrohPeriod(id, values, copyFrom = null) {
  const s = await staff();
  if (s.error) return { error: s.error };
  const v = periodInput(values);
  if (v.error) return v;
  const row = { ...v.row, updated_at: new Date().toISOString(), updated_by: s.by };
  if (id) {
    const { data, error } = await s.client.from('private_umroh_periods').update(row).eq('id', id).select('id');
    if (error) return periodError(error);
    return data?.length ? done() : { error: 'Periodenya sudah tidak ada. Muat ulang halaman.' };
  }
  const { data, error } = await s.client.from('private_umroh_periods').insert(row).select('id').single();
  if (error) return periodError(error);
  if (copyFrom) {
    const bases = PRICE_SECTIONS.filter((x) => x.scope === 'period').flatMap((x) => x.items.map((i) => i[0]));
    const { data: src } = await s.client.from('private_umroh_prices').select('key, value').in('key', bases.map((b) => `${b}@${Number(copyFrom)}`));
    if (src?.length) {
      const { error: e2 } = await s.client.from('private_umroh_prices').insert(src.map((r) => ({ key: `${r.key.split('@')[0]}@${data.id}`, value: r.value, updated_by: s.by })));
      if (e2) return { ...done(), id: data.id, warning: 'Periode tersimpan, tapi harganya belum tersalin. Isi manual di Hotel Makkah dan Madinah.' };
    }
  }
  return { ...done(), id: data.id };
}

export async function deletePrivateUmrohPeriod(id) {
  const s = await staff();
  if (s.error) return { error: s.error };
  const pid = Number(id);
  if (!Number.isInteger(pid)) return { error: FAIL };
  const { error } = await s.client.from('private_umroh_periods').delete().eq('id', pid);
  if (error) return { error: FAIL };
  await s.client.from('private_umroh_prices').delete().like('key', `%@${pid}`);
  return done();
}
