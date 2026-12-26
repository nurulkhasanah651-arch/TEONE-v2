// Portal TL — tiket pesawat yang otomatis masuk dari PNR Inventory (FIT, Domestik, Group).
// Tampil di Dokumen Trip → Tiket Pesawat. Presentasional saja.
import { eticketHref } from '@/lib/utils/trip-etickets';

const LABEL_CLS = {
  FIT: 'bg-purple-100 text-purple-700',
  Domestik: 'bg-teal-100 text-teal-700',
  Group: 'bg-sky-100 text-sky-700',
};

export default function InventoryTicketsList({ tripId, brandCode, files = [], missing = [], isTL = false }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[10px] text-slate-500">
        🔄 Otomatis dari PNR Inventory{!isTL && ' — tidak perlu upload ulang di sini'}
      </p>
      {files.map((f) => (
        <div key={f.key} className="p-2 rounded bg-slate-50 hover:bg-slate-100">
          <div className="flex items-start gap-2">
            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${LABEL_CLS[f.label] || LABEL_CLS.Group}`}>{f.label}</span>
            <p className="text-sm font-semibold text-slate-800 break-words min-w-0">{f.name}</p>
          </div>
          {(f.route || f.pnr) && (
            <p className="text-xs text-slate-500 mt-0.5 break-words">
              {f.route && `✈ ${f.route}`}{f.route && f.pnr && ' · '}{f.pnr && `PNR ${f.pnr}`}
            </p>
          )}
          <div className="flex items-center gap-3 mt-1">
            <a
              href={eticketHref({ tripId, brandCode, file: f, view: true })}
              target="_blank"
              rel="noreferrer"
              className="text-[11px] font-bold text-blue-700 hover:underline"
            >
              👁 Lihat
            </a>
            <a
              href={eticketHref({ tripId, brandCode, file: f })}
              download={f.name}
              className="text-[11px] font-bold text-blue-700 hover:underline"
            >
              ⬇ Download
            </a>
          </div>
        </div>
      ))}
      {missing.length > 0 && (
        <p className="text-xs text-amber-700">
          ⏳ File e-ticket belum diupload di PNR Inventory: {missing.map((m) => `${m.label}${m.count > 1 ? ` (${m.count} PNR)` : ''}`).join(', ')}
        </p>
      )}
    </div>
  );
}
