'use client';

// Tombol "Undo" untuk peserta yang salah dipindah / salah nominal dana dialihkan.
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { previewUndoTransfer, undoPassengerTransfer } from '@/lib/actions/transfer-undo';
import { blockerText, changedText, rp } from '@/lib/utils/transfer-undo';

export default function UndoTransferButton({ passengerId, fromTrip, toTrip }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [pending, start] = useTransition();

  function load() {
    setOpen(true); setData(null); setError(''); setReason('');
    start(async () => {
      const r = await previewUndoTransfer(passengerId);
      if (r?.error) setError(r.error); else setData(r);
    });
  }

  function save() {
    setError('');
    start(async () => {
      const r = await undoPassengerTransfer({ oldPaxId: passengerId, seen: data.seen, reason });
      if (r?.error) { setError(r.error); return; }
      // Barisnya hilang begitu halaman dimuat ulang, jadi hasilnya lewat alert.
      alert(`${r.name} sudah balik ke ${fromTrip}.\n\nSekarang pindahkan lagi dari halaman trip ${fromTrip} (tombol Pindah Trip) dengan nominal yang benar.`
        + (r.incomeMissing ? `\n\nCatatan dana hangus ${rp(r.forfeit)} di Income ${fromTrip} tidak ketemu otomatis. Tolong cek dan hapus manual kalau ada.` : ''));
      setOpen(false);
      router.refresh();
    });
  }

  const blocked = data?.blockers?.length > 0;
  const changed = changedText(data?.changed);

  return (
    <>
      <button type="button" onClick={load} title="Batalkan pindah trip ini"
        className="shrink-0 text-[11px] px-2 py-0.5 rounded border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 font-semibold">
        ↩ Undo
      </button>
      {open && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => !pending && setOpen(false)}>
          <div className="bg-white rounded-2xl max-w-md w-full max-h-[90vh] overflow-y-auto p-6 shadow-2xl text-left text-sm text-slate-700 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div>
              <h2 className="text-lg font-bold text-brand-700">↩ Undo pindah trip</h2>
              {data && <p className="text-xs text-slate-500"><strong className="text-slate-800">{data.name}</strong> · {fromTrip} → {toTrip}</p>}
            </div>
            {!data && !error && <p className="py-6 text-center text-slate-500">Memuat…</p>}

            {blocked && (
              <div className="bg-amber-50 border border-amber-200 rounded p-3 text-xs text-amber-900">
                <p className="font-bold">Belum bisa di-undo, karena di {toTrip} sudah ada data lain:</p>
                <ul className="list-disc pl-4 mt-1 space-y-0.5">{data.blockers.map((b) => <li key={b.kind}>{blockerText(b)}</li>)}</ul>
                <p className="mt-2">Catat lalu bereskan dulu di {toTrip}, supaya tidak ada yang hilang. Setelah itu klik Undo lagi.</p>
              </div>
            )}

            {data && !blocked && (
              <>
                <div className="bg-slate-50 rounded-lg p-3 text-xs">
                  <p className="font-bold mb-1">Cash in di {toTrip} yang dihapus</p>
                  <ul className="space-y-0.5">
                    {data.rows.map((r, i) => <li key={i} className="flex justify-between gap-3"><span>{r.type}</span><span className="font-mono">{rp(r.amount)}</span></li>)}
                  </ul>
                  <p className="mt-1 pt-1 border-t border-slate-200 flex justify-between font-bold"><span>Total</span><span className="font-mono">{rp(data.moved)}</span></p>
                </div>
                <ul className="list-disc pl-4 text-xs space-y-1">
                  <li>Peserta balik aktif di {fromTrip}. Semua payment di {fromTrip} tetap ada.</li>
                  {data.income_amount != null && <li>Catatan dana hangus {rp(data.income_amount)} di {fromTrip} ikut dihapus.</li>}
                  {data.income_amount == null && data.forfeit > 0 && <li className="text-amber-800">Catatan dana hangus {rp(data.forfeit)} di Income {fromTrip} tidak ketemu otomatis. Cek manual setelah undo.</li>}
                  {data.invoices_reactivated > 0 && <li>{data.invoices_reactivated} invoice {fromTrip} yang dibatalkan saat pindah aktif lagi.</li>}
                  {changed.length > 0 && <li className="text-amber-800">Isian di {toTrip} ini hilang, catat dulu untuk input ulang: <strong>{changed.join(', ')}</strong>.</li>}
                </ul>
                <label className="block text-xs font-bold">Alasan undo
                  <input type="text" autoComplete="off" maxLength={200} disabled={pending} value={reason} onChange={(e) => setReason(e.target.value)}
                    placeholder="Contoh: PIC salah masukin nominal" className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg font-normal text-sm" />
                </label>
              </>
            )}

            {error && <p className="bg-red-50 border border-red-200 rounded p-3 text-xs text-red-700">{error}</p>}

            <div className="flex gap-2 pt-1">
              <button type="button" disabled={pending} onClick={() => setOpen(false)} className="flex-1 py-2 border border-slate-300 font-semibold rounded-lg hover:bg-slate-50">Tutup</button>
              {data && !blocked && (
                <button type="button" onClick={save} disabled={pending || reason.trim().length < 3}
                  className="flex-1 py-2 bg-brand-600 hover:bg-brand-700 text-white font-bold rounded-lg disabled:opacity-50">
                  {pending ? 'Memproses…' : '↩ Undo sekarang'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
