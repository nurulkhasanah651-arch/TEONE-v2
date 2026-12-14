'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { saveMitra, saveFeeTemplate, payoutMitraFee } from '@/lib/actions/mitra';

function fmtRupiah(n) { return 'Rp ' + (Number(n) || 0).toLocaleString('id-ID'); }
const periodNow = () => new Date().toISOString().slice(0, 7);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
function monthLabel(key) {
  if (!key) return 'Tanpa tanggal';
  const [y, m] = key.split('-');
  return `${MONTHS[parseInt(m, 10) - 1] || m} ${y}`;
}

export default function MitraMasterClient({ stats = [], template = [] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [tab, setTab] = useState('mitra');
  const [msg, setMsg] = useState(null);
  const [tpl, setTpl] = useState(template.map((t) => ({ category: t.category, fee: t.fee })));
  const [form, setForm] = useState({ id: '', name: '', phone: '', email: '', notes: '' });

  const [monthFilter, setMonthFilter] = useState('all');   // bulan keberangkatan trip (YYYY-MM)
  const [payFilter, setPayFilter] = useState('all');       // all | lunas | belum
  const [openPax, setOpenPax] = useState({});              // mitra.id -> tampilkan daftar peserta

  const totalRemaining = stats.reduce((s, m) => s + (m.remaining || 0), 0);

  // Bulan yg tersedia = bulan keberangkatan trip dari peserta mitra (sama dgn filter Payment Checklist)
  const availableMonths = useMemo(() => {
    const set = new Set();
    for (const m of stats) for (const p of (m.pax || [])) if (p.month) set.add(p.month);
    return Array.from(set).sort().reverse();
  }, [stats]);

  const filtering = monthFilter !== 'all' || payFilter !== 'all';

  // Hitung ulang angka per mitra sesuai filter. Lunas/belum lunas dari Payment Checklist.
  const view = useMemo(() => stats.map((m) => {
    const rows = (m.pax || []).filter((p) => {
      if (monthFilter !== 'all' && p.month !== monthFilter) return false;
      if (payFilter === 'lunas' && !p.lunas) return false;
      if (payFilter === 'belum' && p.lunas) return false;
      return true;
    });
    const trips = {};
    let fee = 0, lunas = 0;
    for (const r of rows) {
      fee += r.fee || 0;
      if (r.lunas) lunas += 1;
      if (!trips[r.trip_id]) trips[r.trip_id] = { name: r.tripName, cat: r.cat, departure: r.departure, count: 0, lunas: 0 };
      trips[r.trip_id].count += 1;
      if (r.lunas) trips[r.trip_id].lunas += 1;
    }
    return {
      ...m, rows, viewSold: rows.length, viewFee: fee, viewLunas: lunas, viewBelum: rows.length - lunas,
      viewTrips: Object.values(trips).sort((a, b) => String(a.departure || '').localeCompare(String(b.departure || ''))),
    };
  }).filter((m) => !filtering || m.viewSold > 0), [stats, monthFilter, payFilter, filtering]);

  const viewTotals = useMemo(() => view.reduce((s, m) => ({
    pax: s.pax + m.viewSold, lunas: s.lunas + m.viewLunas, fee: s.fee + m.viewFee,
  }), { pax: 0, lunas: 0, fee: 0 }), [view]);

  function flash(t, e) { setMsg({ t, e }); setTimeout(() => setMsg(null), 3500); }

  function submitMitra() {
    startTransition(async () => {
      const fd = new FormData();
      Object.entries(form).forEach(([k, v]) => fd.set(k, v));
      const r = await saveMitra(fd);
      if (r?.error) return flash(r.error, true);
      flash('Mitra tersimpan'); setForm({ id: '', name: '', phone: '', email: '', notes: '' }); router.refresh();
    });
  }
  function saveTpl() {
    startTransition(async () => {
      const r = await saveFeeTemplate(tpl);
      if (r?.error) return flash(r.error, true);
      flash('Template fee tersimpan'); router.refresh();
    });
  }
  function payout(m) {
    const amt = prompt(`Cairkan fee ${m.name}. Sisa: ${fmtRupiah(m.remaining)}\nMasukkan jumlah:`, String(m.remaining));
    if (!amt) return;
    startTransition(async () => {
      const r = await payoutMitraFee(m.id, Number(String(amt).replace(/\D/g, '')), periodNow());
      if (r?.error) return flash(r.error, true);
      flash('Fee dicairkan & tercatat di accounting'); router.refresh();
    });
  }

  const input = 'px-2 py-1.5 border border-slate-300 rounded text-sm';

  return (
    <div className="space-y-4">
      {msg && <div className={`px-4 py-2 rounded text-sm ${msg.e ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'}`}>{msg.t}</div>}

      {totalRemaining > 0 && (
        <div className="p-3 bg-amber-50 border border-amber-300 rounded-lg text-sm">
          🔔 <strong>Fee mitra belum dicairkan: {fmtRupiah(totalRemaining)}</strong> — segera proses pencairan (awal bulan).
        </div>
      )}

      <div className="flex gap-2">
        {[['mitra', '🤝 Mitra & Penjualan'], ['fee', '💰 Template Fee']].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-3 py-1.5 rounded text-sm font-semibold ${tab === k ? 'bg-brand-500 text-white' : 'bg-slate-100 text-slate-600'}`}>{l}</button>
        ))}
      </div>

      {tab === 'fee' ? (
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="font-bold text-slate-700 mb-3">Fee per kategori trip (Rp / pax closing)</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {tpl.map((t, i) => (
              <div key={i} className="flex items-center gap-2">
                <input type="text" value={t.category}
                  onChange={(e) => { const next = [...tpl]; next[i] = { ...t, category: e.target.value }; setTpl(next); }}
                  placeholder="Nama kategori" className={input + ' w-32'} />
                <input type="text" inputMode="numeric" value={Number(t.fee).toLocaleString('id-ID')}
                  onChange={(e) => { const n = e.target.value.replace(/\D/g, ''); const next = [...tpl]; next[i] = { ...t, fee: Number(n) || 0 }; setTpl(next); }}
                  className={input + ' flex-1 font-mono'} />
                <button onClick={() => setTpl(tpl.filter((_, x) => x !== i))} className="text-red-500 text-sm px-2" title="Hapus">✕</button>
              </div>
            ))}
          </div>
          <div className="flex gap-2 mt-3">
            <button onClick={() => setTpl([...tpl, { category: '', fee: 0 }])} className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-semibold rounded">+ Tambah Kategori Custom</button>
            <button onClick={saveTpl} disabled={pending} className="px-4 py-2 bg-green-600 text-white text-sm font-bold rounded">💾 Simpan Template</button>
          </div>
        </div>
      ) : (
        <>
          {/* Form tambah mitra */}
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="font-bold text-slate-700 mb-2">{form.id ? 'Edit Mitra' : '+ Tambah Mitra'}</p>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Nama mitra" className={input} />
              <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="No HP (untuk login)" className={input} />
              <input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="Email (opsional)" className={input} />
              <input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Catatan" className={input} />
            </div>
            <button onClick={submitMitra} disabled={pending} className="mt-2 px-4 py-2 bg-brand-500 text-white text-sm font-bold rounded">{form.id ? 'Simpan' : 'Tambah'}</button>
            {form.id && <button onClick={() => setForm({ id: '', name: '', phone: '', email: '', notes: '' })} className="ml-2 text-sm text-slate-500">batal</button>}
          </div>

          {/* Filter bulan + status lunas */}
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
              <div>
                <label className="text-xs font-bold text-slate-600 uppercase block mb-1">📅 Bulan Keberangkatan</label>
                <select value={monthFilter} onChange={(e) => setMonthFilter(e.target.value)} className={input + ' w-full bg-white'}>
                  <option value="all">Semua Bulan</option>
                  {availableMonths.map((k) => <option key={k} value={k}>{monthLabel(k)}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-600 uppercase block mb-1">💳 Status Bayar Peserta</label>
                <select value={payFilter} onChange={(e) => setPayFilter(e.target.value)} className={input + ' w-full bg-white'}>
                  <option value="all">Semua</option>
                  <option value="lunas">✅ Lunas</option>
                  <option value="belum">⏳ Belum Lunas</option>
                </select>
              </div>
              <div className="text-sm text-slate-600">
                <b>{viewTotals.pax}</b> pax · <span className="text-green-700 font-semibold">✅ {viewTotals.lunas} lunas</span> · <span className="text-amber-700 font-semibold">⏳ {viewTotals.pax - viewTotals.lunas} belum</span>
                <br /><span className="text-xs text-slate-500">Fee {filtering ? 'sesuai filter' : 'total'}: {fmtRupiah(viewTotals.fee)}</span>
              </div>
            </div>
            <p className="text-[11px] text-slate-400 mt-2">Status lunas otomatis dari Payment Checklist (total bayar ≥ harga bayar peserta).</p>
          </div>

          {/* List mitra + stats */}
          <div className="space-y-3">
            {view.length === 0 ? <p className="text-sm text-slate-500 text-center py-4">{filtering ? 'Tidak ada closingan mitra untuk filter ini.' : 'Belum ada mitra.'}</p> : view.map((m) => (
              <div key={m.id} className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div>
                    <p className="font-bold text-slate-800">{m.name} {!m.active && <span className="text-[10px] px-1 bg-slate-200 rounded">nonaktif</span>}</p>
                    <p className="text-xs text-slate-500">{m.phone || '—'}{m.email ? ` · ${m.email}` : ''}{m.user_id ? ' · ✅ akun aktif' : ' · belum login'}</p>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={() => setForm({ id: m.id, name: m.name, phone: m.phone || '', email: m.email || '', notes: m.notes || '' })} className="text-xs px-2 py-1 bg-slate-100 rounded">Edit</button>
                    {m.remaining > 0 && <button onClick={() => payout(m)} disabled={pending} className="text-xs px-2 py-1 bg-green-600 text-white rounded font-bold">Cairkan Fee</button>}
                  </div>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-2 mt-3 text-center">
                  <div className="bg-slate-50 rounded p-2"><p className="text-[10px] text-slate-500 uppercase font-bold">Terjual{filtering ? ' (filter)' : ''}</p><p className="text-lg font-bold text-brand-700">{m.viewSold}</p></div>
                  <div className="bg-slate-50 rounded p-2"><p className="text-[10px] text-slate-500 uppercase font-bold">Lunas / Belum</p><p className="text-sm font-bold"><span className="text-green-700">✅ {m.viewLunas}</span> <span className="text-amber-700">⏳ {m.viewBelum}</span></p></div>
                  <div className="bg-slate-50 rounded p-2"><p className="text-[10px] text-slate-500 uppercase font-bold">Fee {filtering ? '(filter)' : 'Total'}</p><p className="text-sm font-bold text-slate-800">{fmtRupiah(m.viewFee)}</p></div>
                  <div className="bg-green-50 rounded p-2"><p className="text-[10px] text-green-600 uppercase font-bold">Dicairkan (total)</p><p className="text-sm font-bold text-green-700">{fmtRupiah(m.paid)}</p></div>
                  <div className="bg-amber-50 rounded p-2"><p className="text-[10px] text-amber-600 uppercase font-bold">Sisa (total)</p><p className="text-sm font-bold text-amber-700">{fmtRupiah(m.remaining)}</p></div>
                </div>
                {m.viewTrips.length > 0 && (
                  <div className="mt-2 text-xs text-slate-600">
                    <span className="font-semibold">Trip:</span> {m.viewTrips.map((t) => `${t.name} (${t.count} pax · ✅ ${t.lunas}/${t.count} lunas · ${t.cat})`).join(' · ')}
                  </div>
                )}
                {m.rows.length > 0 && (
                  <div className="mt-2">
                    <button onClick={() => setOpenPax({ ...openPax, [m.id]: !openPax[m.id] })} className="text-xs text-brand-600 font-semibold hover:underline">
                      {openPax[m.id] ? '▲ Sembunyikan peserta' : `▼ Lihat ${m.rows.length} peserta`}
                    </button>
                    {openPax[m.id] && (
                      <table className="w-full text-xs mt-2">
                        <thead className="text-[10px] uppercase text-slate-500 bg-slate-50">
                          <tr><th className="text-left px-2 py-1">Peserta</th><th className="text-left px-2 py-1">Trip</th><th className="text-left px-2 py-1">Berangkat</th><th className="text-right px-2 py-1">Sisa Tagihan</th><th className="text-center px-2 py-1">Status</th></tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {m.rows.map((p) => (
                            <tr key={p.id}>
                              <td className="px-2 py-1 text-slate-700">{p.name}</td>
                              <td className="px-2 py-1 text-slate-600">{p.tripName}</td>
                              <td className="px-2 py-1 text-slate-500">{monthLabel(p.month)}</td>
                              <td className="px-2 py-1 text-right font-mono">{p.lunas ? '—' : (p.expected > 0 ? fmtRupiah(p.remaining) : 'harga belum diisi')}</td>
                              <td className="px-2 py-1 text-center">
                                <a href={`/finance/payments/${p.trip_id}`} className={`inline-block px-2 py-0.5 rounded font-semibold ${p.lunas ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>
                                  {p.lunas ? '✅ Lunas' : '⏳ Belum Lunas'}
                                </a>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
