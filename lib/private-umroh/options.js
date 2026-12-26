// Umroh Private (khusus Khasanah) — pilihan customer, validasi, dan ringkasan.
// File ini aman dipakai di browser: TIDAK ada harga, kurs, atau margin di sini.

export const EXPERIENCES = [
  { value: 'first', label: 'Umroh pertama' },
  { value: 'repeat', label: 'Sudah pernah umroh' },
];
export const FLIGHTS = [
  { value: 'direct', label: 'Direct', note: 'Terbang langsung' },
  { value: 'transit', label: 'Transit', note: 'Ada pindah pesawat' },
];
// value = kelas hotel: 3, 4, 5 (bukan pelataran), 6 (pelataran), 7 (pelataran + view)
export const HOTELS_MAKKAH = [
  { value: 3, label: 'Bintang 3', note: 'Jarak 500-800 m, 8-10 menit jalan' },
  { value: 4, label: 'Bintang 4', note: 'Jarak 500-700 m, 8-10 menit jalan' },
  { value: 5, label: 'Bintang 5 bukan pelataran' },
  { value: 6, label: 'Bintang 5 pelataran' },
  { value: 7, label: 'Bintang 5 pelataran view Haram' },
];
export const HOTELS_MADINAH = [
  { value: 3, label: 'Bintang 3', note: 'Jarak 300-400 m, 5-6 menit jalan' },
  { value: 4, label: 'Bintang 4', note: 'Jarak 150-300 m, 3-5 menit jalan' },
  { value: 5, label: 'Bintang 5 bukan pelataran' },
  { value: 6, label: 'Bintang 5 pelataran' },
  { value: 7, label: 'Bintang 5 pelataran view Nabawi' },
];
export const ROOM_SIZES = [
  { value: 2, label: '2 orang' },
  { value: 3, label: '3 orang' },
  { value: 4, label: '4 orang' },
];
export const CARS = [
  { value: 'gmc', label: 'GMC', seats: 6, note: 'Sampai 6 kursi' },
  { value: 'hyundai', label: 'Hyundai', seats: 7, note: 'Sampai 7 kursi' },
  { value: 'hiace', label: 'Hiace', seats: 12, note: 'Sampai 12 kursi' },
];
export const INTERCITY = [
  { value: 'train', label: 'Kereta cepat', note: 'Termasuk mobil antar jemput stasiun' },
  { value: 'car', label: 'Mobil private', note: 'Langsung dari hotel ke hotel' },
];
export const MUTHOWIF = {
  umroh: 'Muthowif saat prosesi umroh saja',
  umroh_tour: 'Muthowif umroh dan city tour',
  full: 'Muthowif selama perjalanan',
};
export const ADDONS = [
  { value: 'foto_makkah', label: 'Fotografer di Makkah', note: '1 sesi untuk rombongan' },
  { value: 'foto_madinah', label: 'Fotografer di Madinah', note: '1 sesi untuk rombongan' },
  { value: 'al_ula', label: 'Al Ula', note: 'Jalan seharian dari Madinah' },
  { value: 'jabal_khandamah', label: 'Jabal Khandamah', note: 'Naik mobil dari Makkah' },
  { value: 'taif', label: 'Taif', note: 'Jalan seharian dari Makkah' },
];

export const MAX_AUTO_PAX = 12; // di atas ini dihitung CS
export const LIMITS = { adults: [1, 20], children: [0, 10], infants: [0, 5], nights: [1, 39] };

export const DEFAULT_CHOICES = {
  experience: '', start: '', end: '', fromJakarta: true, city: '', flight: 'direct',
  adults: 2, children: 0, infants: 0,
  nightsMakkah: 5, nightsMadinah: 4, hotelMakkah: 5, hotelMadinah: 5, roomSize: 2,
  tourMakkah: true, tourMadinah: true, car: 'gmc', intercity: 'train',
  muthowif: 'umroh_tour', tourLeader: false, addons: [],
};

const DAY = 86400000;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
function parseIso(v) {
  if (!ISO.test(String(v || ''))) return null;
  const t = Date.parse(`${v}T00:00:00Z`);
  // Tolak tanggal yang tidak ada (mis. 2027-02-31)
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== v ? null : t;
}
export function addDays(iso, n) { return new Date(parseIso(iso) + n * DAY).toISOString().slice(0, 10); }
export function tripNights(c) {
  const a = parseIso(c.start), b = parseIso(c.end);
  return a === null || b === null ? null : Math.round((b - a) / DAY);
}
export function todayJakarta(now = Date.now()) { return new Date(now + 7 * 3600000).toISOString().slice(0, 10); }

export function paxTotal(c) { return c.adults + c.children + c.infants; }
export function seatsNeeded(c) { return paxTotal(c) + 1 + (c.tourLeader ? 1 : 0); } // +1 muthowif
export function carFor(c) { return CARS.find((x) => x.value === c.car) || CARS[0]; }
export function carCount(c) { return Math.ceil(seatsNeeded(c) / carFor(c).seats); }
export function roomCount(c) { return Math.ceil((c.adults + c.children) / c.roomSize); }
export function originLabel(c) { return c.fromJakarta ? 'Jakarta' : String(c.city || '').trim(); }

const has = (list, v) => list.some((x) => x.value === v);
const inRange = (v, [lo, hi]) => Number.isInteger(v) && v >= lo && v <= hi;

// Bersihkan input dari browser jadi bentuk yang pasti (dipakai server sebelum validasi).
export function normalizeChoices(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const int = (v) => (typeof v === 'number' ? v : NaN);
  const out = {
    experience: String(r.experience || ''), start: String(r.start || ''), end: String(r.end || ''),
    fromJakarta: r.fromJakarta === true,
    city: r.fromJakarta === true ? '' : String(r.city || '').replace(/\s+/g, ' ').trim().slice(0, 60),
    flight: String(r.flight || ''),
    adults: int(r.adults), children: int(r.children), infants: int(r.infants),
    nightsMakkah: int(r.nightsMakkah), nightsMadinah: int(r.nightsMadinah),
    hotelMakkah: int(r.hotelMakkah), hotelMadinah: int(r.hotelMadinah), roomSize: int(r.roomSize),
    tourMakkah: r.tourMakkah === true, tourMadinah: r.tourMadinah === true,
    car: String(r.car || ''), intercity: String(r.intercity || ''),
    muthowif: String(r.muthowif || ''), tourLeader: r.tourLeader === true,
    addons: ADDONS.map((a) => a.value).filter((v) => Array.isArray(r.addons) && r.addons.includes(v)),
  };
  return out;
}

// Pesan error per layar (0 = tanggal & jamaah, 1 = hotel, 2-4 = sisanya). null = oke.
export function stepError(step, c, today = todayJakarta()) {
  if (step === 0) {
    if (!has(EXPERIENCES, c.experience)) return 'Pilih dulu, umroh pertama atau sudah pernah.';
    const n = tripNights(c);
    if (n === null) return 'Isi tanggal pergi dan tanggal pulang.';
    if (c.start <= today) return 'Tanggal pergi harus setelah hari ini.';
    if (n <= 0) return 'Tanggal pulang harus setelah tanggal pergi.';
    if (n < 4) return 'Minimal 4 malam perjalanan.';
    if (n > 40) return 'Maksimal 40 malam perjalanan.';
    if (!originLabel(c)) return 'Ketik dulu kota berangkatnya.';
    if (!has(FLIGHTS, c.flight)) return 'Pilih maskapai direct atau transit.';
    if (!inRange(c.adults, LIMITS.adults) || !inRange(c.children, LIMITS.children) || !inRange(c.infants, LIMITS.infants)) return 'Jumlah jamaah tidak valid.';
  }
  if (step === 1) {
    if (!has(HOTELS_MAKKAH, c.hotelMakkah) || !has(HOTELS_MADINAH, c.hotelMadinah) || !has(ROOM_SIZES, c.roomSize)) return 'Pilih hotel dan isi kamarnya.';
    if (!inRange(c.nightsMakkah, LIMITS.nights) || !inRange(c.nightsMadinah, LIMITS.nights)) return 'Jumlah malam tidak valid.';
    // Satu malam dihitung untuk perjalanan pesawat.
    const left = tripNights(c) - 1 - c.nightsMakkah - c.nightsMadinah;
    if (left > 0) return `Masih kurang ${left} malam dari tanggalmu.`;
    if (left < 0) return `Kelebihan ${-left} malam dari tanggalmu.`;
  }
  if (step === 2 && (!has(CARS, c.car) || !has(INTERCITY, c.intercity))) return 'Pilih mobilnya dulu.';
  if (step === 3) {
    if (!Object.prototype.hasOwnProperty.call(MUTHOWIF, c.muthowif)) return 'Pilih muthowifnya dulu.';
    if (c.muthowif === 'umroh_tour' && !c.tourMakkah && !c.tourMadinah) return 'Pilih muthowifnya dulu.';
  }
  return null;
}
export function firstError(c, today) {
  for (let s = 0; s < 5; s += 1) { const e = stepError(s, c, today); if (e) return e; }
  return null;
}

export function fmtTanggal(iso) {
  const t = parseIso(iso);
  return t === null ? '-' : new Date(t).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
// "26 Des 2026, 19.40 WIB"
export function fmtJam(iso) {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? '-' : `${new Date(t).toLocaleString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })} WIB`;
}
// true kalau tiketnya dihitung langsung dari kota customer, bukan dari Jakarta
export function ticketFromCity(c, t) { return !c.fromJakarta && !!t?.origin && t.origin !== 'CGK'; }
export function rupiah(n) { return `Rp${Math.round(Number(n) || 0).toLocaleString('id-ID')}`; }

const lower = (list, v) => (list.find((x) => x.value === v)?.label || '-').replace('Bintang', 'bintang');
export function tourLabel(c) {
  if (c.tourMakkah && c.tourMadinah) return 'Makkah dan Madinah';
  return c.tourMakkah ? 'Makkah' : c.tourMadinah ? 'Madinah' : 'Tidak pakai';
}
// Ringkasan yang sama dipakai di layar customer, Request Trip, dan pesan WA.
export function summaryRows(c) {
  const rows = [
    ['Berangkat dari', originLabel(c)],
    ['Maskapai', FLIGHTS.find((x) => x.value === c.flight)?.label || '-'],
    ['Tanggal', `${fmtTanggal(c.start)} - ${fmtTanggal(c.end)}`],
    ['Jamaah', [`${c.adults} dewasa`, c.children && `${c.children} anak`, c.infants && `${c.infants} infant`].filter(Boolean).join(', ')],
    ['Pengalaman', EXPERIENCES.find((x) => x.value === c.experience)?.label || '-'],
    ['Makkah', `${c.nightsMakkah} malam, ${lower(HOTELS_MAKKAH, c.hotelMakkah)}`],
    ['Madinah', `${c.nightsMadinah} malam, ${lower(HOTELS_MADINAH, c.hotelMadinah)}`],
    ['Kamar', `${roomCount(c)} kamar isi ${c.roomSize}`],
    ['City tour', tourLabel(c)],
    ['Transport', `${carCount(c)} ${carFor(c).label}${c.intercity === 'train' ? ' dan kereta cepat' : ', Madinah ke Makkah naik mobil'}`],
    ['Pendamping', `${MUTHOWIF[c.muthowif] || '-'}${c.tourLeader ? ', tour leader' : ''}`],
  ];
  if (c.addons.length) rows.push(['Tambahan', c.addons.map((v) => ADDONS.find((a) => a.value === v)?.label).filter(Boolean).join(', ')]);
  return rows;
}
export function manualText(reason) {
  if (reason === 'group') return `Rombongan di atas ${MAX_AUTO_PAX} orang dihitung langsung oleh CS`;
  if (reason === 'period') return 'Harga hotel untuk tanggal ini dihitung langsung oleh CS';
  return 'Harga untuk pilihan ini dihitung langsung oleh CS';
}
export function waMessage(name, c, est, id) {
  return [
    `Assalamualaikum, saya ${name}. Saya sudah isi estimasi umroh private di web${id ? ` (request #${id})` : ''}.`, '',
    `Tanggal: ${fmtTanggal(c.start)} - ${fmtTanggal(c.end)}`,
    `Berangkat dari: ${originLabel(c)}, ${c.flight}`,
    `Jamaah: ${paxTotal(c)} orang`,
    `Makkah ${c.nightsMakkah} malam, Madinah ${c.nightsMadinah} malam`,
    `Estimasi: ${est.manual ? 'minta dihitung CS' : `${rupiah(est.adult)} per orang dewasa`}`, '',
    'Mohon dibantu untuk lanjut.',
  ].join('\n');
}

// ============ ISI AWAL PDF PENAWARAN (bisa diubah tim per request) ============
export function defaultOfferIncluded(c, fare) {
  const car = carFor(c).label;
  return [
    `Tiket pesawat PP ${c.flight} dari ${ticketFromCity(c, fare) ? originLabel(c) : 'Jakarta'}`,
    'Visa umroh',
    `Hotel di Makkah dan Madinah, kamar isi ${c.roomSize}`,
    `Mobil private ${car} untuk bandara dan hotel`,
    c.intercity === 'train' ? 'Kereta cepat Madinah ke Makkah, termasuk antar jemput stasiun' : `Mobil private ${car} dari Madinah ke Makkah`,
    c.tourMakkah || c.tourMadinah ? `City tour ${tourLabel(c)}` : null,
    MUTHOWIF[c.muthowif],
    c.tourLeader ? 'Tour leader dari Indonesia' : null,
    'Handling',
    ...ADDONS.filter((a) => c.addons.includes(a.value)).map((a) => a.label),
  ].filter(Boolean).join('\n');
}
export function defaultOfferExcluded(c, fare) {
  return [c.fromJakarta || ticketFromCity(c, fare) ? null : `Tiket ${originLabel(c)} - Jakarta PP`, 'Pengeluaran pribadi', 'Tour dan layanan lain di luar daftar di atas'].filter(Boolean).join('\n');
}
export function defaultOfferNote() {
  return 'Harga berlaku 3 hari sejak tanggal penawaran ini. Harga dan jadwal penerbangan dapat berubah sampai ada konfirmasi pemesanan.';
}
// "10 - 20 Januari 2027", atau lengkap kalau beda bulan
export function rentangTanggal(a, b) {
  const f = (iso, o) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('id-ID', { timeZone: 'UTC', ...o });
  const full = { day: 'numeric', month: 'long', year: 'numeric' };
  if (a.slice(0, 7) === b.slice(0, 7)) return `${Number(a.slice(8))} - ${f(b, full)}`;
  return `${f(a, a.slice(0, 4) === b.slice(0, 4) ? { day: 'numeric', month: 'long' } : full)} - ${f(b, full)}`;
}
export function hotelText(c, city) {
  return city === 'makkah'
    ? `Makkah ${c.nightsMakkah} malam, ${lower(HOTELS_MAKKAH, c.hotelMakkah)}`
    : `Madinah ${c.nightsMadinah} malam, ${lower(HOTELS_MADINAH, c.hotelMadinah)}`;
}
