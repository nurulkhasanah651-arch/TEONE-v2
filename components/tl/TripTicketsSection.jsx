// Portal TL — Tour Confirmation per grup (trip): buka & print PDF.
// E-ticket dari PNR Inventory tampil di Dokumen Trip → Tiket Pesawat (InventoryTicketsList).
export default function TripTicketsSection({ tcUrl, groupName }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <h2 className="font-bold text-slate-800 mb-1">🎫 Tour Confirmation</h2>
      <p className="text-[11px] text-slate-500 mb-3">
        Dokumen resmi trip untuk grup ini — klik untuk buka/print. E-ticket ada di Dokumen Trip → Tiket Pesawat.
      </p>
      {tcUrl ? (
        <a
          href={tcUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700"
        >
          📄 Buka Tour Confirmation{groupName ? ` — ${groupName}` : ''} (print → PDF)
        </a>
      ) : (
        <p className="text-xs text-slate-400 italic">Belum dibuat oleh tim operasional.</p>
      )}
    </div>
  );
}
