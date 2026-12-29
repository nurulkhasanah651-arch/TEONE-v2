import Link from 'next/link';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { resolveBrandCode } from '@/lib/brand-shared';
import { getPublishedTrip, hasDeparted, tripSeatLeft, tripPrice, tripPriceItems, ADMIN_FEE } from '@/lib/shop/data';
import CheckoutForm from '@/components/shop/CheckoutForm';

export const dynamic = 'force-dynamic';
function fmtRp(n) { return 'Rp ' + Number(n || 0).toLocaleString('id-ID'); }
function fmtDate(d) { if (!d) return ''; try { return new Date(d + 'T00:00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return d; } }

export default async function CheckoutPage({ params }) {
  const { id } = await params;
  const t = await getPublishedTrip(id);
  if (!t) notFound();
  const seat = tripSeatLeft(t);
  let _brand = 'teone';
  try { const h = headers(); _brand = h.get('x-brand') || resolveBrandCode({ host: h.get('host') }) || 'teone'; } catch {}
  const _isKh = _brand === 'khasanah';

  return (
    <div className="max-w-3xl mx-auto px-4 py-8">
      <Link href={`/trip/${t.slug || t.id}`} className="text-sm text-slate-500 hover:underline">← Kembali ke detail trip</Link>
      <h1 className="text-2xl font-extrabold text-slate-900 mt-2">Pesan Trip</h1>

      <div className="mt-4 flex gap-3 items-center bg-slate-50 border border-slate-200 rounded-2xl p-3">
        <div className="w-20 h-16 rounded-xl bg-slate-800 overflow-hidden shrink-0">
          {t.cover_image_url && <img src={t.cover_image_url} alt="" className="w-full h-full object-cover" />}
        </div>
        <div className="min-w-0">
          <p className="font-bold text-slate-800 truncate">{t.name}</p>
          <p className="text-xs text-slate-500">{fmtDate(t.departure)}{t.return_date ? ` – ${fmtDate(t.return_date)}` : ''} · Sisa {seat > 10 ? 10 : seat} seat</p>
          <p className="text-sm font-bold text-slate-900 mt-0.5">{fmtRp(tripPrice(t))} /pax</p>
        </div>
      </div>

      {hasDeparted(t) ? (
        <p className="mt-6 text-center text-red-600 font-bold">Maaf, trip ini sudah berangkat. <Link href="/trip" className="underline">Lihat trip lainnya</Link></p>
      ) : seat <= 0 ? (
        <p className="mt-6 text-center text-red-600 font-bold">Maaf, seat trip ini sudah habis.</p>
      ) : (
        <CheckoutForm trip={{ id: t.id, name: t.name, return_date: t.return_date || t.arrival || t.departure || null, dp_amount: Number(t.dp_amount || 0), seat, priceItems: tripPriceItems(t, _isKh), adminFee: ADMIN_FEE, visaRequirement: t.visa_requirement || '', visaPrice: Number(t?.price_breakdown?.visa || 0), visaEpassportPrice: Number(t?.price_breakdown?.visa_epassport || 0), visaEvisaPrice: Number(t?.price_breakdown?.visa_evisa || 0), visaLabel: (t?.price_breakdown?.visa_label || '').toString(), visaEvisaLabel: (t?.price_breakdown?.visa_evisa_label || '').toString(), asuransiPrice: Number(t?.price_breakdown?.asuransi || 0) }} />
      )}
    </div>
  );
}
