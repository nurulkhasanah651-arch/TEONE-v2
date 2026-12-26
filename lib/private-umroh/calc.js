// Umroh Private (khusus Khasanah) — daftar harga yang diisi tim + rumus estimasi.
// Hanya dipakai di server dan halaman tim. Angkanya ada di database, bukan di kode.
import { addDays, carCount, carFor, MAX_AUTO_PAX, paxTotal, roomCount, tripNights } from './options.js';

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
  { key: 'crew', label: 'Muthowif dan TL', unit: 'Per rombongan', items: [['mu', 'Muthowif prosesi umroh, SAR'], ['mc', 'Muthowif per city tour, SAR'], ['mf', 'Muthowif selama perjalanan per hari, SAR'], ['tf', 'Fee TL per trip, rupiah']] },
  { key: 'person', label: 'Visa, kereta, perlengkapan', unit: 'Rupiah per orang', items: [['vi', 'Visa'], ['kc', 'Kereta cepat'], ['pk', 'Perlengkapan dan lainnya']] },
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

const ceil100k = (n) => Math.ceil(Math.round(n) / 100000) * 100000;
const CAR_PREFIX = { gmc: 'g', hyundai: 'h', hiace: 'i' };

// c = pilihan customer yang sudah divalidasi, prices = { key: angka }, periods = [{ id, name, start_date, end_date }]
export function calcEstimate(c, prices, periods) {
  if (paxTotal(c) > MAX_AUTO_PAX) return { manual: true, reason: 'group' };

  const used = {}, missing = [];
  const p = (key) => {
    const v = prices[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) { if (!missing.includes(key)) missing.push(key); return 0; }
    used[key] = v; return v;
  };

  // Hotel: Madinah dulu, lalu Makkah. Tiap malam pakai harga periodenya sendiri.
  const names = []; let noPeriod = false; let hotelSar = 0;
  for (let i = 0; i < c.nightsMadinah + c.nightsMakkah; i += 1) {
    const day = addDays(c.start, i);
    const per = periods.find((x) => day >= x.start_date && day <= x.end_date);
    if (!per) { noPeriod = true; continue; }
    if (!names.includes(per.name)) names.push(per.name);
    hotelSar += i < c.nightsMadinah ? p(`d${c.hotelMadinah}@${per.id}`) : p(`k${c.hotelMakkah}@${per.id}`);
  }
  hotelSar *= roomCount(c);

  const cars = carCount(c), q = (n) => p(`${CAR_PREFIX[c.car]}${n}`);
  const train = c.intercity === 'train';
  const carSar = cars * (q(1) + q(4) + (c.tourMadinah ? q(2) : 0) + (c.tourMakkah ? q(3) : 0) + (train ? q(5) : q(6)));
  const tours = (c.tourMakkah ? 1 : 0) + (c.tourMadinah ? 1 : 0);
  const guideSar = c.muthowif === 'full' ? p('mf') * (tripNights(c) + 1) : p('mu') + (c.muthowif === 'umroh_tour' ? p('mc') * tours : 0);

  const ticket = p(`${c.flight === 'direct' ? 'td' : 'tt'}@${c.start.slice(0, 7)}`);
  const perPerson = p('vi') + (train ? p('kc') : 0);
  const leaderIdr = c.tourLeader ? p('tf') + ticket + perPerson : 0;
  let addonSar = 0, addonIdr = 0;
  for (const a of c.addons) {
    if (a === 'foto_makkah') addonIdr += p('fm');
    if (a === 'foto_madinah') addonIdr += p('fd');
    if (a === 'al_ula') addonSar += p('au') * cars;
    if (a === 'jabal_khandamah') addonSar += p('jk') * cars;
    if (a === 'taif') addonSar += p('ta') * cars;
  }
  const kurs = p('ku'), margin = p('mg'), gear = p('pk');
  const infant = c.infants ? p(c.flight === 'direct' ? 'bd' : 'bt') : 0;

  if (noPeriod) return { manual: true, reason: 'period' };
  if (kurs === 0 && !missing.includes('ku')) missing.push('ku');
  if (missing.length) return { manual: true, reason: 'price', missing };

  const payers = c.adults + c.children; // infant tidak ikut membagi biaya bersama
  const shared = ((hotelSar + carSar + guideSar + addonSar) * kurs + leaderIdr + addonIdr) / payers;
  const land = shared + perPerson + gear, factor = 1 + margin / 100;
  const adult = ceil100k((land + ticket) * factor);
  const child = ceil100k((land + ticket * 0.75) * factor);
  return {
    manual: false, adult, child, infant,
    total: adult * c.adults + child * c.children + infant * c.infants,
    periods: names,
    // Khusus tim, jangan pernah dikirim ke browser customer:
    internal: { hotelSar, carSar, guideSar, addonSar, addonIdr, leaderIdr, ticket, perPerson, gear, kurs, margin, payers, costAdult: Math.round(land + ticket), prices: used },
  };
}

// Hanya angka yang boleh dilihat customer.
export function publicEstimate(e) {
  if (e.manual) return { manual: true, reason: e.reason };
  return { manual: false, adult: e.adult, child: e.child, infant: e.infant, total: e.total };
}
