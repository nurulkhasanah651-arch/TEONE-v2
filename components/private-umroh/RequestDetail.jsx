// Data lengkap, hitungan HPP, dan PDF untuk request dari form Umroh Private Khasanah.
import { getPrivateUmrohOffer, getPrivateUmrohSheet } from '@/lib/actions/private-umroh';
import { fmtJam, manualText, normalizeChoices, rupiah, summaryRows } from '@/lib/private-umroh/options';
import { storefrontConfig } from '@/lib/shop/storefront-config';
import HppSheet from './HppSheet';
import OfferPdfButton from './OfferPdfButton';

function Card({ title, rows, children }) {
  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-card p-5 lg:col-span-2">
      <h3 className="text-xs font-bold text-indigo-700 uppercase tracking-wider mb-3">{title}</h3>
      <dl className="grid grid-cols-1 md:grid-cols-2 gap-x-8">
        {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-1.5 border-b border-slate-100 text-sm"><dt className="text-slate-500 shrink-0">{k}</dt><dd className="text-right font-semibold text-slate-800 min-w-0 break-words">{v}</dd></div>)}
      </dl>
      {children && <div className="mt-4">{children}</div>}
    </div>
  );
}

function priceRows(c, e) {
  return [['Per orang dewasa', rupiah(e.adult)], c.children && ['Per anak', rupiah(e.child)], c.infants && ['Per infant', rupiah(e.infant)], ['Total rombongan', rupiah(e.total)]].filter(Boolean);
}

export default async function PrivateUmrohRequestDetail({ request }) {
  const { choices, estimate: e = {} } = request.umroh_detail || {};
  const c = normalizeChoices(choices);
  const hpp = await getPrivateUmrohSheet(request.id);
  const offer = hpp.ok ? null : await getPrivateUmrohOffer(request.id); // CS dan PIC: harga jual saja
  const info = { id: request.id, name: request.name, choices: c };
  const phone = storefrontConfig('khasanah').waNumber.replace(/^62/, '0');
  return (
    <>
      <Card title="🕋 Pilihan umroh private" rows={summaryRows(c)} />
      <Card title="💰 Estimasi yang dilihat customer" rows={e.manual ? [['Estimasi', manualText(e.reason)]] : [...priceRows(c, e), ...(e.periods?.length ? [['Harga hotel', `Periode ${e.periods.join(', ')}`]] : []), ...(e.ticket ? [['Tiket Google Flights', `${e.ticket.airline}, dicek ${fmtJam(e.ticket.checked_at)}`]] : [])]} />
      {hpp.ok && <HppSheet request={info} phone={phone} initial={hpp} />}
      {!hpp.ok && (offer
        ? <Card title="📄 Harga penawaran" rows={priceRows(c, offer)}><OfferPdfButton request={info} phone={phone} offer={offer} /></Card>
        : <Card title="📄 Harga penawaran" rows={[['Status', 'Menunggu hitungan dari owner, accounting, manager, atau ops']]} />)}
    </>
  );
}
