// Total tiket dari PNR (flight_inventory) per trip — dipakai Estimate Profit supaya baris
// International Flight & Domestic Flight otomatis ikut TOTAL yang diinput di PNR.
// Aturan total SAMA dengan halaman PNR (PnrRow) & sync HPP (lib/actions/pnr.js):
//   - FIT      : total_amount (harga total)
//   - lainnya  : pax × price_per_pax
// Jenis: ticket_type 'domestic' = Domestik; 'group' & 'fit' = Internasional.
// Modul murni (bukan 'use server').
// Path: lib/utils/pnr-ticket-total.js

// Otomatis tiket dari PNR hanya untuk trip berangkat MULAI tanggal ini. Trip sebelumnya
// (Des 2026 – Feb 2027 dan yang lebih lama) tetap pakai baris tiket manual seperti dulu.
export const PNR_AUTO_FROM = '2027-03-01';

// true kalau trip ini memakai total tiket dari PNR: berangkat >= PNR_AUTO_FROM dan tidak cancelled.
// Trip tanpa tanggal berangkat tetap manual sampai tanggalnya diisi.
export function pnrAutoApplies(trip) {
  if (!trip || trip.status === 'cancelled') return false;
  const d = String(trip.departure || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= PNR_AUTO_FROM;
}

const _n = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

export function pnrTicketTotal(row) {
  if (!row) return 0;
  if (row.ticket_type === 'fit') return _n(row.total_amount);
  return _n(row.pax) * _n(row.price_per_pax);
}

export function pnrKind(row) {
  return row?.ticket_type === 'domestic' ? 'domestic' : 'international';
}

// rows: baris flight_inventory (punya trip_id). Return { [tripId]: { international, domestic, intlCount, domCount } }
export function pnrTotalsByTrip(rows) {
  const out = {};
  for (const r of (rows || [])) {
    if (!r || !r.trip_id) continue;
    const t = out[r.trip_id] || (out[r.trip_id] = { international: 0, domestic: 0, intlCount: 0, domCount: 0 });
    const amt = pnrTicketTotal(r);
    if (pnrKind(r) === 'domestic') { t.domestic += amt; t.domCount += 1; }
    else { t.international += amt; t.intlCount += 1; }
  }
  return out;
}

// Kategori expense yang DIGANTI total PNR (hanya kategori tiket utama; "Additional Flight Cost"
// dsb tetap manual).
const INTL_CATS = ['international flight', 'tiket internasional'];
const DOM_CATS = ['domestic flight', 'tiket domestik'];

export function flightKindOfCategory(category) {
  const c = String(category || '').trim().toLowerCase();
  if (INTL_CATS.includes(c)) return 'international';
  if (DOM_CATS.includes(c)) return 'domestic';
  return null;
}

// true kalau baris expense manual ini diganti total PNR (PNR jenis tsb sudah ada & total > 0).
export function isReplacedByPnr(expenseRow, pnrTotals) {
  if (!expenseRow || expenseRow.type === 'hotel' || !pnrTotals) return false;
  const kind = flightKindOfCategory(expenseRow.category);
  if (!kind) return false;
  return (Number(pnrTotals[kind]) || 0) > 0;
}

// Baris tiket dari PNR untuk Estimate Profit. amount = total PNR (nilai bawaan); ops bisa
// override per vendor (vendor.pnr_override), lihat pnrRowAmount.
export function pnrAutoExpenseRows(pnrTotals) {
  const t = pnrTotals || {};
  const rows = [];
  if ((Number(t.international) || 0) > 0) {
    rows.push({ key: 'auto_pnr_intl', kind: 'international', category: 'International Flight', label: `Total tiket dari PNR (${t.intlCount} PNR)`, amount: Number(t.international) });
  }
  if ((Number(t.domestic) || 0) > 0) {
    rows.push({ key: 'auto_pnr_dom', kind: 'domestic', category: 'Domestic Flight', label: `Total tiket dari PNR (${t.domCount} PNR)`, amount: Number(t.domestic) });
  }
  return rows;
}

// Override nominal tiket yang diedit ops: { international: number|null, domestic: number|null }.
// null/kosong = ikut total PNR.
export function normalizePnrOverride(o) {
  const one = (v) => { if (v === '' || v == null) return null; const n = Number(String(v).replace(/[^0-9-]/g, '')); return Number.isFinite(n) ? n : null; };
  return { international: one(o?.international), domestic: one(o?.domestic) };
}

// Nominal yang dipakai untuk 1 baris tiket PNR: hasil edit ops kalau ada, else total PNR.
export function pnrRowAmount(row, override) {
  const o = override?.[row?.kind];
  return (o != null && o !== '') ? (Number(o) || 0) : (Number(row?.amount) || 0);
}

// Total biaya tiket PNR (internasional + domestik) untuk 1 vendor, menghormati override.
export function pnrExpenseTotal(pnrTotals, override) {
  return pnrAutoExpenseRows(pnrTotals).reduce((s, r) => s + pnrRowAmount(r, override), 0);
}
