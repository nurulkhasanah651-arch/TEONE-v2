import Link from 'next/link';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { resolveBrandCode } from '@/lib/brand-shared';
import { storefrontConfig } from '@/lib/shop/storefront-config';
import { defaultTermsFor } from '@/lib/shop/default-terms';
import { getPublishedTrip, hasDeparted, tripSeatLeft, tripPrice, tripPriceBefore, tripRoomPrices, khMandatoryAddons, landTourFrom, getStorefrontSettingsPublic, getFlashSaleTrips } from '@/lib/shop/data';
import HeroSlider from '@/components/shop/HeroSlider';
import HotelSlider from '@/components/shop/HotelSlider';
import ShareTrip from '@/components/shop/ShareTrip';
import TripCard from '@/components/shop/TripCard';
import { loadGoogleReviews } from '@/lib/shop/google-reviews';

function Stars({ n = 5 }) {
  return <span className="text-amber-400 text-sm">{'★'.repeat(n)}<span className="text-slate-200">{'★'.repeat(Math.max(0, 5 - n))}</span></span>;
}

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }) {
  try {
    const { id } = await params;
    const t = await getPublishedTrip(id);
    if (!t) return {};
    let host = ''; let code = 'teone';
    try { const h = headers(); host = h.get('host') || ''; code = h.get('x-brand') || resolveBrandCode({ host }) || 'teone'; } catch {}
    const siteName = code === 'khasanah' ? 'Khasanah Travel' : 'Traveling Eropa';
    const baseUrl = code === 'khasanah' ? 'https://www.khasanahtravel.com' : 'https://www.travelingeropa.com';
    const title = `${t.public_title || t.name} — ${siteName}`;
    const rawDesc = (t.description && String(t.description).trim())
      ? String(t.description)
      : `Open Trip ${t.destination || t.name} bersama ${siteName}. Lihat itinerary, harga, dan jadwal keberangkatan.`;
    const description = rawDesc.replace(/\s+/g, ' ').trim().slice(0, 200);
    const img = t.cover_image_url || null;
    const url = `${baseUrl}/trip/${t.slug || id}`;
    return {
      title,
      description,
      metadataBase: new URL(baseUrl),
      alternates: { canonical: url },
      openGraph: {
        title, description, url, siteName, type: 'website',
        images: img ? [{ url: img }] : [],
      },
      twitter: {
        card: img ? 'summary_large_image' : 'summary',
        title, description,
        images: img ? [img] : [],
      },
    };
  } catch { return {}; }
}

function fmtRp(n) { return 'Rp ' + Number(n || 0).toLocaleString('id-ID'); }
function fmtDate(d) { if (!d) return ''; try { return new Date(d + 'T00:00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }); } catch { return d; } }
function lines(s) { return String(s || '').split('\n').map((l) => l.trim()).filter(Boolean); }

export default async function TripDetailPage({ params }) {
  const { id } = await params;
  // Paralel: detail trip, flash sale, & setting storefront (sebelumnya berurutan).
  const [t, flashRaw, settings] = await Promise.all([
    getPublishedTrip(id),
    getFlashSaleTrips(8),
    getStorefrontSettingsPublic(),
  ]);
  if (!t) notFound();
  const flashTrips = (flashRaw || []).filter((x) => String(x.id) !== String(t.id)).slice(0, 4);
  const departed = hasDeparted(t);
  const seat = tripSeatLeft(t);
  const seatShown = seat > 10 ? 10 : seat; // tampilan maks 10; booking tetap pakai sisa asli
  const itin = Array.isArray(t.itinerary) ? t.itinerary : [];
  const rooms = tripRoomPrices(t);
  // Keterangan kecil per tipe kamar (khusus tampilan Khasanah).
  const roomDesc = (r) => {
    const s = `${r?.key || ''} ${r?.label || ''}`.toLowerCase();
    if (s.includes('quad')) return 'Sekamar isi 4 orang';
    if (s.includes('triple')) return 'Sekamar isi 3 orang';
    if (s.includes('double') || s.includes('twin')) return 'Sekamar isi 2 orang';
    if (s.includes('single')) return 'Sekamar sendiri (1 orang)';
    if (s.includes('child') || s.includes('anak')) return 'Anak tanpa bed (gabung dengan orang tua)';
    if (s.includes('infant') || s.includes('bayi')) return 'Bayi, tanpa bed (gabung dengan orang tua)';
    return '';
  };
  const landTourMin = landTourFrom(t);
  const gallery = Array.isArray(t.gallery_images) ? t.gallery_images : [];
  const heroImgs = [t.cover_image_url, ...gallery].filter(Boolean);
  let brand = 'teone';
  try { const h = headers(); brand = h.get('x-brand') || resolveBrandCode({ host: h.get('host') }) || 'teone'; } catch {}
  const csWa = storefrontConfig(brand).waNumber || '6282210991200';
  const skText = (t.syarat_ketentuan && t.syarat_ketentuan.trim())
    ? t.syarat_ketentuan
    : ((settings?.terms_default && settings.terms_default.trim()) ? settings.terms_default : defaultTermsFor(brand));
  const sk = lines(skText);
  const visa = lines(t.syarat_visa);

  // Biaya wajib yg tampil di card. Khasanah: SEMUA field pokok yg diisi di master trip
  // (visa, asuransi, visa & asuransi, handling & perlengkapan, tips, bagasi domestik, dll).
  // TEONE: tetap seperti semula (hanya main addon dari tipe kamar pertama).
  const _isKhCard = brand === 'khasanah';
  const wajibAddons = _isKhCard ? khMandatoryAddons(t) : (rooms[0]?.addons || []);

  const priceCard = (
          <div className="sticky top-20 border border-slate-200 rounded-2xl p-5 shadow-sm">
            <p className="text-xs text-slate-500">Harga mulai</p>
            {tripPriceBefore(t) > 0 && (
              <p className="text-sm text-slate-400 line-through -mb-1">{fmtRp(tripPriceBefore(t))} <span className="ml-1 inline-block align-middle text-[10px] font-bold text-red-600 no-underline bg-red-50 border border-red-200 rounded px-1 py-0.5">HEMAT 1 JUTA</span></p>
            )}
            <p className={`text-3xl font-extrabold ${tripPriceBefore(t) > 0 ? 'text-red-600' : 'text-slate-900'}`}>{fmtRp(tripPrice(t))}<span className="text-sm font-medium text-slate-500"> /pax</span></p>
            {t.dp_amount > 0 && <p className="text-sm text-emerald-700 font-semibold mt-1">Booking cukup DP {fmtRp(t.dp_amount)}</p>}

            {rooms.length > 0 && (
              <div className="mt-3 border-t border-slate-100 pt-3">
                <p className="text-xs font-bold text-slate-500 mb-1.5">Harga dasar per tipe (per orang)</p>
                <ul className="space-y-1">
                  {rooms.map((r) => (
                    <li key={r.key} className="flex items-start justify-between text-sm">
                      <span className="text-slate-600">{r.label}</span>
                      {r.discount > 0 ? (
                        <span className="text-right leading-tight flex flex-col items-end">
                          <span className="text-[11px] text-slate-400 line-through">{fmtRp(r.baseBefore)}</span>
                          <span className="font-bold text-red-600">{fmtRp(r.base)}</span>
                        </span>
                      ) : (
                        <span className="font-bold text-slate-800">{fmtRp(r.base)}</span>
                      )}
                    </li>
                  ))}
                </ul>
                {wajibAddons.length > 0 && (
                  <div className="mt-3">
                    <p className="text-xs font-bold text-slate-500 mb-1.5">Biaya wajib (semua peserta)</p>
                    <ul className="space-y-1">
                      {wajibAddons.map((a, i) => (
                        <li key={i} className="flex items-center justify-between text-sm">
                          <span className="text-slate-600">{a.label}</span>
                          <span className="font-semibold text-slate-700">{fmtRp(a.value)}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="text-[11px] text-slate-400 mt-2">{_isKhCard ? 'Harga akhir per orang = harga tipe kamar + biaya wajib (sudah termasuk visa & asuransi).' : 'Harga akhir per orang = harga tipe + biaya wajib. Visa & opsional tidak termasuk.'}</p>
                  </div>
                )}
              </div>
            )}

            {landTourMin > 0 && (
              <div className="mt-3 border-t border-slate-100 pt-3 flex items-center justify-between text-sm">
                <span className="text-slate-600">🚐 Land Tour (per orang) mulai</span>
                <span className="font-bold text-slate-800">{fmtRp(landTourMin)}</span>
              </div>
            )}
            <div className="mt-3 text-sm text-slate-600 space-y-1 border-t border-slate-100 pt-3">
              <p>📅 {fmtDate(t.departure)}{t.return_date ? ` – ${fmtDate(t.return_date)}` : ''}</p>
              <p className={seat > 0 && !departed ? 'text-emerald-700 font-semibold' : 'text-red-600 font-semibold'}>{departed ? 'Trip ini sudah berangkat' : seat > 0 ? `🎟 Sisa ${seatShown} seat` : '🚫 SOLD OUT'}</p>
            </div>
            {departed ? (
              <Link href="/trip" className="mt-4 block text-center w-full py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold">Lihat trip lainnya</Link>
            ) : seat > 0 ? (
              <Link href={`/checkout/${t.slug || t.id}`} className="mt-4 block text-center w-full py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold">Pesan Sekarang</Link>
            ) : (
              <button disabled className="mt-4 w-full py-3 rounded-xl bg-slate-200 text-slate-400 font-bold cursor-not-allowed">SOLD OUT</button>
            )}
            <a href={`https://wa.me/${csWa}`} target="_blank" rel="noreferrer" className="mt-2 block text-center w-full py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50">Tanya dulu via WA</a>
          </div>
  );

  const _siteName = brand === 'khasanah' ? 'Khasanah Travel' : 'Traveling Eropa';
  const _canonical = `${brand === 'khasanah' ? 'https://www.khasanahtravel.com' : 'https://www.travelingeropa.com'}/trip/${t.slug || t.id}`;
  const _jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: t.public_title || t.name,
    description: (t.description ? String(t.description) : `Open Trip ${t.destination || t.name} bersama ${_siteName}.`).replace(/\s+/g, ' ').trim().slice(0, 320),
    image: heroImgs.length ? heroImgs.slice(0, 6) : undefined,
    brand: { '@type': 'Brand', name: _siteName },
    category: t.destination || 'Tour & Travel',
    offers: {
      '@type': 'Offer',
      price: tripPrice(t) || undefined,
      priceCurrency: 'IDR',
      availability: seat > 0 && !departed ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut',
      url: _canonical,
      ...(t.departure ? { validFrom: t.departure } : {}),
    },
  };

  const isKh = brand === 'khasanah';
  // TEONE: pendaftar baru (per 2 Agu 2026) kena PPN 1,1% → tampilkan di kolom "Tidak Termasuk".
  // Khasanah: PPN dibatalkan (tidak tampil).
  const _hasPpn = !isKh;
  const _ttl = t.public_title || t.name;
  const _waDaftar = `https://wa.me/${csWa}?text=${encodeURIComponent(`Halo Khasanah Travel, saya mau *daftar* trip ${t.kode_trip ? t.kode_trip + ' ' : ''}${_ttl}${t.departure ? ` (${fmtDate(t.departure)})` : ''}. Mohon info & langkah pendaftarannya ya 🙏`)}`;
  const _waTanya = `https://wa.me/${csWa}?text=${encodeURIComponent(`Halo Khasanah Travel, saya mau *tanya* tentang trip ${t.kode_trip ? t.kode_trip + ' ' : ''}${_ttl}.`)}`;
  // Reasons: kalau "pakai untuk semua trip" aktif → selalu template Etalase.
  // Selain itu: pakai punya trip; kalau kosong, pakai template default.
  const _tmpl = settings?.reasons_default || '';
  const reasonsSrc = settings?.reasons_force
    ? _tmpl
    : ((t.web_reasons && t.web_reasons.trim()) ? t.web_reasons : _tmpl);
  const reasons = String(reasonsSrc || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).slice(0, 8);

  // Google Review (khusus Khasanah) — sama seperti homepage.
  let _rv = null;
  if (isKh) {
    const _cfg = storefrontConfig(brand);
    let _live = null;
    try { _live = await loadGoogleReviews({ placeId: _cfg.googlePlaceId || null, query: _cfg.googlePlaceQuery || null, bias: _cfg.googlePlaceBias || null }); } catch {}
    _rv = {
      rating: _live?.rating || _cfg.googleRating,
      count: _live?.count || _cfg.googleCount,
      reviews: (_live?.reviews && _live.reviews.length) ? _live.reviews : (_cfg.testimonials || []),
      url: _live?.mapsUrl || _cfg.googleReviewUrl,
    };
  }

  return (
    <div>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(_jsonLd) }} />
      {/* Hero (slideshow kalau ada galeri) */}
      <div className="relative h-72 md:h-96 bg-gradient-to-br from-slate-700 to-slate-900">
        {heroImgs.length > 0 && <HeroSlider images={heroImgs} overlay="bottom" />}
        <div className="relative max-w-6xl mx-auto px-4 h-full flex flex-col justify-end pb-6 text-white z-10">
          {t.destination && <p className="text-sm font-bold uppercase tracking-wider opacity-90">{t.destination}</p>}
          <h1 className="text-3xl md:text-4xl font-extrabold">{t.public_title || t.name}</h1>
          <p className="mt-1 opacity-90">{fmtDate(t.departure)}{t.return_date ? ` – ${fmtDate(t.return_date)}` : ''}</p>
        </div>
      </div>

      <div className="max-w-6xl mx-auto px-4 py-8 grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Kiri */}
        <div className="lg:col-span-2 space-y-8">
          {/* Highlight — khusus TEONE. Khasanah tidak pakai box highlight. */}
          {!isKh && t.highlights && (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5">
              <p className="font-bold text-amber-900 mb-1">✨ Highlight</p>
              <p className="text-sm text-amber-800 whitespace-pre-line">{t.highlights}</p>
            </div>
          )}

          {/* Tentang Trip */}
          {t.description && (
            isKh ? (
              <div className="bg-white border border-emerald-100 rounded-2xl p-6 shadow-sm">
                <h2 className="text-xl font-bold text-slate-900 mb-4 flex items-center gap-2"><span aria-hidden>🕋</span> Tentang Trip</h2>
                <ul className="space-y-3">
                  {String(t.description).split('\n').map((x) => x.trim()).filter(Boolean).map((line, i) => (
                    <li key={i} className="flex items-start gap-3">
                      <span className="shrink-0 w-6 h-6 rounded-full bg-emerald-100 text-emerald-700 text-sm flex items-center justify-center mt-0.5">✓</span>
                      <span className="text-slate-700 leading-relaxed">{line}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div>
                <h2 className="text-xl font-bold text-slate-900 mb-2">Tentang Trip</h2>
                <p className="text-slate-600 whitespace-pre-line leading-relaxed">{t.description}</p>
              </div>
            )
          )}

          {/* Kenapa harus umroh bareng Khasanah Travel */}
          {isKh && reasons.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-7 shadow-sm">
              <h2 className="text-2xl font-extrabold text-emerald-700 tracking-tight mb-1.5">Kenapa Umroh bareng Khasanah Travel</h2>
              <p className="text-slate-500 text-sm mb-5">Selain beribadah dengan tenang, Anda ditemani tim berpengalaman & terpercaya.</p>
              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-3.5">
                {reasons.map((r, i) => (
                  <li key={i} className="flex items-start gap-3">
                    <span className="shrink-0 text-emerald-500 text-lg leading-none mt-0.5" aria-hidden>✅</span>
                    <span className="text-[15px] font-medium text-slate-700 leading-relaxed">{r}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Foto poster paket (di bawah section "Kenapa harus...") */}
          {isKh && t.web_poster_url && (
            <div className="rounded-2xl overflow-hidden border border-slate-200 shadow-sm">
              <img src={t.web_poster_url} alt={`Poster ${t.public_title || t.name}`} className="w-full h-auto block" />
            </div>
          )}

          {/* Hotel — foto + nama + fasilitas singkat (di bawah poster) */}
          {isKh && Array.isArray(t.web_hotels) && t.web_hotels.length > 0 && (
            <div>
              <h2 className="text-xl font-bold text-slate-900 mb-1 flex items-center gap-2"><span aria-hidden>🏨</span> Hotel</h2>
              <p className="text-[11px] text-slate-400 italic mb-3">*Hotel dapat berubah ke hotel setaraf dengan fasilitas dan kategori yang sebanding, disesuaikan dengan ketersediaan serta harga yang sesuai dengan paket umrah.</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {t.web_hotels.map((h, i) => {
                  const imgs = Array.isArray(h.images) ? h.images.filter(Boolean) : (h.image ? [h.image] : []);
                  return (
                    <div key={i} className="rounded-2xl border border-slate-200 overflow-hidden shadow-sm bg-white flex flex-col">
                      {imgs.length > 0 && <HotelSlider images={imgs} alt={h.name || `Hotel ${i + 1}`} />}
                      <div className="p-4">
                        <p className="font-bold text-slate-900">{h.name || `Hotel ${i + 1}`}</p>
                        {h.facilities && <p className="text-sm text-slate-600 mt-1 whitespace-pre-line leading-relaxed">{h.facilities}</p>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Harga per tipe kamar (Khasanah) — satu baris kolom Quad/Triple/Double/Single */}
          {isKh && rooms.length > 0 && (
            <div>
              <h2 className="text-xl font-bold text-slate-900 mb-3 flex items-center gap-2"><span aria-hidden>💰</span> Harga per Tipe Kamar</h2>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {rooms.map((r) => (
                  <div key={r.key} className={`rounded-2xl border bg-white p-4 text-center shadow-sm ${r.discount > 0 ? 'border-red-200' : 'border-slate-200'}`}>
                    <p className="text-xs font-semibold text-slate-500">{r.label}</p>
                    {roomDesc(r) && <p className="text-[10px] text-slate-400 mt-0.5 leading-tight">{roomDesc(r)}</p>}
                    {r.discount > 0 && <p className="text-[11px] text-slate-400 line-through mt-1.5 -mb-0.5">{fmtRp(r.baseBefore)}</p>}
                    <p className={`text-lg font-extrabold mt-1.5 leading-tight ${r.discount > 0 ? 'text-red-600' : 'text-emerald-700'}`}>{fmtRp(r.base)}</p>
                    <p className="text-[10px] text-slate-400">/orang</p>
                    {r.discount > 0 && <p className="text-[9px] font-bold text-red-600 mt-0.5">HEMAT {fmtRp(r.discount)}</p>}
                  </div>
                ))}
              </div>
              {t.dp_amount > 0 && <p className="text-sm text-emerald-700 font-semibold mt-2">Booking cukup DP {fmtRp(t.dp_amount)}</p>}
              {wajibAddons.length > 0 && (
                <p className="text-[11px] text-slate-400 mt-1">Biaya wajib: {wajibAddons.map((a) => `${a.label} ${fmtRp(a.value)}`).join(' · ')}. Harga akhir = tipe kamar + biaya wajib.</p>
              )}
            </div>
          )}
          {itin.length > 0 && (
            <div>
              <h2 className="text-xl font-bold text-slate-900 mb-3">Itinerary</h2>
              <ol className="space-y-4">
                {itin.map((d, i) => (
                  <li key={i} className="flex flex-col sm:flex-row gap-4 rounded-2xl border border-slate-200 overflow-hidden">
                    {d.image && (
                      <div className="sm:w-56 h-44 sm:h-auto shrink-0 bg-slate-100">
                        <img src={d.image} alt={d.title || `Hari ${d.day || i + 1}`} className="w-full h-full object-cover" />
                      </div>
                    )}
                    <div className="p-4 flex gap-3">
                      <span className="shrink-0 w-8 h-8 rounded-full bg-slate-900 text-white text-xs font-bold flex items-center justify-center">{d.day || i + 1}</span>
                      <div>
                        <p className="font-bold text-slate-800">{d.title || `Hari ${d.day || i + 1}`}</p>
                        {d.detail && <p className="text-sm text-slate-600 mt-0.5 whitespace-pre-line">{d.detail}</p>}
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {/* Harga — di HP muncul tepat di bawah itinerary (TEONE) */}
          {!isKh && <div className="lg:hidden">{priceCard}</div>}
          {isKh ? (
            (t.included || t.excluded) && (() => {
              // Baris berakhiran ":" = judul; baris setelahnya (sampai baris KOSONG) = sub-item
              // (isi dari item itu, mis. isi perlengkapan) → tampil sebagai daftar bawahan TANPA tanda.
              // Sub-item = baris setelah judul berakhiran ":" (sampai baris kosong),
              // ATAU baris yang diawali "-"/"•"/"*" / indentasi. Sub-item tak diberi tanda.
              const parseList = (text) => {
                const out = []; let inSub = false;
                for (const raw of String(text || '').split(/\r?\n/)) {
                  if (!raw.trim()) { inSub = false; continue; }
                  const marked = /^\s+/.test(raw) || /^\s*[-•*·]\s?/.test(raw);
                  const line = raw.trim().replace(/^[-•*·]\s?/, '').trim();
                  if (!line) continue;
                  if (line.endsWith(':')) { out.push({ text: line, sub: false }); inSub = true; continue; }
                  out.push({ text: line, sub: inSub || marked });
                }
                return out;
              };
              const incArr = parseList(t.included);
              const excArr = parseList(t.excluded);
              return (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {incArr.length > 0 && (
                    <div className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-5">
                      <p className="font-extrabold text-emerald-700 mb-3 flex items-center gap-2"><span aria-hidden>✅</span> Termasuk</p>
                      <ul className="grid grid-cols-1 gap-2.5">
                        {incArr.map((x, i) => x.sub ? (
                          <li key={i} className="flex items-start gap-2 pl-7">
                            <span className="shrink-0 text-emerald-400 mt-0.5">–</span>
                            <span className="text-[13px] text-slate-500 leading-snug">{x.text}</span>
                          </li>
                        ) : (
                          <li key={i} className="flex items-start gap-2.5">
                            <span className="shrink-0 w-5 h-5 rounded-full bg-emerald-600 text-white text-[11px] flex items-center justify-center mt-0.5">✓</span>
                            <span className="text-sm text-slate-700 leading-snug">{x.text}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {excArr.length > 0 && (
                    <div className="rounded-2xl border border-red-200 bg-red-50/40 p-5">
                      <p className="font-extrabold text-red-600 mb-3 flex items-center gap-2"><span aria-hidden>❌</span> Tidak Termasuk</p>
                      <ul className="grid grid-cols-1 gap-2.5">
                        {excArr.map((x, i) => x.sub ? (
                          <li key={i} className="flex items-start gap-2 pl-7">
                            <span className="shrink-0 text-red-300 mt-0.5">–</span>
                            <span className="text-[13px] text-slate-500 leading-snug">{x.text}</span>
                          </li>
                        ) : (
                          <li key={i} className="flex items-start gap-2.5">
                            <span className="shrink-0 w-5 h-5 rounded-full bg-red-500 text-white text-[11px] flex items-center justify-center mt-0.5">✕</span>
                            <span className="text-sm text-slate-700 leading-snug">{x.text}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              );
            })()
          ) : (
            (t.included || t.excluded || _hasPpn) && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {t.included && (
                  <div className="border border-slate-200 rounded-2xl p-4">
                    <p className="font-bold text-emerald-700 mb-1">✅ Termasuk</p>
                    <p className="text-sm text-slate-600 whitespace-pre-line">{t.included}</p>
                  </div>
                )}
                {(t.excluded || _hasPpn) && (
                  <div className="border border-slate-200 rounded-2xl p-4">
                    <p className="font-bold text-red-600 mb-1">❌ Tidak Termasuk</p>
                    {t.excluded && <p className="text-sm text-slate-600 whitespace-pre-line">{t.excluded}</p>}
                    {_hasPpn && <p className="text-sm text-slate-600 whitespace-pre-line">PPN 1,1%</p>}
                  </div>
                )}
              </div>
            )
          )}

          {/* Kartu harga + booking (Khasanah) — di bawah Termasuk/Tidak Termasuk */}
          {isKh && (
            <div className="space-y-3">
              <div className="lg:hidden">{priceCard}</div>
              {!departed && (
                <a href={_waDaftar} target="_blank" rel="noreferrer" className="block text-center w-full py-4 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white font-extrabold text-lg shadow-lg shadow-emerald-200">
                  📲 Daftar Lewat CS WhatsApp
                </a>
              )}
            </div>
          )}

          {/* Accordion: Syarat & Ketentuan + Syarat Visa (klik buka-tutup) */}
          {(sk.length > 0 || visa.length > 0 || t.visa_pdf_syarat_url || (Array.isArray(t.web_payment_schedule) && t.web_payment_schedule.length > 0)) && (
            <div className="space-y-3">
              {Array.isArray(t.web_payment_schedule) && t.web_payment_schedule.length > 0 && (
                <details className="group border border-slate-200 rounded-2xl overflow-hidden">
                  <summary className="flex items-center justify-between cursor-pointer px-5 py-4 font-bold text-slate-800 select-none">
                    <span>💳 Payment Schedule</span>
                    <span className="text-slate-400 group-open:rotate-180 transition-transform">▾</span>
                  </summary>
                  <div className="px-5 pb-4 divide-y divide-slate-100">
                    {t.dp_amount ? (
                      <div className="flex items-center justify-between py-2 text-sm">
                        <span className="font-semibold text-slate-700">DP</span>
                        <span className="font-bold text-slate-900">{fmtRp(t.dp_amount)}</span>
                      </div>
                    ) : null}
                    {t.web_payment_schedule.filter((r) => r.type !== 'Pelunasan').map((r, i) => (
                      <div key={i} className="flex items-start justify-between gap-3 py-2 text-sm">
                        <span className="font-semibold text-slate-700">Payment {i + 1}
                          {r.due ? <span className="block text-[11px] font-normal text-slate-400">🗓 jatuh tempo {fmtDate(r.due)}</span> : null}
                          {r.note ? <span className="block text-[11px] font-normal text-slate-500 italic">📝 {r.note}</span> : null}</span>
                        <span className="font-bold text-slate-900 shrink-0">{r.amount ? fmtRp(r.amount) : '-'}</span>
                      </div>
                    ))}
                    {(() => { const pel = t.web_payment_schedule.find((r) => r.type === 'Pelunasan'); if (!pel) return null; return (
                      <div className="flex items-start justify-between gap-3 py-2 text-sm">
                        <span className="font-semibold text-slate-700">Pelunasan
                          {pel.due ? <span className="block text-[11px] font-normal text-slate-400">🗓 jatuh tempo {fmtDate(pel.due)}</span> : null}
                          {pel.note ? <span className="block text-[11px] font-normal text-slate-500 italic">📝 {pel.note}</span> : null}</span>
                        <span className="font-semibold text-amber-600 italic text-xs shrink-0">menyesuaikan sisa tagihan</span>
                      </div>
                    ); })()}
                  </div>
                </details>
              )}
              {(visa.length > 0 || t.visa_pdf_syarat_url) && (
                <details className="group border border-slate-200 rounded-2xl overflow-hidden">
                  <summary className="flex items-center justify-between cursor-pointer px-5 py-4 font-bold text-slate-800 select-none">
                    <span>🛂 Syarat Visa</span>
                    <span className="text-slate-400 group-open:rotate-180 transition-transform">▾</span>
                  </summary>
                  <div className="px-5 pb-4">
                    <ul className="space-y-1.5">
                      {visa.map((l, i) => <li key={i} className="text-sm text-slate-600 flex gap-2"><span className="text-slate-400">•</span>{l}</li>)}
                    </ul>
                    {t.visa_pdf_syarat_url && (
                      <a href={t.visa_pdf_syarat_url} target="_blank" rel="noreferrer" className="inline-block mt-3 text-sm font-bold text-emerald-600 hover:underline">📄 Unduh syarat visa lengkap (PDF)</a>
                    )}
                  </div>
                </details>
              )}
              {sk.length > 0 && (
                <details className="group border border-slate-200 rounded-2xl overflow-hidden">
                  <summary className="flex items-center justify-between cursor-pointer px-5 py-4 font-bold text-slate-800 select-none">
                    <span>📋 Syarat &amp; Ketentuan</span>
                    <span className="text-slate-400 group-open:rotate-180 transition-transform">▾</span>
                  </summary>
                  <ul className="px-5 pb-4 space-y-1.5">
                    {sk.map((l, i) => {
                      const isHead = /:$/.test(l) || (l.length > 4 && l === l.toUpperCase());
                      return isHead
                        ? <li key={i} className="text-[13px] font-bold text-slate-800 mt-3 first:mt-0 list-none">{l}</li>
                        : <li key={i} className="text-sm text-slate-600 flex gap-2"><span className="text-slate-400">•</span>{l}</li>;
                    })}
                  </ul>
                </details>
              )}
            </div>
          )}

          {isKh && (
            <a href={_waTanya} target="_blank" rel="noreferrer" className="block text-center w-full py-4 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white font-extrabold text-lg shadow-lg shadow-emerald-200">
              💬 Tanya CS WhatsApp
            </a>
          )}
          <div className="pt-1">
            <p className="text-xs font-bold text-slate-400 mb-1.5">Suka paket ini?</p>
            <ShareTrip title={t.public_title || t.name} />
          </div>
        </div>

        <div className="hidden lg:block lg:col-span-1">
          {priceCard}
        </div>
      </div>

      {/* Section bawah: Flash Sale + jelajah trip lain */}
      <div className="bg-slate-50 border-t border-slate-200 mt-4">
        <div className="max-w-6xl mx-auto px-4 py-10">
          {flashTrips.length > 0 && (
            <div className="mb-8">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-xl sm:text-2xl font-extrabold text-rose-600">⚡ Flash Sale Trip</h2>
                <Link href="/trip" className="text-sm font-bold text-slate-600 hover:text-slate-900">Lihat semua →</Link>
              </div>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                {flashTrips.map((ft) => <TripCard key={ft.id} t={ft} />)}
              </div>
            </div>
          )}
          {/* GOOGLE REVIEW (Khasanah) — tampil DULU, baru jelajah paket lain */}
          {isKh && _rv && (_rv.reviews || []).length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 mb-8">
              <div className="flex flex-col items-center text-center mb-6">
                <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900">⭐ Review Bintang 5 dari Ribuan Jamaah</h2>
                <div className="mt-2 flex items-center gap-2 text-sm text-slate-600">
                  <Stars n={5} />
                  <span className="font-bold">{_rv.rating}</span>
                  {_rv.count ? <span>· {_rv.count} ulasan di Google</span> : null}
                </div>
              </div>
              <div className="grid md:grid-cols-3 gap-5">
                {_rv.reviews.slice(0, 6).map((rv, i) => (
                  <div key={i} className="rounded-2xl bg-slate-50 border border-slate-200 p-5 shadow-sm">
                    <Stars n={rv.stars || 5} />
                    <p className="mt-3 text-sm text-slate-600 leading-relaxed">“{rv.text}”</p>
                    <div className="mt-4 flex items-center gap-3">
                      {rv.photo
                        ? <img src={rv.photo} alt="" className="w-9 h-9 rounded-full object-cover" />
                        : <span className="w-9 h-9 rounded-full bg-slate-200 text-slate-600 flex items-center justify-center font-bold">{(rv.name || 'J').charAt(0)}</span>}
                      <div>
                        <p className="text-sm font-bold text-slate-800">{rv.name}</p>
                        <p className="text-[11px] text-slate-400">{rv.when ? `Google Review · ${rv.when}` : 'Google Review'}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              {_rv.url && (
                <div className="text-center mt-8">
                  <a href={_rv.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-white border border-slate-200 text-sm font-bold text-slate-700 hover:shadow-sm">
                    Lihat semua ulasan di Google →
                  </a>
                </div>
              )}
            </div>
          )}

          <div className="text-center bg-white border border-slate-200 rounded-2xl p-6">
            <p className="font-bold text-slate-800 text-lg">{isKh ? 'Mau lihat paket umroh lainnya?' : 'Mau lihat-lihat destinasi lain?'}</p>
            <p className="text-sm text-slate-500 mt-1">{isKh ? 'Lihat semua pilihan paket umroh & umroh plus kami.' : 'Jelajahi semua open trip ke Eropa, Asia, dan dunia.'}</p>
            <Link href="/trip" className="inline-block mt-4 px-6 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold">{isKh ? 'Lihat Paket Umroh Lainnya' : 'Pilih Trip Lainnya'}</Link>
          </div>
        </div>
      </div>
    </div>
  );
}
