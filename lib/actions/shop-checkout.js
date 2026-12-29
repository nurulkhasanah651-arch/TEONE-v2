'use server';

// Storefront checkout — buat customer + booking (pending). Pembayaran Midtrans menyusul (Fase 4).
import { createClient } from '@supabase/supabase-js';
import { createClient as createSSR } from '@/lib/supabase/server';
import { brandServiceRoleKey, brandSupabaseUrl, currentBrandCode } from '@/lib/supabase/service-env';
import { roomTypeToKey, khMandatoryForKey } from '@/lib/utils/price-breakdown';
import { ADMIN_FEE, hasDeparted, pokokPriceForKey } from '@/lib/shop/data';
import { createPesertaAccount, checkIdentityTaken } from '@/lib/actions/peserta-auth';

function svc() {
  const url = brandSupabaseUrl();
  const key = brandServiceRoleKey();
  if (!url || !key) return null;
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}
function normPhone(p) { return String(p || '').replace(/\D/g, '').replace(/^0/, '62'); }
function seatLeft(t) { return t?.seat_left != null ? Math.max(t.seat_left, 0) : Math.max((t?.quota || 0) - (t?.sold || 0), 0); }

export async function createBooking(formData) {
  const db = svc();
  if (!db) return { error: 'Server belum siap' };

  // Anti-spam: honeypot (field tersembunyi, hanya diisi bot)
  if ((formData.get('website_url') || '').toString().trim()) return { error: 'Gagal memproses permintaan.' };

  const tripId = (formData.get('trip_id') || '').toString();
  let name = (formData.get('lead_name') || '').toString().trim();
  let phone = (formData.get('lead_phone') || '').toString().trim();
  let email = (formData.get('lead_email') || '').toString().trim();
  const paymentType = (formData.get('payment_type') || 'dp').toString() === 'full' ? 'full' : 'dp';
  const includeVisa = (formData.get('include_visa') || '').toString() === '1';
  const visaReady = (formData.get('visa_ready') || '').toString() === '1';
  const visaType = (formData.get('visa_type') || '').toString().trim() || null;
  const includeAsuransi = (formData.get('include_asuransi') || '').toString() === '1';
  const includeEvisa = (formData.get('include_evisa') || '').toString() === '1';
  const password = (formData.get('password') || '').toString();

  // Peserta yang sudah login: lengkapi nama/HP/email dari akun (data customer / metadata).
  let authCustomerId = null;
  try {
    const ssr = createSSR();
    const { data: { user } } = await ssr.auth.getUser();
    if (user) {
      const { data: cust } = await db.from('customers').select('id, name, phone, whatsapp, email').eq('user_id', user.id).limit(1).maybeSingle();
      if (cust) {
        authCustomerId = cust.id;
        if (!name) name = cust.name || '';
        if (!phone) phone = cust.phone || cust.whatsapp || '';
        if (!email) email = cust.email || user.email || '';
      }
      if (!name) name = user.user_metadata?.name || '';
      if (!phone) phone = user.user_metadata?.phone || '';
      if (!email) email = user.email || '';
    }
  } catch { /* tetap pakai input form */ }

  if (!name || !phone) return { error: 'Nama & No HP wajib diisi' };

  // Anti-spam: rem submit beruntun dari No HP yang sama (< 30 detik)
  try {
    const npChk = normPhone(phone);
    const { data: recentB } = await db.from('bookings')
      .select('id').eq('lead_phone', npChk)
      .gt('created_at', new Date(Date.now() - 30000).toISOString())
      .limit(1).maybeSingle();
    if (recentB) return { error: 'Pesananmu baru saja masuk. Tunggu sebentar sebelum mencoba lagi.' };
  } catch {}

  const { data: trip } = await db.from('trips').select('*').eq('id', tripId).eq('is_published', true).maybeSingle();
  if (!trip) return { error: 'Trip tidak ditemukan / belum dibuka' };
  if (hasDeparted(trip)) return { error: 'Trip ini sudah berangkat. Silakan pilih trip lain.' };

  // Bila peserta mau buat akun: tahan kalau email/No HP sudah terdaftar → suruh login dulu.
  if (password && email) {
    const taken = await checkIdentityTaken({ email, phone });
    if (taken.emailTaken) return { error: 'Email ini sudah terdaftar. Silakan login dulu di menu Masuk, lalu pesan lagi.', needLogin: true };
    if (taken.phoneTaken) return { error: 'No HP ini sudah punya akun. Silakan login dulu di menu Masuk, lalu pesan lagi.', needLogin: true };
  }

  const bd = (trip.price_breakdown && typeof trip.price_breakdown === 'object') ? trip.price_breakdown : {};
  const dp = Number(trip.dp_amount || 0);
  // KHASANAH: harga pokok per tipe kamar SUDAH termasuk biaya wajib (visa/asuransi/handling dll),
  // sama seperti invoice. TEONE tetap pakai pokokPriceForKey (main addon saja).
  const _isKhCheckout = currentBrandCode() === 'khasanah';
  const priceForKey = (k) => pokokPriceForKey(bd, k) + (_isKhCheckout ? khMandatoryForKey(bd, k) : 0);

  // pax_list (per orang, ada nama) → diutamakan. Fallback composition (qty). Fallback single.
  let paxListRaw = [];
  try { const p = JSON.parse((formData.get('pax_list') || '[]').toString()); if (Array.isArray(p)) paxListRaw = p; } catch {}
  let composition = [];
  try { const c = JSON.parse((formData.get('composition') || '[]').toString()); if (Array.isArray(c)) composition = c; } catch {}

  let paxCount = 0, subtotalFull = 0, roomType = null, compStore = [], paxList = [];
  if (paxListRaw.length) {
    const grp = {};
    for (const p of paxListRaw) {
      const price = priceForKey(p.key);
      paxCount += 1;
      subtotalFull += price;
      paxList.push({ key: p.key, label: p.label || p.key, name: (p.name || '').toString().trim(), price });
      grp[p.key] = grp[p.key] || { key: p.key, label: p.label || p.key, qty: 0, price };
      grp[p.key].qty += 1;
    }
    compStore = Object.values(grp);
    roomType = compStore.map((x) => `${x.qty} ${x.label}`).join(', ') || null;
  } else if (composition.length) {
    for (const c of composition) {
      const q = Math.max(parseInt(c.qty) || 0, 0);
      if (q <= 0) continue;
      const price = priceForKey(c.key);
      paxCount += q;
      subtotalFull += price * q;
      compStore.push({ key: c.key, label: c.label || c.key, qty: q, price });
      for (let i = 0; i < q; i++) paxList.push({ key: c.key, label: c.label || c.key, name: '', price });
    }
    roomType = compStore.map((x) => `${x.qty} ${x.label}`).join(', ') || null;
  } else {
    // fallback: tipe kamar tunggal + jumlah pax
    paxCount = Math.max(parseInt(formData.get('pax_count')) || 1, 1);
    roomType = (formData.get('room_type') || '').toString().trim() || null;
    const rk = roomTypeToKey(roomType);
    const unit = (rk ? priceForKey(rk) : 0) || Number(trip.public_price || trip.price || 0);
    subtotalFull = unit * paxCount;
    compStore = [{ key: rk || 'paket', label: roomType || 'Paket', qty: paxCount, price: unit }];
    for (let i = 0; i < paxCount; i++) paxList.push({ key: rk || 'paket', label: roomType || 'Paket', name: '', price: unit });
  }

  if (paxCount < 1) return { error: 'Pilih minimal 1 peserta.' };
  if (seatLeft(trip) < paxCount) return { error: `Seat tidak cukup. Sisa ${seatLeft(trip)} seat.` };

  const dpBase = dp > 0 ? dp * paxCount : Math.round(subtotalFull * 0.2);
  const base = paymentType === 'full' ? subtotalFull : dpBase;
  // Biaya admin TIDAK di-bake ke amount → hanya ditambah saat bayar ONLINE (Midtrans).
  // Transfer manual = tanpa biaya admin.
  const amount = base;
  if (amount <= 0) return { error: 'Harga trip belum di-set. Hubungi admin.' };

  // upsert customer by phone (atau pakai customer dari akun login)
  const np = normPhone(phone);
  let customerId = authCustomerId;
  try {
    if (authCustomerId) {
      // Akun login: JANGAN timpa nama akun dgn nama booking (bisa beda-beda tiap checkout).
      // Isi nama hanya kalau profil akun masih kosong. Email/HP tetap diperbarui.
      const { data: cur } = await db.from('customers').select('name').eq('id', authCustomerId).maybeSingle();
      const patch = { email: email || null, whatsapp: np || null };
      if (!cur?.name || !String(cur.name).trim()) patch.name = name;
      await db.from('customers').update(patch).eq('id', authCustomerId);
    } else {
    const { data: existing } = await db.from('customers').select('id').eq('phone', np).limit(1).maybeSingle();
    if (existing) {
      customerId = existing.id;
      await db.from('customers').update({ name, email: email || null, whatsapp: np }).eq('id', existing.id);
    } else {
      const { data: created } = await db.from('customers').insert({ name, phone: np, whatsapp: np, email: email || null }).select('id').single();
      customerId = created?.id || null;
      }
    }
  } catch (e) { /* customer best-effort */ }

  const prefix = currentBrandCode() === 'khasanah' ? 'KH' : 'TE';
  const orderCode = `${prefix}-${Date.now().toString(36).toUpperCase()}`;

  const { data: booking, error } = await db.from('bookings').insert({
    order_code: orderCode,
    trip_id: tripId,
    customer_id: customerId,
    lead_name: name, lead_phone: np, lead_email: email || null,
    pax_count: paxCount, room_type: roomType,
    amount, payment_type: paymentType, status: 'pending',
    notes: JSON.stringify({ admin_fee: 0, subtotal: subtotalFull, payment_base: base, composition: compStore, pax_list: paxList, include_visa: includeVisa, visa_ready: visaReady, include_asuransi: includeAsuransi, include_evisa: includeEvisa, visa_type: visaType }),
  }).select('id, order_code').single();

  if (error) return { error: 'Gagal membuat booking: ' + error.message };

  // Buat akun peserta (opsional) bila password diisi
  let account = 'none';
  if (password && email) {
    const acc = await createPesertaAccount({ name, email, phone, password, customerId });
    if (acc?.ok) account = acc.status; // 'created' | 'exists'
  }

  return { ok: true, id: booking.id, order_code: booking.order_code, account, email };
}
