'use client';

// Halaman tim: isi harga, periode musim, kurs, dan margin Umroh Private Khasanah.
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { PRICE_SECTIONS } from '@/lib/private-umroh/calc';
import { fmtTanggal } from '@/lib/private-umroh/options';
import { deletePrivateUmrohPeriod, savePrivateUmrohPeriod, savePrivateUmrohPrice } from '@/lib/actions/private-umroh';

const inputCls = 'px-3 py-2 border border-slate-300 rounded-lg text-base sm:text-sm focus:border-orange-500 focus:ring-2 focus:ring-orange-100 outline-none bg-white';
const STALE_MS = 30 * 86400000;
const fmt = (v) => (typeof v === 'number' ? v.toLocaleString('id-ID', { maximumFractionDigits: 2 }) : '');
const monthLabel = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' });
// "18.000.000" → 18000000, "10,5" → 10.5, selain angka → null
export function parseAngka(t) {
  const s = String(t).trim();
  if (!/^(\d+|\d{1,3}(\.\d{3})+)(,\d{1,2})?$/.test(s)) return null;
  return Number(s.replace(/\./g, '').replace(',', '.'));
}

function PriceField({ id, label, value, updatedAt, onSave }) {
  const [text, setText] = useState(fmt(value));
  const [state, setState] = useState(null); // { type, msg }
  async function commit() {
    if (text.trim() === fmt(value)) return;
    const n = parseAngka(text);
    if (n === null) { setText(fmt(value)); setState({ type: 'error', msg: 'Isi dengan angka.' }); return; }
    setState({ type: 'wait', msg: 'Menyimpan...' });
    const r = await onSave(id, n);
    if (r?.ok) { setText(fmt(n)); setState({ type: 'ok', msg: 'Tersimpan' }); } else setState({ type: 'error', msg: r?.error || 'Gagal menyimpan. Coba lagi.' });
  }
  const stale = updatedAt && Date.now() - new Date(updatedAt).getTime() > STALE_MS;
  const note = state?.msg || (value === undefined ? 'Belum diisi' : updatedAt ? `Diubah ${fmtTanggal(new Date(updatedAt).toISOString().slice(0, 10))}${stale ? ', lebih dari 30 hari' : ''}` : '');
  const color = state ? { ok: 'text-emerald-700', error: 'text-red-600', wait: 'text-slate-500' }[state.type] : value === undefined || stale ? 'text-amber-700' : 'text-slate-500';
  return (
    <div className="flex items-center justify-between gap-3 py-2.5 border-b border-slate-100 last:border-0">
      <div className="min-w-0"><label htmlFor={`f-${id}`} className="block text-sm font-medium text-slate-800">{label}</label><p id={`n-${id}`} aria-live="polite" className={`text-xs ${color}`} suppressHydrationWarning>{note}</p></div>
      <input id={`f-${id}`} aria-describedby={`n-${id}`} inputMode="decimal" autoComplete="off" className={`${inputCls} w-36 text-right shrink-0`} value={text}
        onChange={(e) => { setText(e.target.value); setState(null); }} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
    </div>
  );
}

function PeriodForm({ period, periods, onDone }) {
  const [v, setV] = useState({ name: period?.name || '', start_date: period?.start_date || '', end_date: period?.end_date || '' });
  const [copy, setCopy] = useState(periods[0]?.id ? String(periods[0].id) : '');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const uid = period ? period.id : 'new';
  const changed = !period || ['name', 'start_date', 'end_date'].some((k) => v[k] !== period[k]);
  async function act(fn, ok) {
    setBusy(true); setMsg(null);
    let r; try { r = await fn(); } catch { r = null; }
    setBusy(false);
    if (!r?.ok) { setMsg({ error: true, text: r?.error || 'Gagal menyimpan. Coba lagi.' }); return; }
    if (!period) setV({ name: '', start_date: '', end_date: '' });
    setMsg({ error: !!r.warning, text: r.warning || ok });
    onDone();
  }
  const save = () => act(() => savePrivateUmrohPeriod(period?.id || null, v, period ? null : copy || null), 'Tersimpan');
  return (
    <div className="border border-slate-200 rounded-xl p-4">
      <label className="block text-xs font-semibold text-slate-600 mb-1" htmlFor={`p-n-${uid}`}>{period ? 'Nama periode' : 'Periode baru'}</label>
      <input id={`p-n-${uid}`} className={`${inputCls} w-full`} maxLength={60} placeholder="Contoh: Ramadan" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
        <div className="min-w-0"><label className="block text-xs font-semibold text-slate-600 mb-1" htmlFor={`p-s-${uid}`}>Mulai</label><input id={`p-s-${uid}`} type="date" className={`${inputCls} w-full`} value={v.start_date} onChange={(e) => setV({ ...v, start_date: e.target.value })} /></div>
        <div className="min-w-0"><label className="block text-xs font-semibold text-slate-600 mb-1" htmlFor={`p-e-${uid}`}>Selesai</label><input id={`p-e-${uid}`} type="date" className={`${inputCls} w-full`} value={v.end_date} onChange={(e) => setV({ ...v, end_date: e.target.value })} /></div>
      </div>
      {!period && periods.length > 0 && (
        <div className="mt-3"><label className="block text-xs font-semibold text-slate-600 mb-1" htmlFor="p-copy">Salin harga hotel dari</label>
          <select id="p-copy" className={`${inputCls} w-full`} value={copy} onChange={(e) => setCopy(e.target.value)}><option value="">Jangan salin</option>{periods.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
      )}
      <div className="flex items-center gap-3 flex-wrap mt-3">
        <button type="button" disabled={busy || !changed} onClick={save} className="px-4 min-h-[40px] rounded-lg bg-orange-700 text-white text-sm font-bold disabled:opacity-40">{period ? 'Simpan' : 'Tambah periode'}</button>
        {period && !confirm && <button type="button" disabled={busy} onClick={() => setConfirm(true)} className="px-3 min-h-[40px] text-sm font-semibold text-red-700">Hapus</button>}
        {confirm && (
          <span className="text-sm text-slate-700">Hapus periode ini dan harga hotelnya?{' '}
            <button type="button" disabled={busy} className="font-bold text-red-700 underline min-h-[40px] px-1" onClick={() => act(() => deletePrivateUmrohPeriod(period.id), 'Terhapus')}>Ya, hapus</button>{' '}
            <button type="button" className="font-semibold underline min-h-[40px] px-1" onClick={() => setConfirm(false)}>Batal</button></span>
        )}
        <span aria-live="polite" className={`text-sm ${msg?.error ? 'text-red-600' : 'text-emerald-700'}`}>{msg?.text}</span>
      </div>
    </div>
  );
}

export default function PriceManager({ prices: initial, updated: initialUpdated, periods, canRate, months }) {
  const router = useRouter();
  const [prices, setPrices] = useState({}); // hanya yang diubah di sesi ini
  const [updated, setUpdated] = useState({});
  const [tab, setTab] = useState('periods');
  const [periodId, setPeriodId] = useState('');
  const sections = PRICE_SECTIONS.filter((s) => !s.restricted || canRate);
  const keysOf = (s) => (s.scope === 'month' ? months : s.scope === 'period' ? periods.map((p) => p.id) : [null]).flatMap((x) => s.items.map(([b, l]) => ({ id: x === null ? b : `${b}@${x}`, label: s.scope === 'month' ? monthLabel(x) : l, scope: x })));
  const section = sections.find((s) => s.key === tab);
  const pid = periods.some((p) => String(p.id) === periodId) ? periodId : String(periods[0]?.id || '');
  const fields = section ? keysOf(section).filter((k) => section.scope !== 'period' || String(k.scope) === pid) : [];

  const all = { ...initial, ...prices };
  const allUpdated = { ...initialUpdated, ...updated };
  async function save(key, value) {
    let r; try { r = await savePrivateUmrohPrice(key, value); } catch { r = null; }
    if (r?.ok) { setPrices((p) => ({ ...p, [key]: value })); setUpdated((u) => ({ ...u, [key]: r.updated_at })); }
    return r;
  }
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5">
      <label htmlFor="pm-tab" className="block text-sm font-semibold text-slate-700 mb-1">Bagian harga</label>
      <select id="pm-tab" className={`${inputCls} w-full`} value={tab} onChange={(e) => setTab(e.target.value)}>
        <option value="periods">Periode musim{periods.length ? '' : ' (belum ada)'}</option>
        {sections.map((s) => { const n = keysOf(s).filter((k) => all[k.id] === undefined).length; return <option key={s.key} value={s.key}>{s.label}{n ? ` (${n} belum diisi)` : ''}</option>; })}
      </select>

      {tab === 'periods' && (
        <div className="space-y-3 mt-4">
          <p className="text-sm text-slate-600">Harga hotel mengikuti periode ini. Tanggal yang tidak masuk periode mana pun dihitung CS.</p>
          {periods.map((p) => <PeriodForm key={`${p.id}-${p.name}-${p.start_date}-${p.end_date}`} period={p} periods={periods} onDone={() => router.refresh()} />)}
          <PeriodForm key="new" periods={periods} onDone={() => router.refresh()} />
        </div>
      )}
      {section && (
        <div className="mt-4">
          <p className="text-sm text-slate-600 mb-2">{section.unit}</p>
          {section.scope === 'period' && (periods.length
            ? <><label htmlFor="pm-period" className="block text-sm font-semibold text-slate-700 mb-1">Periode</label>
              <select id="pm-period" className={`${inputCls} w-full mb-2`} value={pid} onChange={(e) => setPeriodId(e.target.value)}>{periods.map((p) => <option key={p.id} value={p.id}>{p.name}, {fmtTanggal(p.start_date)} - {fmtTanggal(p.end_date)}</option>)}</select></>
            : <p className="text-sm text-amber-800">Tambah dulu periodenya di bagian Periode musim.</p>)}
          {fields.map((f) => <PriceField key={f.id} id={f.id} label={f.label} value={all[f.id]} updatedAt={allUpdated[f.id]} onSave={save} />)}
        </div>
      )}
    </div>
  );
}
