// Ambil harga tiket: dari simpanan kalau masih baru, kalau tidak dari SerpApi. Server saja.
// Setiap pencarian dicatat di private_umroh_fares. Tanpa tabel itu tidak ada pencarian, karena kuotanya tidak bisa dijaga.
import { fareQuery, pickFare, plausible, searchUrl } from './flights.js';
import { todayJakarta } from './options.js';

const HOUR = 3600000;
export const FRESH_MS = 6 * HOUR;           // harga dipakai ulang selama 6 jam
const RETRY_MS = 1 * HOUR;                  // pencarian yang gagal tidak diulang selama 1 jam
const DAILY_LIMIT = 25;
const TIMEOUT_MS = 12000;
const monthlyLimit = () => { const n = Number(process.env.SERPAPI_MONTHLY_LIMIT); return Number.isInteger(n) && n > 0 ? n : 240; }; // paket gratis 250

export const liveFareOn = () => !!process.env.SERPAPI_API_KEY;

const shape = (r, q) => ({ price: Number(r.price), airline: r.airline, flights: r.flights || '', via: r.via || '', origin: q.origin, checked_at: r.created_at });

// opts: search = boleh mencari baru, maxAge = umur simpanan yang masih dipakai, reference = harga tabel tim untuk cek kewajaran.
// Tidak pernah melempar error: null berarti pakai tabel harga.
export async function getLiveFare(client, c, { search = false, maxAge = FRESH_MS, reference = null } = {}) {
  try {
    if (!liveFareOn() || !client) return null;
    const q = fareQuery(c, todayJakarta());
    if (!q) return null;
    const now = Date.now();
    const last = await client.from('private_umroh_fares').select('status, price, airline, flights, via, created_at').eq('key', q.key).order('created_at', { ascending: false }).limit(5);
    if (last.error) return null;
    const age = (r) => now - Date.parse(r.created_at), rows = last.data || [];
    const hit = rows.find((r) => r.status === 'ok' && age(r) < maxAge);
    if (hit) return plausible(Number(hit.price), reference) ? shape(hit, q) : null;
    if (!search || (rows[0] && rows[0].status !== 'ok' && age(rows[0]) < RETRY_MS)) return null;

    // Kuota: batas harian, batas bulanan, dan berhenti 1 jam kalau SerpApi menolak.
    const count = (from) => client.from('private_umroh_fares').select('id', { count: 'exact', head: true }).gte('created_at', from);
    const [day, month, blocked] = await Promise.all([
      count(new Date(now - 24 * HOUR).toISOString()), count(`${new Date(now).toISOString().slice(0, 7)}-01T00:00:00Z`),
      client.from('private_umroh_fares').select('id').eq('status', 'quota').gte('created_at', new Date(now - HOUR).toISOString()).limit(1),
    ]);
    if (day.error || month.error || blocked.error || typeof day.count !== 'number' || typeof month.count !== 'number') return null;
    if (day.count >= DAILY_LIMIT || month.count >= monthlyLimit() || blocked.data?.length) return null;

    // Dicatat dulu sebelum mencari, supaya pencarian yang terputus tetap terhitung.
    const ins = await client.from('private_umroh_fares').insert({ key: q.key, status: 'pending' }).select('id, created_at').single();
    if (ins.error) return null;
    const row = await runSearch(q);
    const saved = await client.from('private_umroh_fares').update(row).eq('id', ins.data.id);
    if (saved.error) console.error('[private-umroh] harga tiket tidak tersimpan', saved.error.message);
    if (row.status !== 'ok' || !plausible(row.price, reference)) return null;
    return shape({ ...row, created_at: ins.data.created_at }, q);
  } catch (e) { console.error('[private-umroh] harga tiket live gagal', e?.name || 'error'); return null; }
}

async function runSearch(q) {
  try {
    const res = await fetch(searchUrl(q, process.env.SERPAPI_API_KEY), { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if ([401, 403, 429].includes(res.status)) return { status: 'quota' };
    if (!res.ok) return { status: 'error' };
    const fare = pickFare(await res.json(), q);
    return fare ? { status: 'ok', ...fare } : { status: 'none' };
  } catch { return { status: 'error' }; } // jangan cetak error aslinya: alamatnya memuat kunci
}
