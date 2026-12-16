// Ambil SEMUA baris dari sebuah query (paginasi server-side via .range), bukan terpotong 1000.
// Dipakai untuk komputasi agregat (total kas, ringkasan) agar akurat & tahan skala.
// makeQuery: fungsi yang mengembalikan query Supabase BARU tiap dipanggil, mis. () => supabase.from('x').select('a,b')
//
// PERF: halaman pertama diambil dulu; kalau penuh, halaman berikutnya diambil PARALEL
// per gelombang (`parallel` request sekaligus), bukan satu-satu berurutan.
// Tabel 5.000 baris: dulu 6 round-trip berurutan, sekarang 1 + 2 gelombang.
export async function fetchAll(makeQuery, { chunk = 1000, max = 500000, parallel = 4 } = {}) {
  const out = [];
  const page = (from) => makeQuery().range(from, from + chunk - 1);

  const first = await page(0);
  if (first.error) return [];
  if (!first.data || first.data.length === 0) return out;
  out.push(...first.data);
  if (first.data.length < chunk) return out;

  let from = chunk;
  while (out.length < max) {
    const offsets = [];
    for (let i = 0; i < parallel && from + i * chunk < max; i++) offsets.push(from + i * chunk);
    if (!offsets.length) break;
    const results = await Promise.all(offsets.map(page));
    let done = false;
    for (const { data, error } of results) {
      // Sama seperti sebelumnya: error di tengah jalan -> kembalikan yang sudah terkumpul.
      if (error || !data || data.length === 0) { done = true; break; }
      out.push(...data);
      if (data.length < chunk) { done = true; break; }
    }
    if (done) break;
    from += offsets.length * chunk;
  }
  return out.length > max ? out.slice(0, max) : out;
}
