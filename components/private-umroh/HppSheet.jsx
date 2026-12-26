'use client';

// Hitungan HPP satu request: terisi otomatis dari pilihan customer, tim tinggal mengubah harga.
import { useState } from 'react';
import { getPrivateUmrohSheet, savePrivateUmrohSheet } from '@/lib/actions/private-umroh';
import { fmtAngka, parseAngka, sheetResult } from '@/lib/private-umroh/calc';
import { defaultOfferExcluded, defaultOfferIncluded, defaultOfferNote, fmtJam, rupiah, ticketFromCity } from '@/lib/private-umroh/options';
import OfferPdfButton from './OfferPdfButton';

const inputCls = 'px-3 py-2 border border-slate-300 rounded-lg text-base sm:text-sm focus:border-orange-500 focus:ring-2 focus:ring-orange-100 outline-none bg-white';

function Money({ id, label, value, onChange, prefix, max, className = 'w-32' }) {
  const [text, setText] = useState(null); // null = tidak sedang diketik
  const bad = text !== null && text.trim() !== '' && (parseAngka(text) === null || (max && parseAngka(text) > max));
  return (
    <span className="inline-flex items-center gap-2 shrink-0">
      {prefix && <span className="text-xs text-slate-500 w-8 text-right">{prefix}</span>}
      <input id={id} aria-label={label} inputMode="decimal" autoComplete="off" aria-invalid={bad} placeholder="Isi harga"
        className={`${inputCls} ${className} text-right ${bad ? 'border-red-500' : value === null ? 'border-amber-500 bg-amber-50' : ''}`}
        value={text ?? fmtAngka(value ?? undefined)}
        onChange={(e) => { const t = e.target.value; setText(t); const n = parseAngka(t); if (t.trim() === '') onChange(null); else if (n !== null && !(max && n > max)) onChange(n); }}
        onBlur={() => setText(null)} />
    </span>
  );
}

function FareNote({ fare }) {
  return (
    <p className="text-xs text-slate-600 mt-1">
      Google Flights {rupiah(fare.price)} per dewasa, {fare.airline}{fare.flights ? ` (${fare.flights})` : ''}{fare.via ? `, transit ${fare.via}` : ''}. Pergi {fare.origin} ke MED, pulang dari JED. Dicek {fmtJam(fare.checked_at)}. Cek lagi harga dan bagasinya sebelum issue.
    </p>
  );
}

const GROUPS = [['shared', 'Biaya rombongan, dibagi dewasa dan anak'], ['ticket', 'Tiket'], ['person', 'Biaya per orang']];

export default function HppSheet({ request, phone, initial }) {
  const [sheet, setSheet] = useState({ ...initial.sheet, custom: initial.sheet.custom || [], included: initial.sheet.included ?? defaultOfferIncluded(request.choices, initial.sheet.fare), excluded: initial.sheet.excluded ?? defaultOfferExcluded(request.choices, initial.sheet.fare), note: initial.sheet.note ?? defaultOfferNote() });
  const [base, setBase] = useState('stored');
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(initial.saved ? { at: initial.updated_at, by: initial.updated_by } : null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const edit = (patch) => { setDirty(true); setMsg(null); setSheet((s) => ({ ...s, ...(typeof patch === 'function' ? patch(s) : patch) })); };
  const setPrice = (id, price) => edit((s) => ({ lines: s.lines.map((l) => (l.id === id ? { ...l, price } : l)) }));
  const setCustom = (i, patch) => edit((s) => ({ custom: s.custom.map((l, j) => (j === i ? { ...l, ...patch } : l)) }));
  const r = sheetResult({ ...sheet, custom: sheet.custom.map((x) => ({ ...x, label: x.label || 'Biaya lainnya' })) });
  const idr = (l) => (typeof l.price === 'number' && (l.cur === 'IDR' || sheet.kurs) ? rupiah(l.price * l.qty * (l.cur === 'SAR' ? sheet.kurs : 1)) : '-');

  async function save() {
    setBusy(true); setMsg(null);
    let x;
    try {
      x = await savePrivateUmrohSheet(request.id, {
        base, prices: Object.fromEntries(sheet.lines.map((l) => [l.id, l.price])), custom: sheet.custom,
        kurs: sheet.kurs, margin: sheet.margin, infantPrice: sheet.infantPrice, included: sheet.included, excluded: sheet.excluded, note: sheet.note,
      });
    } catch { x = null; }
    setBusy(false);
    if (!x?.ok) { setMsg({ error: true, text: x?.error || 'Gagal menyimpan. Coba lagi.' }); return null; }
    setSheet(x.sheet); setBase('stored'); setDirty(false); setSaved({ at: x.updated_at, by: x.updated_by }); setMsg({ text: 'Tersimpan' });
    return x.sheet;
  }
  async function refill() {
    setBusy(true); setMsg(null);
    let x; try { x = await getPrivateUmrohSheet(request.id, { fresh: true }); } catch { x = null; }
    setBusy(false);
    if (!x?.ok) { setMsg({ error: true, text: x?.error || 'Harga belum bisa diambil.' }); return; }
    setSheet((s) => ({ ...x.sheet, custom: s.custom, included: s.included, excluded: s.excluded, note: s.note })); setBase('fresh'); setDirty(true);
    setMsg({ text: 'Harga terbaru sudah diambil. Cek dulu, lalu simpan.' });
  }
  // PDF selalu dibuat dari versi yang tersimpan, jadi angka di PDF dan di sistem sama.
  async function offerForPdf() {
    const s = dirty || !saved ? await save() : sheet;
    if (!s) return { error: 'Simpan dulu hitungannya.' };
    const q = sheetResult(s);
    return q.complete ? { offer: { adult: q.adult, child: q.child, infant: q.infant, total: q.total, fromCity: ticketFromCity(request.choices, s.fare), included: s.included, excluded: s.excluded, note: s.note } } : { error: 'Lengkapi harganya dulu.' };
  }

  const line = (l) => (
    <div key={l.id} className="flex items-center justify-between gap-3 py-2 border-b border-slate-100">
      <div className="min-w-0"><p className="text-sm font-medium text-slate-800">{l.label}</p><p className="text-xs text-slate-500">{l.unit} = {idr(l)}</p></div>
      <Money label={`Harga ${l.label}`} prefix={l.cur === 'SAR' ? 'SAR' : 'Rp'} value={l.price} onChange={(v) => setPrice(l.id, v)} />
    </div>
  );
  const field = (label, el) => <div className="flex items-center justify-between gap-3 py-2 border-b border-slate-100"><span className="text-sm font-medium text-slate-800">{label}</span>{el}</div>;
  const res = (label, value, strong) => <div className="flex justify-between gap-3 py-1 text-sm"><span className="text-slate-600">{label}</span><span className={strong ? 'font-extrabold text-slate-900' : 'font-semibold text-slate-800'}>{value}</span></div>;

  return (
    <div className="bg-white rounded-xl border-2 border-orange-200 shadow-card p-4 sm:p-5 lg:col-span-2">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h3 className="text-base font-bold text-slate-900">Hitung HPP dan harga</h3>
          <p className="text-xs text-slate-500 mt-0.5" suppressHydrationWarning>{saved ? `Disimpan ${new Date(saved.at).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })} oleh ${saved.by}` : 'Terisi otomatis dari pilihan customer. Ubah harganya, hasilnya langsung ikut.'}</p>
        </div>
        <button type="button" onClick={refill} disabled={busy} className="px-3 min-h-[40px] rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 disabled:opacity-40">Ambil harga terbaru</button>
      </div>

      {GROUPS.map(([k, title]) => {
        const rows = sheet.lines.filter((l) => (k === 'ticket' ? ['adult', 'child'].includes(l.scope) : l.scope === k));
        return <section key={k} className="mt-4"><h4 className="text-sm font-bold text-slate-700">{title}</h4>{k === 'ticket' && sheet.fare && <FareNote fare={sheet.fare} />}{rows.map(line)}</section>;
      })}

      <section className="mt-4">
        <h4 className="text-sm font-bold text-slate-700">Biaya lainnya</h4>
        {sheet.custom.map((x, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2 py-2 border-b border-slate-100">
            <input aria-label="Nama biaya" className={`${inputCls} flex-1 min-w-[140px]`} maxLength={80} placeholder="Nama biaya" value={x.label} onChange={(e) => setCustom(i, { label: e.target.value })} />
            <select aria-label="Cara hitung" className={inputCls} value={x.scope} onChange={(e) => setCustom(i, { scope: e.target.value })}><option value="shared">Per rombongan</option><option value="person">Per orang</option></select>
            <select aria-label="Mata uang" className={inputCls} value={x.cur} onChange={(e) => setCustom(i, { cur: e.target.value })}><option value="SAR">SAR</option><option value="IDR">Rp</option></select>
            <Money label="Harga biaya lainnya" value={x.price} onChange={(v) => setCustom(i, { price: v })} />
            <button type="button" className="min-h-[40px] px-2 text-sm font-semibold text-red-700" onClick={() => edit((s) => ({ custom: s.custom.filter((_, j) => j !== i) }))}>Hapus</button>
          </div>
        ))}
        <button type="button" className="mt-2 min-h-[40px] text-sm font-semibold text-orange-700" onClick={() => edit((s) => ({ custom: [...s.custom, { label: '', scope: 'shared', cur: 'SAR', qty: 1, unit: '', price: null }] }))}>+ Tambah biaya</button>
      </section>

      <section className="mt-4">
        <h4 className="text-sm font-bold text-slate-700">Kurs dan margin untuk request ini</h4>
        {field('Kurs 1 SAR', <Money label="Kurs 1 SAR" prefix="Rp" max={1000000} value={sheet.kurs} onChange={(v) => edit({ kurs: v || null })} />)}
        {field('Margin', <Money label="Margin persen" prefix="%" max={100} value={sheet.margin} onChange={(v) => edit({ margin: v })} />)}
        {sheet.infants > 0 && field(`Harga jual infant, ${sheet.infants} orang`, <Money label="Harga jual infant" prefix="Rp" value={sheet.infantPrice} onChange={(v) => edit({ infantPrice: v })} />)}
      </section>

      <div aria-live="polite" className="mt-4 rounded-xl bg-orange-50 border border-orange-200 p-4">
        {r.complete ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8">
            <div>{res('Harga per dewasa', rupiah(r.adult), true)}{sheet.children > 0 && res('Harga per anak', rupiah(r.child))}{sheet.infants > 0 && res('Harga per infant', rupiah(r.infant))}{res('Total rombongan', rupiah(r.total), true)}</div>
            <div className="border-t sm:border-t-0 border-orange-200 mt-2 pt-2 sm:mt-0 sm:pt-0">{res('HPP per dewasa', rupiah(r.hppAdult))}{sheet.children > 0 && res('HPP per anak', rupiah(r.hppChild))}{res(sheet.infants ? 'HPP rombongan, tanpa infant' : 'HPP rombongan', rupiah(r.hppTotal))}{res(sheet.infants ? 'Margin rombongan, tanpa infant' : 'Margin rombongan', rupiah(r.profit))}</div>
          </div>
        ) : <p className="text-sm text-slate-800">Hasilnya muncul setelah semua harga diisi. Belum diisi: {r.missing.slice(0, 4).join('; ')}{r.missing.length > 4 ? `; dan ${r.missing.length - 4} lainnya` : ''}.</p>}
      </div>

      <section className="mt-5">
        <h4 className="text-sm font-bold text-slate-700">Isi PDF untuk peserta</h4>
        {[['included', 'Sudah termasuk, satu baris satu poin', 7], ['excluded', 'Belum termasuk, satu baris satu poin', 3], ['note', 'Catatan', 3]].map(([k, label, rows]) => (
          <div key={k} className="mt-2">
            <label htmlFor={`hpp-${k}`} className="block text-xs text-slate-600 mb-1">{label}</label>
            <textarea id={`hpp-${k}`} rows={rows} maxLength={1500} className={`${inputCls} w-full`} value={sheet[k]} onChange={(e) => edit({ [k]: e.target.value })} />
          </div>
        ))}
      </section>

      <div className="flex items-center gap-3 flex-wrap mt-4">
        <button type="button" onClick={save} disabled={busy || (!dirty && !!saved)} className="px-4 min-h-[44px] rounded-lg border-2 border-orange-700 text-orange-800 text-sm font-bold disabled:opacity-40">{busy ? 'Menyimpan...' : 'Simpan'}</button>
        <OfferPdfButton request={request} phone={phone} getOffer={offerForPdf} disabled={busy || !r.complete} />
        <span aria-live="polite" className={`text-sm ${msg?.error ? 'text-red-600' : 'text-emerald-700'}`}>{msg?.text || (dirty ? 'Ada perubahan yang belum disimpan' : '')}</span>
      </div>
      <p className="text-xs text-slate-500 mt-2">PDF hanya berisi harga jual. HPP, kurs, dan margin tidak ikut.</p>
    </div>
  );
}
