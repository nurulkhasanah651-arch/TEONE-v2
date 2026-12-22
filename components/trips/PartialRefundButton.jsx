'use client';

// Refund SEBAGIAN: kembalikan kelebihan transfer / optional yang batal. Peserta TETAP ikut trip.
// (Tombol "💸 Refund" di sebelahnya untuk peserta yang BATAL.)

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { createPartialRefund, getPartialRefundInfo } from '@/lib/actions/refunds';
import { fmtDate, fmtRupiah } from '@/lib/utils/format';
import { PARTIAL_KINDS, partialReasonLabel } from '@/lib/utils/partial-refund';

const digits = (v) => String(v ?? '').replace(/\D/g, '');
const EMPTY = { kind: 'kelebihan', type: '', amount: '', detail: '', method: 'transfer', bankName: '', accountNo: '', accountName: '' };
const inputCls = 'w-full text-sm px-3 py-2 border border-slate-300 rounded-lg bg-white';

export default function PartialRefundButton({ passenger, refunds = [] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const set = (patch) => { setError(''); setForm((f) => ({ ...f, ...patch })); };

  const name = passenger?.customers?.name || passenger?.name || 'peserta';

  function openForm() {
    setOpen(true); setInfo(null); setError(''); setSaved(false); setForm(EMPTY);
    getPartialRefundInfo(passenger.id).then((r) => {
      if (r?.error) { setError(r.error); return; }
      setInfo(r);
      // Tawaran awal: kalau memang ada kelebihan, isi dari payment terakhir yang cukup.
      if (r.overpaid > 0) {
        const src = [...r.types].reverse().find((t) => !t.optionalOnly && t.available >= r.overpaid);
        if (src) setForm({ ...EMPTY, type: src.type, amount: String(r.overpaid) });
      }
    }).catch(() => setError('Gagal membaca pembayaran. Coba lagi.'));
  }

  const src = info?.types.find((t) => t.type === form.type) || null;
  const kind = src?.optionalOnly ? 'optional' : form.kind;
  const amount = Number(form.amount) || 0;
  const paidAfter = (info?.paid || 0) - amount;
  const billAfter = (info?.bill || 0) - (kind === 'optional' ? amount : 0);
  const sisaAfter = Math.max(billAfter - paidAfter, 0);
  const sisaNow = Math.max((info?.bill || 0) - (info?.paid || 0), 0);
  const tooMuch = !!src && amount > src.available;
  const makesDebt = !!src && amount > 0 && sisaAfter > sisaNow;

  function submit(e) {
    e.preventDefault();
    if (!src) { setError('Pilih payment asal refund.'); return; }
    if (!(amount > 0)) { setError('Isi nominal refund.'); return; }
    if (tooMuch) { setError(`Maksimal ${fmtRupiah(src.available)} dari payment ${src.type}.`); return; }
    startTransition(async () => {
      const r = await createPartialRefund({
        passengerId: passenger.id, kind, paymentType: src.type, amount, detail: form.detail,
        refundMethod: form.method, bankName: form.bankName, accountNo: form.accountNo, accountName: form.accountName,
      });
      if (r?.error) { setError(r.error); return; }
      setSaved(true);
      router.refresh();
    });
  }

  return (
    <>
      {refunds.map((r) => (
        <span key={r.id} title={`${partialReasonLabel(r.reason)}${r.reason_detail ? ` · ${r.reason_detail}` : ''}`}
          className={`text-[11px] px-2 py-0.5 rounded border font-semibold ${r.status === 'approved' ? 'bg-rose-50 border-rose-200 text-rose-800' : 'bg-amber-50 border-amber-200 text-amber-800'}`}>
          ↩ {fmtRupiah(r.refund_amount)} {r.status === 'approved' ? 'direfund' : 'menunggu finance'}
        </span>
      ))}
      <button type="button" onClick={openForm}
        className="text-xs px-2 py-1 rounded border border-rose-300 bg-white hover:bg-rose-50 text-rose-700 font-semibold"
        title="Kembalikan kelebihan transfer / optional yang batal. Peserta tetap ikut trip.">
        ↩ Refund Sebagian
      </button>

      {open && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4 overflow-y-auto" role="dialog" aria-modal="true" aria-label="Refund sebagian"
          onClick={() => !pending && setOpen(false)}>
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl my-8" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-bold text-rose-700">↩ Refund Sebagian</h2>
            <p className="text-xs text-slate-500 mb-4">
              <span className="font-semibold text-slate-800">{name}</span> tetap ikut trip. Untuk peserta yang batal, pakai tombol 💸 Refund.
            </p>

            {saved ? (
              <div className="space-y-4">
                <div className="p-3 rounded-lg bg-green-50 border border-green-200 text-sm text-green-900">
                  Refund {fmtRupiah(amount)} sudah diajukan. Setelah uangnya ditransfer, finance klik <b>Sudah Ditransfer</b> di menu <a href="/refunds" className="underline font-semibold">Refunds</a>. Cicilan peserta baru berkurang setelah itu.
                </div>
                <button type="button" onClick={() => setOpen(false)} className="w-full py-2 bg-brand-600 hover:bg-brand-700 text-white font-bold rounded-lg">Tutup</button>
              </div>
            ) : !info ? (
              <div className="space-y-4">
                <p className="text-sm text-slate-500">{error ? <span className="text-red-700">⚠ {error}</span> : 'Memuat pembayaran…'}</p>
                <button type="button" onClick={() => setOpen(false)} className="w-full py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg">Tutup</button>
              </div>
            ) : (
              <form onSubmit={submit} className="space-y-3">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <Stat label="Tagihan" value={info.bill} />
                  <Stat label="Dibayar" value={info.paid} />
                  <Stat label={info.overpaid > 0 ? 'Kelebihan' : 'Sisa'} value={info.overpaid > 0 ? info.overpaid : sisaNow} tone={info.overpaid > 0 ? 'text-rose-700' : ''} />
                </div>

                {info.history.length > 0 && (
                  <ul className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-2 space-y-0.5">
                    {info.history.map((r) => (
                      <li key={r.id}>↩ {fmtRupiah(r.refund_amount)} · {partialReasonLabel(r.reason)} · {r.status === 'approved' ? `direfund ${fmtDate(r.processed_at)}` : 'menunggu finance'}</li>
                    ))}
                  </ul>
                )}

                <label className="block">
                  <span className="block text-xs font-bold text-slate-700 mb-1">Diambil dari payment *</span>
                  <select value={form.type} onChange={(e) => set({ type: e.target.value })} className={inputCls}>
                    <option value="">Pilih payment</option>
                    {info.types.map((t) => <option key={t.type} value={t.type}>{t.type} · {fmtRupiah(t.available)}</option>)}
                  </select>
                </label>

                <fieldset>
                  <legend className="block text-xs font-bold text-slate-700 mb-1">Jenis refund *</legend>
                  <div className="grid grid-cols-2 gap-2">
                    {Object.entries(PARTIAL_KINDS).map(([k, v]) => (
                      <button key={k} type="button" aria-pressed={kind === k} disabled={!!src?.optionalOnly && k !== 'optional'} onClick={() => set({ kind: k })}
                        className={`p-2 text-xs rounded border-2 font-semibold disabled:opacity-40 ${kind === k ? 'border-rose-500 bg-rose-50 text-rose-800' : 'border-slate-200 text-slate-600 hover:border-slate-300'}`}>
                        {v.icon} {v.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {kind === 'optional' ? 'Biayanya batal, jadi tagihan peserta ikut turun.' : 'Uang lebih yang dikembalikan. Tagihan peserta tidak berubah.'}
                  </p>
                </fieldset>

                <label className="block">
                  <span className="block text-xs font-bold text-slate-700 mb-1">Nominal refund (Rp) *</span>
                  <input autoComplete="off" type="text" inputMode="numeric" placeholder="0" className={`${inputCls} font-mono`}
                    value={form.amount ? Number(form.amount).toLocaleString('id-ID') : ''}
                    onChange={(e) => set({ amount: digits(e.target.value) })} />
                </label>

                {amount > 0 && src && (
                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                    <Row label="Dibayar setelah refund" value={fmtRupiah(paidAfter)} />
                    <Row label="Tagihan setelah refund" value={fmtRupiah(billAfter)} />
                    <Row label="Sisa tagihan" value={sisaAfter > 0 ? fmtRupiah(sisaAfter) : 'Lunas'} bold />
                    {makesDebt && (
                      <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">
                        ⚠ Nominal ini lebih besar dari kelebihan bayarnya, jadi peserta akan punya sisa tagihan {fmtRupiah(sisaAfter)}. Kalau biayanya memang batal, pilih {PARTIAL_KINDS.optional.label}.
                      </p>
                    )}
                  </div>
                )}

                <label className="block">
                  <span className="block text-xs font-bold text-slate-700 mb-1">Keterangan</span>
                  <input autoComplete="off" type="text" value={form.detail} onChange={(e) => set({ detail: e.target.value })} placeholder="cth: salah transfer 2x, batal ikut Titlis" className={inputCls} />
                </label>

                <label className="block">
                  <span className="block text-xs font-bold text-slate-700 mb-1">Dikembalikan lewat</span>
                  <select value={form.method} onChange={(e) => set({ method: e.target.value })} className={inputCls}>
                    <option value="transfer">Transfer Bank</option>
                    <option value="cash">Cash</option>
                    <option value="other">Lainnya</option>
                  </select>
                </label>
                {form.method === 'transfer' && (
                  <div className="grid grid-cols-2 gap-2">
                    <input autoComplete="off" aria-label="Nama bank" value={form.bankName} onChange={(e) => set({ bankName: e.target.value })} placeholder="Nama bank" className={inputCls} />
                    <input autoComplete="off" aria-label="Nomor rekening" value={form.accountNo} onChange={(e) => set({ accountNo: e.target.value })} placeholder="Nomor rekening" className={`${inputCls} font-mono`} />
                    <input autoComplete="off" aria-label="Nama pemilik rekening" value={form.accountName} onChange={(e) => set({ accountName: e.target.value })} placeholder="Nama pemilik rekening" className={`${inputCls} col-span-2`} />
                  </div>
                )}

                {error && <p className="p-2 bg-red-50 border border-red-200 rounded text-xs text-red-700">⚠ {error}</p>}

                <div className="flex gap-2 pt-1">
                  <button type="button" onClick={() => setOpen(false)} disabled={pending} className="flex-1 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg">Batal</button>
                  <button type="submit" disabled={pending || !src || !(amount > 0) || tooMuch} className="flex-1 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg disabled:opacity-50">
                    {pending ? 'Menyimpan…' : 'Ajukan Refund'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function Stat({ label, value, tone = 'text-slate-800' }) {
  return (
    <div className="bg-slate-50 border border-slate-200 rounded-lg p-2">
      <p className="text-[10px] font-bold text-slate-500 uppercase">{label}</p>
      <p className={`text-xs font-bold ${tone || 'text-slate-800'}`}>{fmtRupiah(value)}</p>
    </div>
  );
}

function Row({ label, value, bold = false }) {
  return (
    <div className={`flex justify-between ${bold ? 'font-bold border-t border-slate-200 pt-1' : ''}`}>
      <span>{label}</span><span className="font-mono">{value}</span>
    </div>
  );
}
