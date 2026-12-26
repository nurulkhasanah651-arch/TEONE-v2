// PDF penawaran Umroh Private untuk dikirim ke peserta (khusus Khasanah).
// Gaya mengikuti PDF penawaran Traveling Eropa, dengan kop surat dan warna Khasanah.
// Sengaja hanya menerima harga jual: HPP, kurs, dan margin tidak pernah masuk ke sini.
import { fmtTanggal, hotelText, paxTotal, rentangTanggal, roomCount, rupiah, todayJakarta, tripNights } from './options.js';

const ORANGE = [196, 76, 0], DARK = [94, 36, 0], PEACH = [252, 233, 219], TEXT = [51, 51, 51], GRAY = [119, 119, 119], LINE = [230, 211, 198];
// Font PDF hanya memuat huruf Latin; emoji dan huruf lain dibuang supaya tidak jadi kotak kosong.
const clean = (t) => String(t ?? '').replace(/[^\n\x20-\x7e\xa0-\u017f\u2013\u2014\u2018\u2019\u201c\u201d\u2022]/g, '').replace(/ {2,}/g, ' ').trim();
const points = (t) => clean(t).split('\n').map((x) => x.replace(/^[-\u2022\s]+/, '').trim()).filter(Boolean);
export const offerFileName = (name, id) => `Penawaran Umroh Private ${clean(name).replace(/[/\\]/g, '-').replace(/[^\w .-]/g, '').trim() || 'Peserta'} ${id}.pdf`;

export async function buildOfferPdf({ id, name, choices: c, offer, phone, date = todayJakarta() }) {
  const [{ jsPDF }, assets] = await Promise.all([import('jspdf'), import('./pdf-assets.js')]);
  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  pdf.addFileToVFS('DV.ttf', assets.FONT); pdf.addFont('DV.ttf', 'DV', 'normal');
  pdf.addFileToVFS('DVB.ttf', assets.FONT_BOLD); pdf.addFont('DVB.ttf', 'DV', 'bold');
  pdf.setProperties({ title: 'Penawaran Umroh Private', author: 'Khasanah Travel' });
  const L = 56.5, R = 538.5, W = R - L, TOP = 104, BOTTOM = 795;
  const font = (bold, size, color = TEXT) => { pdf.setFont('DV', bold ? 'bold' : 'normal'); pdf.setFontSize(size); pdf.setTextColor(...color); };
  const split = (t, w) => pdf.splitTextToSize(clean(t), w);

  function letterhead() {
    pdf.setTextColor(0);
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(15); pdf.text('PT. KHASANAH GLOBAL TRAVELINDO', L, 35);
    pdf.setFont('times', 'normal'); pdf.setFontSize(9.8);
    ['Jalan Bantul Nomor 456 Dongkelan, Desa/Kelurahan Panggungharjo,', 'Kec. Sewon, Kab. Bantul, Provinsi Daerah Istimewa Yogyakarta,', 'Kode Pos 55188'].forEach((t, i) => pdf.text(t, L, 52 + i * 13));
    pdf.addImage(assets.LOGO, 'PNG', 404, 4, 137, 63);
    pdf.setFont('times', 'bold'); pdf.setFontSize(9); pdf.text('SKPPIU : 91200072814610002', R, 81.5, { align: 'right' });
    pdf.setDrawColor(165); pdf.setLineWidth(0.6); pdf.line(L, 90, R, 90);
  }
  let y = TOP;
  const newPage = () => { pdf.addPage(); letterhead(); y = TOP + 8; };
  const need = (h) => { if (y + h > BOTTOM) newPage(); };
  const heading = (t, keep = 40) => { need(28 + keep); y += 14; font(true, 12, ORANGE); pdf.text(t, L, y + 10); y += 22; };
  const bullets = (list) => list.forEach((t) => {
    font(false, 9);
    split(t, W - 14).forEach((l, i) => { need(13.2); font(false, 9); if (!i) pdf.text('\u2022', L + 2, y + 9); pdf.text(l, L + 12, y + 9); y += 13.2; });
  });

  letterhead();

  // Judul
  font(false, 10); const whoLine = split(`Untuk ${name}`, W - 32)[0];
  pdf.setFillColor(...ORANGE); pdf.rect(L, y, W, 86, 'F');
  pdf.setFillColor(...DARK); pdf.rect(L, y + 86, W, 2.5, 'F');
  font(true, 17, [255, 255, 255]); pdf.text('Penawaran Umroh Private', L + 16, y + 29);
  font(false, 10, [255, 255, 255]); pdf.text(whoLine, L + 16, y + 50);
  font(true, 10, [255, 255, 255]); pdf.text(`${rentangTanggal(c.start, c.end)} | ${tripNights(c) + 1} hari`, L + 16, y + 70);
  y += 98;

  font(false, 8, GRAY); pdf.text(`Nomor ${id} | ${fmtTanggal(date)}`, R, y + 9, { align: 'right' });
  font(true, 9); pdf.text('Rute:', L, y + 9); const rw = pdf.getTextWidth('Rute: ');
  const asal = offer.fromCity ? clean(c.city).slice(0, 24) : 'Jakarta';
  font(false, 9); pdf.text(`${asal} - Madinah - Makkah - Jeddah - ${asal}`, L + rw, y + 9); y += 14;
  const jamaah = [`${c.adults} dewasa`, c.children && `${c.children} anak`, c.infants && `${c.infants} infant`].filter(Boolean).join(', ');
  bullets([hotelText(c, 'madinah'), hotelText(c, 'makkah'), `${jamaah}, ${roomCount(c)} kamar isi ${c.roomSize}`]);

  // Harga
  const rows = [[`Dewasa, kamar isi ${c.roomSize}`, offer.adult], c.children && ['Anak 2 sampai 11 tahun', offer.child], c.infants && ['Infant di bawah 2 tahun', offer.infant]].filter(Boolean);
  heading('Harga per orang', 24 + (rows.length + 1) * 24);
  const row = (a, b, { fill, bold, color = TEXT, h = 24 } = {}) => {
    if (fill) { pdf.setFillColor(...fill); pdf.rect(L, y, W, h, 'F'); }
    font(bold, 9, color); pdf.text(a, L + 10, y + h / 2 + 3); pdf.text(b, R - 10, y + h / 2 + 3, { align: 'right' });
    y += h; if (fill !== ORANGE) { pdf.setDrawColor(...LINE); pdf.setLineWidth(0.6); pdf.line(L, y, R, y); }
  };
  row('Tipe', 'Harga', { fill: ORANGE, bold: true, color: [255, 255, 255], h: 22 });
  rows.forEach(([a, b], i) => row(a, rupiah(b), i ? {} : { fill: PEACH, bold: true }));
  row(`Total ${paxTotal(c)} orang`, rupiah(offer.total), { bold: true });

  const inc = points(offer.included), exc = points(offer.excluded);
  if (inc.length) { heading('Sudah termasuk'); bullets(inc); }
  if (exc.length) { heading('Belum termasuk'); bullets(exc); }
  if (clean(offer.note)) {
    y += 12;
    font(false, 8, GRAY);
    clean(offer.note).split('\n').flatMap((l) => split(l, W)).forEach((l) => { need(11.5); font(false, 8, GRAY); pdf.text(l, L, y + 8); y += 11.5; });
  }

  const pages = pdf.getNumberOfPages();
  for (let i = 1; i <= pages; i += 1) {
    pdf.setPage(i); font(false, 7.5, GRAY);
    pdf.text(`Khasanah Travel | PT Khasanah Global Travelindo${phone ? ` | WhatsApp ${phone}` : ''}`, L, 815);
    pdf.text(`Halaman ${i}`, R, 815, { align: 'right' });
  }
  return pdf;
}
