// Data lengkap dari form Umroh Private Khasanah, di halaman detail Request Trip.
import { getPrivateUmrohCost } from '@/lib/actions/private-umroh';
import { manualText, normalizeChoices, rupiah, summaryRows } from '@/lib/private-umroh/options';

function Card({ title, rows }) {
  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-card p-5 lg:col-span-2">
      <h3 className="text-xs font-bold text-indigo-700 uppercase tracking-wider mb-3">{title}</h3>
      <dl className="grid grid-cols-1 md:grid-cols-2 gap-x-8">
        {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-1.5 border-b border-slate-100 text-sm"><dt className="text-slate-500 shrink-0">{k}</dt><dd className="text-right font-semibold text-slate-800 min-w-0 break-words">{v}</dd></div>)}
      </dl>
    </div>
  );
}

const sar = (n) => `${Number(n || 0).toLocaleString('id-ID')} SAR`;

export default async function PrivateUmrohRequestDetail({ request }) {
  const { choices, estimate: e = {} } = request.umroh_detail || {};
  const c = normalizeChoices(choices);
  const estRows = e.manual
    ? [['Estimasi', `${manualText(e.reason)}`]]
    : [['Per orang dewasa', rupiah(e.adult)], c.children && ['Per anak', rupiah(e.child)], c.infants && ['Per infant', rupiah(e.infant)], ['Total rombongan', rupiah(e.total)], e.periods?.length && ['Harga hotel', `Periode ${e.periods.join(', ')}`]].filter(Boolean);
  const k = e.manual ? null : await getPrivateUmrohCost(request.id);
  const costRows = k && [
    ['Hotel, rombongan', sar(k.hotelSar)], ['Mobil, rombongan', sar(k.carSar)], ['Muthowif, rombongan', sar(k.guideSar)],
    k.addonSar && ['Tambahan, rombongan', sar(k.addonSar)], k.addonIdr && ['Fotografer, rombongan', rupiah(k.addonIdr)], k.leaderIdr && ['Tour leader, rombongan', rupiah(k.leaderIdr)],
    ['Tiket per dewasa', rupiah(k.ticket)], ['Visa dan kereta per orang', rupiah(k.perPerson)], ['Perlengkapan per orang', rupiah(k.gear)],
    k.kurs !== undefined && ['Kurs', rupiah(k.kurs)], k.margin !== undefined && ['Margin', `${k.margin}%`], k.costAdult !== undefined && ['Modal per dewasa', rupiah(k.costAdult)],
  ].filter(Boolean);
  return (
    <>
      <Card title="🕋 Pilihan umroh private" rows={summaryRows(c)} />
      <Card title="💰 Estimasi yang dilihat customer" rows={estRows} />
      {costRows && <Card title="🧮 Rincian modal saat submit, khusus tim" rows={costRows} />}
    </>
  );
}
