'use client';

// Dialog "tanggal payment" untuk finance. Menggantikan confirm() di tombol yang mencatat
// uang masuk, supaya cash in jatuh di tanggal uang masuk (sesuai mutasi), bukan tanggal input.
//
//   const { askPayment, paymentPrompt } = usePaymentDatePrompt();
//   const r = await askPayment({ title, message, defaultDate, amount }); // null = batal
//   ... {paymentPrompt} di JSX

import { useCallback, useRef, useState } from 'react';
import { todayWIB } from '@/lib/utils/payment-date';

const digits = (v) => String(v ?? '').replace(/\D/g, '');

// Milestone sudah terisi: server minta finance memilih dulu (belum ada yang ditulis).
//   const { withChoice, choicePrompt } = usePaymentChoice();
//   const r = await withChoice((onExisting) => approve(id, { onExisting })); // null = batal
export function usePaymentChoice() {
  const [req, setReq] = useState(null);
  const resolver = useRef(null);

  const withChoice = useCallback(async (run) => {
    const r = await run(null);
    if (!r?.needs_choice) return r;
    const choice = await new Promise((resolve) => {
      resolver.current?.(null);
      resolver.current = resolve;
      setReq({ message: r.error });
    });
    return choice ? run(choice) : null;
  }, []);

  function finish(choice) {
    resolver.current?.(choice);
    resolver.current = null;
    setReq(null);
  }

  const choicePrompt = req ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="Milestone ini sudah terisi"
      onKeyDown={(e) => { if (e.key === 'Escape') finish(null); }}>
      <div className="w-full max-w-sm bg-white rounded-xl shadow-xl p-5 space-y-3 text-left font-normal normal-case">
        <p className="font-bold text-brand-700">Milestone ini sudah terisi</p>
        <p className="text-xs text-slate-600 whitespace-pre-line">{req.message}</p>
        <button type="button" autoFocus onClick={() => finish('add')}
          className="w-full px-4 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-bold">
          Transfer tambahan
          <span className="block text-[11px] font-normal">Dicatat sebagai transfer baru di tanggalnya sendiri</span>
        </button>
        <button type="button" onClick={() => finish('same')}
          className="w-full px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-semibold">
          Payment yang sama
          <span className="block text-[11px] font-normal">Catatan yang sudah ada tidak diubah</span>
        </button>
        <button type="button" onClick={() => finish(null)} className="w-full text-xs text-slate-500 hover:underline">Batal</button>
      </div>
    </div>
  ) : null;

  return { withChoice, choicePrompt };
}

export function usePaymentDatePrompt() {
  const [req, setReq] = useState(null);
  const resolver = useRef(null);

  const askPayment = useCallback((opts = {}) => new Promise((resolve) => {
    resolver.current?.(null); // dialog sebelumnya yang belum dijawab = batal
    resolver.current = resolve;
    const today = todayWIB();
    const def = opts.defaultDate && opts.defaultDate <= today ? opts.defaultDate : today;
    setReq({ ...opts, date: def, amount: opts.amount == null ? null : digits(opts.amount) });
  }), []);

  function finish(result) {
    resolver.current?.(result);
    resolver.current = null;
    setReq(null);
  }

  const paymentPrompt = req ? (
    <PaymentDateDialog
      req={req}
      onChange={(patch) => setReq((prev) => ({ ...prev, ...patch }))}
      onCancel={() => finish(null)}
      onSubmit={() => finish({ date: req.date, amount: req.amount == null ? null : parseInt(req.amount) || 0 })}
    />
  ) : null;

  return { askPayment, paymentPrompt };
}

function PaymentDateDialog({ req, onChange, onCancel, onSubmit }) {
  const today = todayWIB();
  const validDate = !!req.date && req.date <= today;
  const validAmount = req.amount == null || (parseInt(req.amount) || 0) > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label={req.title}
      onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}>
      <form
        onSubmit={(e) => { e.preventDefault(); if (validDate && validAmount) onSubmit(); }}
        className="w-full max-w-sm bg-white rounded-xl shadow-xl p-5 space-y-3 text-left font-normal normal-case"
      >
        <p className="font-bold text-brand-700">{req.title}</p>
        {req.message && <p className="text-xs text-slate-600 whitespace-pre-line">{req.message}</p>}

        {req.amount != null && (
          <label className="block">
            <span className="text-xs font-semibold text-slate-700 block mb-1">Nominal (Rp)</span>
            <input autoComplete="off" type="text" inputMode="numeric"
              value={req.amount ? Number(req.amount).toLocaleString('id-ID') : ''}
              onChange={(e) => onChange({ amount: digits(e.target.value) })}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white" />
          </label>
        )}

        <label className="block">
          <span className="text-xs font-semibold text-slate-700 block mb-1">Tanggal payment</span>
          <input autoComplete="off" autoFocus type="date" required max={today} value={req.date}
            onChange={(e) => onChange({ date: e.target.value })}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white" />
          <span className="text-[11px] text-slate-500 block mt-1">
            Isi tanggal uang masuk sesuai mutasi. Cash In tercatat di tanggal ini.
          </span>
        </label>

        <div className="flex gap-2 justify-end pt-1">
          <button type="button" onClick={onCancel}
            className="px-4 py-2 rounded-lg border border-slate-300 text-slate-600 text-sm font-semibold">Batal</button>
          <button type="submit" disabled={!validDate || !validAmount}
            className="px-4 py-2 rounded-lg bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white text-sm font-bold">
            {req.submitLabel || 'Simpan'}
          </button>
        </div>
      </form>
    </div>
  );
}
