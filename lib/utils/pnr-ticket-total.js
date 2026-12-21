// Total tiket dari PNR (flight_inventory) per trip — dipakai Estimate Profit supaya baris
// International Flight & Domestic Flight otomatis ikut TOTAL yang diinput di PNR.
// Aturan total SAMA dengan halaman PNR (PnrRow) & sync HPP (lib/actions/pnr.js):
//   - FIT      : total_amount (harga total)
//   - lainnya  : pax × price_per_pax
// Jenis: ticket_type 'domestic' = Domestik; 'group' & 'fit' = Internasional.
// Modul murni (bukan 'use server').
// Path: lib/utils/pnr-ticket-total.js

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

// Baris otomatis (read-only) untuk ditampilkan & dihitung di Estimate Profit.
export function pnrAutoExpenseRows(pnrTotals) {
  const t = pnrTotals || {};
  const rows = [];
  if ((Number(t.international) || 0) > 0) {
    rows.push({ key: 'auto_pnr_intl', category: 'International Flight', label: `Total tiket dari PNR (${t.intlCount} PNR)`, amount: Number(t.international) });
  }
  if ((Number(t.domestic) || 0) > 0) {
    rows.push({ key: 'auto_pnr_dom', category: 'Domestic Flight', label: `Total tiket dari PNR (${t.domCount} PNR)`, amount: Number(t.domestic) });
  }
  return rows;
}
