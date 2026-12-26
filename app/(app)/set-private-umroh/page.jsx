// Set Private Umroh — tim Khasanah mengisi harga dan periode untuk kalkulator di khasanahtravel.com
import { notFound } from 'next/navigation';
import { currentBrandCode } from '@/lib/supabase/service-env';
import { getPrivateUmrohPricing } from '@/lib/actions/private-umroh';
import PriceManager from '@/components/private-umroh/PriceManager';

export const dynamic = 'force-dynamic';

export default async function SetPrivateUmrohPage() {
  if (currentBrandCode() !== 'khasanah') notFound();
  const r = await getPrivateUmrohPricing();
  // 12 bulan ke depan (waktu Jakarta) untuk harga tiket
  const now = new Date(Date.now() + 7 * 3600000);
  const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1)).toISOString().slice(0, 7));
  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Set Private Umroh</h1>
        <p className="text-sm text-slate-600 mt-1">Harga di sini dipakai untuk estimasi di menu Umroh Private khasanahtravel.com. Kalau ada harga yang belum diisi, customer diarahkan ke CS.</p>
      </div>
      {r.error
        ? <p className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-900">{r.error}</p>
        : <PriceManager prices={r.prices} updated={r.updated} periods={r.periods} canRate={r.canRate} months={months} />}
    </div>
  );
}
