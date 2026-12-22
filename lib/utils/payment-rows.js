// Baca/tulis participant_payments: SATU baris = SATU transfer, dengan tanggal masing-masing.
// Satu milestone peserta boleh punya beberapa baris (cicil / tambahan), jadi pembacanya harus
// MENJUMLAH per peserta + type, jangan .maybeSingle(). Payment baru tidak pernah menimpa baris
// lain, dan baris yang sudah direkap (dibuat sebelum 22 Des 2026) tidak pernah diubah.
import { isRecapLocked, sameAmount } from '@/lib/utils/payment-date';

const fmtRp = (n) => 'Rp ' + (Number(n) || 0).toLocaleString('id-ID');
const sum = (rows) => (rows || []).reduce((s, r) => s + (Number(r.amount) || 0), 0);

// Nomor invoice asal baris ini (dari catatan), mis. "Approved by X (Invoice TEONE-601-003)".
function sourceInvoice(row) {
  return String(row?.notes || '').match(/\b((?:TEONE|KT)-[A-Za-z0-9]+-\d+)\b/)?.[1] || null;
}

// Baris yang jelas berasal dari uang LAIN, walau nominalnya sama.
function fromOtherSource(row, { invoiceNo, online }) {
  const src = sourceInvoice(row);
  if (src) return src !== invoiceNo;
  const notes = String(row?.notes || '');
  if (/^Dana pindahan/i.test(notes)) return true;
  // Uang online pasti transfer sendiri; hanya centang manual yang bisa berarti uang yang sama.
  return !!online && /^(DP approved by|online-inv:|(TE|KH)-[A-Z0-9]+)/i.test(notes);
}

// Payment ini sudah tercatat? -> { row } (row null = cocok dengan jumlah beberapa baris).
function findRecorded(rows, amount, src) {
  const own = src.invoiceNo ? rows.find((r) => sourceInvoice(r) === src.invoiceNo && sameAmount(r.amount, amount)) : null;
  if (own) return { row: own };
  if (rows.some((r) => fromOtherSource(r, src))) return null;
  if (rows.length === 1) return sameAmount(rows[0].amount, amount) ? { row: rows[0] } : null;
  return sameAmount(sum(rows), amount) ? { row: null } : null;
}

async function paxName(db, passengerId) {
  try {
    const { data } = await db.from('trip_passengers').select('customers(name)').eq('id', passengerId).maybeSingle();
    if (data?.customers?.name) return data.customers.name;
  } catch {}
  return `peserta #${passengerId}`;
}

/**
 * Rencana pencatatan 1 payment, dihitung SEBELUM ada yang ditulis.
 * targets: [{ passenger_id, type, amount }].
 * additional: pasti transfer lain -> selalu baris baru.
 * online: uang dari Midtrans, tidak ada orang yang bisa ditanya -> kalau ragu, baris baru.
 * onExisting: jawaban finance kalau milestone sudah terisi: 'add' (transfer tambahan) | 'same'.
 * Balikan { items } | { error } | { needs_choice, error } (belum jelas: tanya finance dulu).
 */
export async function planPayment(db, targets, { additional = false, online = false, onExisting = null, invoiceNo = null } = {}) {
  const items = [];
  const clashes = [];
  for (const t of targets || []) {
    if (!t?.passenger_id || !t.type || !(Number(t.amount) > 0)) continue;
    const add = { ...t, action: 'insert' };
    if (additional || onExisting === 'add') { items.push(add); continue; }

    const { data, error } = await db.from('participant_payments')
      .select('id, amount, paid_at, created_at, notes')
      .eq('passenger_id', t.passenger_id).eq('type', t.type);
    if (error) return { error: `Gagal cek payment ${t.type} yang sudah ada: ${error.message}` };
    const rows = data || [];
    // Dua payment untuk milestone yang sama di satu kali approve (mis. request DP dobel).
    const twin = items.find((x) => String(x.passenger_id) === String(t.passenger_id) && x.type === t.type);
    if (!rows.length && !twin) { items.push(add); continue; }

    const found = twin ? null : findRecorded(rows, t.amount, { invoiceNo, online });
    if (found) items.push({ ...t, action: 'keep', row: found.row, rows });
    else if (online) items.push(add);
    else if (onExisting === 'same') items.push({ ...t, action: 'keep', row: null, rows });
    else clashes.push({ ...t, rows: rows.length ? rows : [{ amount: twin.amount, paid_at: null }] });
  }
  if (!clashes.length) return { items };

  const lines = [];
  for (const c of clashes) lines.push(`${await describeRows(db, c)}. Payment yang masuk sekarang: ${fmtRp(c.amount)}.`);
  return { needs_choice: true, error: `${lines.join('\n')}\nIni transfer tambahan, atau payment yang sama?` };
}

async function describeRows(db, { passenger_id, type, rows }) {
  const name = await paxName(db, passenger_id);
  const list = rows.map((r) => `${fmtRp(r.amount)}${r.paid_at ? ` tanggal ${r.paid_at}` : ''}`).join(' + ');
  return `${type} ${name} sudah tercatat ${list}`;
}

/**
 * Tulis rencana. Semua baris baru masuk dalam satu insert di langkah TERAKHIR, jadi kalau ada
 * yang gagal belum ada uang yang tercatat dan aman diulang.
 * Payment yang sudah tercatat: tanggalnya disamakan hanya kalau belum direkap.
 * Balikan { ok, inserted, info } | { error }. info = pemberitahuan kalau ada yang tidak dicatat lagi.
 */
export async function applyPlan(db, plan, { paidDate, notes = null, label, created_by, retag = false } = {}) {
  const items = plan?.items || [];
  const fresh = items.filter((i) => i.action === 'insert').map((i) => ({
    passenger_id: i.passenger_id, type: i.type, amount: i.amount, paid_at: paidDate, notes,
    ...(label ? { label } : {}), ...(created_by ? { created_by } : {}),
  }));
  const already = [];
  for (const i of items) {
    if (i.action !== 'keep') continue;
    const row = i.row;
    if (row && !isRecapLocked(row)) {
      const patch = {};
      if (row.paid_at !== paidDate) patch.paid_at = paidDate;
      if (notes && (retag || !row.notes)) patch.notes = notes;
      if (label && retag) patch.label = label;
      if (Object.keys(patch).length) {
        const { error } = await db.from('participant_payments').update(patch).eq('id', row.id);
        if (error) return { error: 'Gagal menyamakan tanggal payment: ' + error.message };
        if (patch.paid_at) await syncLinkedEntryDate(db, row.id, paidDate);
      }
    } else if ((i.rows || []).some((r) => r.paid_at !== paidDate)) {
      already.push(await describeRows(db, i));
    }
  }
  let inserted = [];
  if (fresh.length) {
    const { data, error } = await db.from('participant_payments').insert(fresh).select('id, passenger_id, type, amount');
    if (error) return { error: 'Gagal mencatat payment: ' + error.message };
    inserted = data || [];
  }
  return {
    ok: true, inserted,
    info: already.length
      ? `${already.join('\n')}, jadi tidak dicatat dobel.\nKalau ini transfer tambahan, tambahkan lewat "+ transfer" di Payment Checklist.`
      : null,
  };
}

// Total yang sudah diterima untuk invoice ini. ('approved' = panel /invoices,
// 'verified' = /invoices/[id], Mark LUNAS & receipt.)
export async function acceptedTotal(db, invoiceId, exceptPaymentId = 0) {
  const { data, error } = await db.from('invoice_payments').select('amount')
    .eq('invoice_id', invoiceId).in('status', ['approved', 'verified']).neq('id', exceptPaymentId);
  if (error) return { error: 'Gagal cek pembayaran invoice: ' + error.message };
  return { total: sum(data) };
}

// Sisa invoice yang belum tercatat, per peserta. full = pembagian invoice penuh,
// max = nominal invoice dikurangi yang sudah diterima.
export async function remainingTargets(db, full, invoiceNo, max) {
  const out = [];
  let total = 0;
  for (const t of full) {
    const { data, error } = await db.from('participant_payments').select('amount, notes')
      .eq('passenger_id', t.passenger_id).eq('type', t.type);
    if (error) return { error: 'Gagal cek payment yang sudah ada: ' + error.message };
    const left = t.amount - sum((data || []).filter((r) => !fromOtherSource(r, { invoiceNo })));
    total += left;
    if (left > 0) out.push({ ...t, amount: left });
  }
  total = Math.min(total, max);
  // Toleransi pembulatan bagi rata keluarga.
  if (total <= full.length) return { targets: [], total: 0 };
  // Ada anggota yang tercatat lebih dari jatahnya -> kurangi anggota lain secara proporsional.
  const scale = total / sum(out);
  return { targets: scale < 1 ? out.map((t) => ({ ...t, amount: Math.round(t.amount * scale) })) : out, total };
}

// Ganti status hanya kalau statusnya masih seperti yang dibaca (klik dobel / 2 staf bersamaan
// tidak mencatat uang dua kali).
export async function claimStatus(db, table, row, patch) {
  let q = db.from(table).update(patch).eq('id', row.id);
  q = row.status == null ? q.is('status', null) : q.eq('status', row.status);
  const { data, error } = await q.select('id');
  if (error) return { error: error.message };
  return data?.length ? { ok: true } : { error: 'Sudah diproses, atau statusnya baru saja berubah. Refresh dulu.' };
}

// Cash in manual yang ter-link harus setanggal dengan payment-nya. Kalau beda, tab Accounting
// menampilkannya sebagai baris terpisah di hari lain (dobel).
export async function syncLinkedEntryDate(supabase, paymentId, date) {
  if (!paymentId || !date) return;
  try {
    await supabase.from('accounting_entries').update({ date }).eq('linked_payment_id', paymentId);
  } catch {}
}
