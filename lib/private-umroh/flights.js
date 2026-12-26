// Umroh Private (khusus Khasanah): harga tiket dari Google Flights lewat SerpApi. HANYA DILIHAT, tidak ada pemesanan.
// Hanya dipakai di server. Kuncinya ada di env SERPAPI_API_KEY, bukan di kode.
//
// Rute mengikuti form: berangkat ke Madinah, pulang dari Jeddah.
// Selalu dicari untuk 1 dewasa, jadi harganya pasti per orang dan satu hasil bisa dipakai semua ukuran rombongan.

export const ARRIVAL = 'MED', RETURN_FROM = 'JED';
export const MAX_DAYS_AHEAD = 330; // jadwal maskapai umumnya baru dibuka sekitar 11 bulan
// Harga yang jauh dari tabel tim dianggap salah baca (misalnya hanya satu arah), jadi tabel yang dipakai.
export const MIN_RATIO = 0.45, MAX_RATIO = 3;

const CITY_AIRPORT = [
  ['CGK', 'jakarta', 'tangerang', 'bekasi', 'depok', 'bogor'], ['SUB', 'surabaya', 'sidoarjo'], ['YIA', 'yogyakarta', 'jogja', 'jogjakarta', 'yogya'],
  ['SOC', 'solo', 'surakarta'], ['SRG', 'semarang'], ['KNO', 'medan'], ['BTJ', 'aceh', 'banda aceh'], ['PDG', 'padang'], ['PKU', 'pekanbaru'],
  ['BTH', 'batam'], ['PLM', 'palembang'], ['DPS', 'denpasar', 'bali'], ['LOP', 'lombok', 'mataram'], ['UPG', 'makassar'],
  ['BPN', 'balikpapan'], ['BDJ', 'banjarmasin'], ['PNK', 'pontianak'], ['MDC', 'manado'],
];
// null = kota tidak dikenal, customer tetap dihitung dari Jakarta seperti biasa.
export function originAirport(c) {
  if (c.fromJakarta) return 'CGK';
  const city = String(c.city || '').toLowerCase().replace(/^kota\s+/, '').trim();
  return CITY_AIRPORT.find((x) => x.slice(1).includes(city))?.[0] || null;
}

// { key, origin, start, end, mode } atau null kalau tanggalnya terlalu jauh.
export function fareQuery(c, today) {
  if ((Date.parse(c.end) - Date.parse(today)) / 86400000 > MAX_DAYS_AHEAD) return null;
  const origin = originAirport(c) || 'CGK';
  return { key: [origin, c.start, c.end, c.flight].join('|'), origin, start: c.start, end: c.end, mode: c.flight };
}

export function searchUrl(q, apiKey) {
  const u = new URL('https://serpapi.com/search.json');
  const p = {
    engine: 'google_flights', type: '3', currency: 'IDR', hl: 'id', gl: 'id', adults: '1', travel_class: '1', sort_by: '2',
    stops: q.mode === 'direct' ? '1' : '0',
    multi_city_json: JSON.stringify([
      { departure_id: q.origin, arrival_id: ARRIVAL, date: q.start }, { departure_id: RETURN_FROM, arrival_id: q.origin, date: q.end },
    ]),
    api_key: apiKey,
  };
  for (const [k, v] of Object.entries(p)) u.searchParams.set(k, v);
  return u;
}

const text = (v, n) => String(v ?? '').replace(/[^\p{L}\p{N} .,&()'/:-]/gu, '').trim().slice(0, n);

// Pilih yang termurah dari semua maskapai. null = tidak ada penerbangan yang cocok.
export function pickFare(json, q) {
  const cur = json?.search_parameters?.currency;
  if (cur && cur !== 'IDR') return null;
  const list = [...(Array.isArray(json?.best_flights) ? json.best_flights : []), ...(Array.isArray(json?.other_flights) ? json.other_flights : [])];
  let best = null;
  for (const o of list) {
    const legs = Array.isArray(o?.flights) ? o.flights : [];
    if (!legs.length || typeof o.price !== 'number' || !Number.isFinite(o.price) || o.price <= 0) continue;
    if (legs[0].departure_airport?.id !== q.origin || legs[legs.length - 1].arrival_airport?.id !== ARRIVAL) continue;
    if (q.mode === 'direct' ? legs.length > 1 : legs.length < 2) continue;
    if (!best || o.price < best.price) best = { price: Math.round(o.price), legs };
  }
  if (!best) return null;
  const uniq = (a) => [...new Set(a.filter(Boolean))];
  return {
    price: best.price,
    airline: uniq(best.legs.map((l) => text(l.airline, 40))).slice(0, 3).join(' dan ') || 'Maskapai tidak disebut',
    flights: uniq(best.legs.map((l) => text(l.flight_number, 12))).slice(0, 4).join(', '),
    via: uniq(best.legs.slice(0, -1).map((l) => text(l.arrival_airport?.id, 4))).join(', '),
  };
}

export function plausible(price, reference) {
  return !reference || (price >= reference * MIN_RATIO && price <= reference * MAX_RATIO);
}
