// E-ticket dari PNR Inventory (flight_inventory.eticket_docs) → daftar siap tampil di portal TL.
// Dibaca langsung tiap halaman dibuka: file baru / diganti / dihapus di PNR Inventory otomatis ikut.
// Dipakai halaman TL (server) dan route unduhnya, jadi aturan "file mana" cuma ada di sini.

const TYPE_LABEL = { fit: 'FIT', domestic: 'Domestik', group: 'Group' };
const TYPE_ORDER = { fit: 0, group: 1, domestic: 2 }; // internasional dulu, lalu domestik

function ticketType(row) {
  return TYPE_LABEL[row?.ticket_type] ? row.ticket_type : 'group'; // default sama dengan PnrRow
}

function docsOf(row) {
  return (Array.isArray(row?.eticket_docs) ? row.eticket_docs : []).filter((d) => d && d.path);
}

// Kunci file = nama file di storage (unik karena diawali waktu upload, dan hanya berisi huruf/angka/._-).
// Nama asli tidak dipakai sebagai kunci: bisa kembar dan bisa berisi karakter khusus.
export function eticketFileKey(path) {
  return String(path || '').split('/').pop();
}

// Cari file yang diminta di daftar file milik PNR. Kalau `fileKey` ada, harus persis cocok.
// `name` hanya untuk link lama yang belum membawa fileKey.
export function findEticketDoc(row, { fileKey, name } = {}) {
  const docs = docsOf(row);
  if (fileKey) return docs.find((d) => eticketFileKey(d.path) === fileKey) || null;
  if (!name) return null;
  return docs.find((d) => d.name === name) || docs.find((d) => eticketFileKey(d.path) === name) || null;
}

// → { files: [...], missing: [{ label, count }] }
// missing = PNR yang sudah diinput tapi file e-ticket-nya belum diupload.
export function buildTripEtickets(rows) {
  const sorted = [...(Array.isArray(rows) ? rows : [])].sort((a, b) =>
    (TYPE_ORDER[ticketType(a)] - TYPE_ORDER[ticketType(b)])
    || String(a.departure_date || '9999').localeCompare(String(b.departure_date || '9999'))
    || (Number(a.id) - Number(b.id)));

  const files = [];
  const missingByLabel = {};
  for (const row of sorted) {
    const label = TYPE_LABEL[ticketType(row)];
    const docs = docsOf(row);
    if (!docs.length) { missingByLabel[label] = (missingByLabel[label] || 0) + 1; continue; }
    const pnr = String(row.pnr || '').trim();
    for (const d of docs) {
      files.push({
        key: `${row.id}:${eticketFileKey(d.path)}`,
        pnrId: row.id,
        fileKey: eticketFileKey(d.path),
        name: d.name || eticketFileKey(d.path) || 'E-Ticket',
        size: Number(d.size) || 0,
        uploadedAt: d.uploaded_at || null,
        label,
        route: (Array.isArray(row.routes) ? row.routes : []).filter(Boolean).join(', '),
        pnr: /^tba$/i.test(pnr) ? '' : pnr,
      });
    }
  }
  return { files, missing: Object.entries(missingByLabel).map(([label, count]) => ({ label, count })) };
}

export function eticketHref({ tripId, brandCode, file, view = false }) {
  const q = new URLSearchParams({ brand: brandCode, f: file.fileKey });
  if (view) q.set('view', '1');
  return `/api/tl-eticket/${encodeURIComponent(tripId)}/${file.pnrId}/${encodeURIComponent(file.name)}?${q}`;
}
