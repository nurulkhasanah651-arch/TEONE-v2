// PDF penawaran Umroh Private untuk dikirim ke peserta (khusus Khasanah).
// Sengaja hanya menerima harga jual: HPP, kurs, dan margin tidak pernah masuk ke sini.
import { fmtTanggal, rupiah, summaryRows, todayJakarta } from './options.js';

// Font bawaan PDF hanya mengenal huruf Latin; emoji dan huruf lain dibuang supaya tidak jadi karakter aneh.
const clean = (t) => String(t ?? '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/[^\n\x20-\x7e\xa0-\xff]/g, '').trim();
export const offerFileName = (name, id) => `Penawaran Umroh Private ${clean(name).replace(/[/\\]/g, '-').replace(/[^\w .-]/g, '').trim() || 'Peserta'} ${id}.pdf`;

export async function buildOfferPdf({ id, name, choices: c, offer, phone, date = todayJakarta() }) {
  const { jsPDF } = await import('jspdf');
  const at = await import('jspdf-autotable');
  const autoTable = at.default?.default || at.default;
  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight(), M = 48;
  const bold = (on, size) => { pdf.setFont('helvetica', on ? 'bold' : 'normal'); pdf.setFontSize(size); };

  bold(true, 16); pdf.text('Khasanah Travel', M, 56);
  bold(false, 9); pdf.setTextColor(90); pdf.text('PT Khasanah Global Travelindo', M, 71);
  if (phone) pdf.text(`WhatsApp ${phone}`, M, 84);
  pdf.setDrawColor(190); pdf.line(M, 96, W - M, 96); pdf.setTextColor(20);
  bold(true, 14); pdf.text('Penawaran Umroh Private', M, 122);
  bold(false, 10);
  pdf.text(pdf.splitTextToSize(`Untuk: ${clean(name)}`, W - M * 2 - 170)[0], M, 140);
  pdf.text(`Nomor: ${id}`, W - M, 122, { align: 'right' }); pdf.text(`Tanggal: ${fmtTanggal(date)}`, W - M, 140, { align: 'right' });

  const table = (startY, head, body, foot) => {
    autoTable(pdf, {
      startY, margin: { left: M, right: M, bottom: 48 }, theme: 'grid', head: [head], body, foot: foot ? [foot] : undefined, showFoot: 'lastPage',
      styles: { font: 'helvetica', fontSize: 10, cellPadding: 6, textColor: 20, lineColor: 210, lineWidth: 0.5 },
      headStyles: { fillColor: [240, 240, 240], textColor: 20, fontStyle: 'bold' }, footStyles: { fillColor: [240, 240, 240], textColor: 20, fontStyle: 'bold' },
      columnStyles: head.length === 2 ? { 0: { cellWidth: 120 } } : { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
      didParseCell: (d) => { if (head.length > 2 && d.column.index > 0) d.cell.styles.halign = 'right'; },
    });
    return pdf.lastAutoTable.finalY;
  };
  let y = table(156, ['Rincian', ''], summaryRows(c).filter(([k]) => k !== 'Pengalaman').map((r) => r.map(clean)));
  const people = [['Dewasa', c.adults, offer.adult], ['Anak', c.children, offer.child], ['Infant', c.infants, offer.infant]].filter((r) => r[1] > 0);
  y = table(y + 18, ['Harga', 'Jumlah', 'Per orang', 'Subtotal'], people.map(([l, n, h]) => [l, `${n} orang`, rupiah(h), rupiah(h * n)]), ['Total', '', '', rupiah(offer.total)]);

  const note = clean(offer.note);
  if (note) {
    bold(false, 10);
    const lines = pdf.splitTextToSize(note, W - M * 2);
    y += 26;
    if (y > H - 80) { pdf.addPage(); y = 60; }
    bold(true, 10); pdf.text('Catatan', M, y); bold(false, 10); y += 16;
    for (const l of lines) { if (y > H - 48) { pdf.addPage(); y = 60; } pdf.text(l, M, y); y += 14; }
  }
  return pdf;
}
