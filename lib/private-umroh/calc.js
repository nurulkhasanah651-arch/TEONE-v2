// Umroh Private (khusus Khasanah) — daftar harga yang diisi tim + rumus estimasi.
// Hanya dipakai di server dan halaman tim. Angkanya ada di database, bukan di kode.
import { addDays, ADDONS, carCount, carFor, HOTELS_MADINAH, HOTELS_MAKKAH, MAX_AUTO_PAX, paxTotal, roomCount, tripNights } from './options.js';

const CAR_ITEMS = [
  ['1', 'Bandara Madinah ke hotel'], ['2', 'City tour Madinah'], ['3', 'City tour Makkah'],
  ['4', 'Hotel Makkah ke Jeddah'], ['5', 'Antar jemput stasiun'], ['6', 'Madinah ke Makkah'],
];
const hotelItems = (city, view) => [
  [`${city}3`, 'Bintang 3'], [`${city}4`, 'Bintang 4'], [`${city}5`, 'Bintang 5 bukan pelataran'],
  [`${city}6`, 'Bintang 5 pelataran'], [`${city}7`, `Bintang 5 pelataran view ${view}`],
];
// scope: 'month' = key@YYYY-MM, 'period' = key@idPeriode, tanpa scope = satu harga
export const PRICE_SECTIONS = [
  { key: 'ticket_direct', label: 'Tiket direct', unit: 'Rupiah per orang dewasa, per bulan berangkat', scope: 'month', items: [['td', 'Tiket direct']] },
  { key: 'ticket_transit', label: 'Tiket transit', unit: 'Rupiah per orang dewasa, per bulan berangkat', scope: 'month', items: [['tt', 'Tiket transit']] },
  { key: 'hotel_makkah', label: 'Hotel Makkah', unit: 'SAR per kamar per malam', scope: 'period', items: hotelItems('k', 'Haram') },
  { key: 'hotel_madinah', label: 'Hotel Madinah', unit: 'SAR per kamar per malam', scope: 'period', items: hotelItems('d', 'Nabawi') },
  { key: 'gmc', label: 'Mobil GMC', unit: 'SAR per mobil', items: CAR_ITEMS.map(([k, l]) => [`g${k}`, l]) },
  { key: 'hyundai', label: 'Mobil Hyundai', unit: 'SAR per mobil', items: CAR_ITEMS.map(([k, l]) => [`h${k}`, l]) },
  { key: 'hiace', label: 'Mobil Hiace', unit: 'SAR per mobil', items: CAR_ITEMS.map(([k, l]) => [`i${k}`, l]) },
  { key: 'crew', label: 'Muthowif dan TL', unit: 'Per rombongan', items: [['mu', 'Muthowif prosesi umroh, SAR'], ['mc', 'Muthowif per city tour, SAR'], ['mf', 'Muthowif selama perjalanan per hari, SAR'], ['th', 'Fee TL per hari, rupiah']] },
  { key: 'person', label: 'Visa, kereta, handling, perlengkapan', unit: 'Rupiah per orang, handling dalam SAR per orang', items: [['vi', 'Visa'], ['kc', 'Kereta cepat'], ['hs', 'Handling, SAR'], ['pk', 'Perlengkapan dan lainnya']] },
  { key: 'infant', label: 'Harga infant', unit: 'Rupiah per infant, harga jadi yang dilihat customer. Sudah termasuk tiket dan visa.', items: [['bd', 'Infant direct'], ['bt', 'Infant transit']] },
  { key: 'addon', label: 'Tambahan', unit: 'Per rombongan', items: [['fm', 'Fotografer Makkah, rupiah'], ['fd', 'Fotografer Madinah, rupiah'], ['au', 'Al Ula, SAR per mobil'], ['jk', 'Jabal Khandamah, SAR per mobil'], ['ta', 'Taif, SAR per mobil']] },
  { key: 'rate', label: 'Kurs dan margin', unit: 'Hanya owner dan accounting', restricted: true, items: [['ku', 'Kurs 1 SAR, rupiah'], ['mg', 'Margin, persen']] },
];
export const RESTRICTED_KEYS = PRICE_SECTIONS.filter((s) => s.restricted).flatMap((s) => s.items.map((i) => i[0]));

// Kembalikan { section, item } untuk key harga yang sah, atau null.
export function parsePriceKey(key) {
  const [base, scope, extra] = String(key || '').split('@');
  if (extra !== undefined) return null;
  const section = PRICE_SECTIONS.find((s) => s.items.some((i) => i[0] === base));
  if (!section) return null;
  if (section.scope === 'month' ? !/^\d{4}-(0[1-9]|1[0-2])$/.test(scope || '') : section.scope === 'period' ? !/^\d{1,12}$/.test(scope || '') : scope !== undefined) return null;
  return { section, base, scope: scope ?? null };
}

// "18.000.000" jadi 18000000, "10,5" jadi 10.5, selain angka jadi null
export function parseAngka(t) {
  const s = String(t).trim();
  if (!/^(\d+|\d{1,3}(\.\d{3})+)(,\d{1,2})?$/.test(s)) return null;
  return Number(s.replace(/\./g, '').replace(',', '.'));
}
export const fmtAngka = (v) => (typeof v === 'number' ? v.toLocaleString('id-ID', { maximumFractionDigits: 2 }) : '');

const ceil100k = (n) => Math.ceil(Math.round(n) / 100000) * 100000;
const CAR_PREFIX = { gmc: 'g', hyundai: 'h', hiace: 'i' };

// ============ LEMBAR HPP ============
// Satu request = satu lembar: baris biaya dengan jumlah dari pilihan customer dan harga dari Set Private Umroh.
// scope: 'shared' dibagi semua dewasa dan anak, 'person' per dewasa dan anak, 'adult'/'child' = tiket.
// price null = belum diisi. Infant memakai harga jual sendiri, tidak masuk HPP.
// fare = harga tiket live per orang (lihat live-fare.js). Kalau null, tiket memakai tabel tim.
export function buildSheet(c, prices, periods, fare = null) {
  const p = (key) => { const v = prices[key]; return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null; };
  const lines = [];
  const add = (id, label, scope, cur, qty, unit, price) => { if (qty > 0) lines.push({ id, label, scope, cur, qty, unit, price }); };
  const payers = c.adults + c.children, rooms = roomCount(c), cars = carCount(c), train = c.intercity === 'train';

  // Hotel: Madinah dulu, lalu Makkah. Tiap malam masuk ke periodenya sendiri.
  const nights = new Map(), names = []; let noPeriod = false;
  for (let i = 0; i < c.nightsMadinah + c.nightsMakkah; i += 1) {
    const day = addDays(c.start, i);
    const per = periods.find((x) => day >= x.start_date && day <= x.end_date);
    if (!per) noPeriod = true; else if (!names.includes(per.name)) names.push(per.name);
    const base = i < c.nightsMadinah ? `d${c.hotelMadinah}` : `k${c.hotelMakkah}`;
    const key = `${base}@${per ? per.id : 'none'}`;
    const cur = nights.get(key) || { base, name: per?.name || null, n: 0 };
    cur.n += 1; nights.set(key, cur);
  }
  for (const [key, h] of nights) {
    const madinah = h.base[0] === 'd';
    const kelas = (madinah ? HOTELS_MADINAH : HOTELS_MAKKAH).find((x) => x.value === Number(h.base.slice(1)))?.label.replace('Bintang', 'bintang');
    const label = `Hotel ${madinah ? 'Madinah' : 'Makkah'} ${kelas}${h.name ? `, ${h.name}` : ', belum ada periodenya'}`, price = h.name ? p(key) : null;
    add(key, label, 'shared', 'SAR', h.n * rooms, `${h.n} malam x ${rooms} kamar`, price);
    // Tour leader dapat satu kamar sendiri di hotel yang sama.
    if (c.tourLeader) add(`tl_${key}`, `Kamar tour leader, ${label}`, 'shared', 'SAR', h.n, `${h.n} malam x 1 kamar`, price);
  }

  const car = carFor(c).label, q = (n) => `${CAR_PREFIX[c.car]}${n}`, route = (n) => CAR_ITEMS.find((x) => x[0] === String(n))[1];
  for (const n of [1, c.tourMadinah && 2, c.tourMakkah && 3, 4, train ? 5 : 6].filter(Boolean)) add(q(n), `${car}, ${route(n)}`, 'shared', 'SAR', cars, `${cars} mobil`, p(q(n)));

  const days = tripNights(c) + 1;
  if (c.muthowif === 'full') { add('mf', 'Muthowif selama perjalanan', 'shared', 'SAR', days, `${days} hari`, p('mf')); } else {
    add('mu', 'Muthowif prosesi umroh', 'shared', 'SAR', 1, '1 rombongan', p('mu'));
    const t = (c.tourMakkah ? 1 : 0) + (c.tourMadinah ? 1 : 0);
    if (c.muthowif === 'umroh_tour') add('mc', 'Muthowif city tour', 'shared', 'SAR', t, `${t} city tour`, p('mc'));
  }
  const ticketKey = `${c.flight === 'direct' ? 'td' : 'tt'}@${c.start.slice(0, 7)}`, ticket = fare ? fare.price : p(ticketKey);
  if (c.tourLeader) {
    add('th', 'Fee tour leader', 'shared', 'IDR', days, `${days} hari`, p('th'));
    add('tl_ticket', 'Tiket tour leader', 'shared', 'IDR', 1, '1 orang', ticket);
    add('tl_visa', 'Visa tour leader', 'shared', 'IDR', 1, '1 orang', p('vi'));
    if (train) add('tl_train', 'Kereta cepat tour leader', 'shared', 'IDR', 1, '1 orang', p('kc'));
  }
  const ADDON_LINES = { foto_makkah: ['fm', 'IDR'], foto_madinah: ['fd', 'IDR'], al_ula: ['au', 'SAR'], jabal_khandamah: ['jk', 'SAR'], taif: ['ta', 'SAR'] };
  for (const a of ADDONS) {
    if (!c.addons.includes(a.value)) continue;
    const [key, cur] = ADDON_LINES[a.value];
    add(key, a.label, 'shared', cur, cur === 'SAR' ? cars : 1, cur === 'SAR' ? `${cars} mobil` : '1 sesi', p(key));
  }
  add('ticket_adult', `Tiket ${c.flight} dewasa`, 'adult', 'IDR', c.adults, `${c.adults} orang`, ticket);
  add('ticket_child', `Tiket ${c.flight} anak`, 'child', 'IDR', c.children, `${c.children} orang`, ticket === null ? null : ticket * 0.75);
  add('vi', 'Visa', 'person', 'IDR', payers, `${payers} orang`, p('vi'));
  if (train) add('kc', 'Kereta cepat', 'person', 'IDR', payers, `${payers} orang`, p('kc'));
  add('hs', 'Handling', 'person', 'SAR', payers, `${payers} orang`, p('hs'));
  add('pk', 'Perlengkapan dan lainnya', 'person', 'IDR', payers, `${payers} orang`, p('pk'));

  return {
    version: 1, adults: c.adults, children: c.children, infants: c.infants, lines, custom: [],
    kurs: p('ku') || null, margin: p('mg'), infantPrice: c.infants ? p(c.flight === 'direct' ? 'bd' : 'bt') : 0,
    periods: names, noPeriod, fare,
  };
}

// Hitung lembar HPP. Kalau ada yang belum diisi, hanya daftar "missing" yang dikembalikan.
export function sheetResult(sheet) {
  const rows = [...sheet.lines, ...(sheet.custom || [])];
  const missing = rows.filter((l) => typeof l.price !== 'number').map((l) => l.label);
  if (!sheet.kurs) missing.push('Kurs');
  if (typeof sheet.margin !== 'number') missing.push('Margin');
  if (sheet.infants && typeof sheet.infantPrice !== 'number') missing.push('Harga infant');
  if (missing.length) return { complete: false, missing };
  const idr = (l) => l.price * (l.cur === 'SAR' ? sheet.kurs : 1);
  const sum = (scope, withQty) => rows.filter((l) => l.scope === scope).reduce((t, l) => t + idr(l) * (withQty ? l.qty : 1), 0);
  const payers = sheet.adults + sheet.children; // infant tidak ikut membagi biaya bersama
  const land = sum('shared', true) / payers + sum('person'), factor = 1 + sheet.margin / 100;
  const hppAdult = land + sum('adult'), hppChild = sheet.children ? land + sum('child') : 0;
  const adult = ceil100k(hppAdult * factor), child = sheet.children ? ceil100k(hppChild * factor) : 0, infant = sheet.infants ? sheet.infantPrice : 0;
  const hppTotal = hppAdult * sheet.adults + hppChild * sheet.children;
  return {
    complete: true, missing: [], adult, child, infant,
    total: adult * sheet.adults + child * sheet.children + infant * sheet.infants,
    hppAdult: Math.round(hppAdult), hppChild: Math.round(hppChild), hppTotal: Math.round(hppTotal),
    profit: Math.round(adult * sheet.adults + child * sheet.children - hppTotal),
  };
}

// c = pilihan customer yang sudah divalidasi, prices = { key: angka }, periods = [{ id, name, start_date, end_date }]
// "sheet" hanya untuk tim, jangan pernah dikirim ke browser customer.
export function calcEstimate(c, prices, periods, fare = null) {
  const sheet = buildSheet(c, prices, periods, fare);
  if (paxTotal(c) > MAX_AUTO_PAX) return { manual: true, reason: 'group', sheet };
  if (sheet.noPeriod) return { manual: true, reason: 'period', sheet };
  const r = sheetResult(sheet);
  if (!r.complete) return { manual: true, reason: 'price', missing: r.missing, sheet };
  return { manual: false, adult: r.adult, child: r.child, infant: r.infant, total: r.total, periods: sheet.periods, ticket: ticketInfo(fare), sheet };
}

// Maskapai dan jam cek boleh dilihat customer, harga tiketnya tidak.
export function ticketInfo(fare) { return fare ? { airline: fare.airline, checked_at: fare.checked_at, origin: fare.origin } : null; }

// Hanya angka yang boleh dilihat customer.
export function publicEstimate(e) {
  if (e.manual) return { manual: true, reason: e.reason };
  return { manual: false, adult: e.adult, child: e.child, infant: e.infant, total: e.total, ...(e.ticket ? { ticket: e.ticket } : {}) };
}
