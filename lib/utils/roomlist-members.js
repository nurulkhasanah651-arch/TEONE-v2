// Siapa yang masuk ROOMLIST, dan kamar TL/driver. Modul polos: aman dipakai client & server.
//
// Peserta yang batal / pindah trip / visanya ditolak TIDAK tampil di roomlist (layar, PDF, Excel,
// CSV, Google Sheet). Datanya tidak dihapus: tetap ada di master trip, pembayaran, dan refund.
//
// Visa ditolak: waktu peserta dipindah trip, hasil visa lama IKUT TERSALIN ke baris barunya.
// Penolakan bawaan itu milik trip lama, jadi tidak boleh menyembunyikan peserta di trip baru.
// Penolakan BARU di trip tujuan ditandai server lewat `visa_rejected_here` (lihat roomlist-annotate.js).
// Tanpa tanda itu, peserta pindahan tetap ditampilkan (lebih aman daripada hilang dari hotel).
import { ROOM_CAPACITY } from '@/lib/utils/room-pricing';

export const CREW_ROOM_TYPE = 'TL & TIM'; // crew yang belum punya kamar sendiri

function isMovedIn(p) {
  return !!p?.transferred_from_passenger_id || p?.transfer_status === 'received';
}

// null = tampil di roomlist; selain itu = alasan tidak tampil.
export function roomlistOutReason(p) {
  if (!p) return 'tidak ada di trip ini';
  if (p.transfer_status === 'transferred') return 'pindah trip';
  if (p.status === 'cancelled') return 'batal';
  if (p.refund_status === 'refunded' || p.refund_status === 'partial_refund') return 'batal / refund';
  // Pengajuan refund peserta batal yang belum di-approve finance (ditandai roomlist-annotate.js).
  // Kalau pengajuannya ditolak, peserta otomatis tampil lagi.
  if (p.refund_pending) return 'batal, refund menunggu approval';
  if (p.visa_result === 'rejected' && (!isMovedIn(p) || p.visa_rejected_here === true)) return 'visa ditolak';
  return null;
}

export function isRoomlistPax(p) {
  return roomlistOutReason(p) === null;
}

// Catatan kecil untuk peserta yang tetap tampil tapi perlu dicek tim. null = tidak ada.
export function roomlistPaxFlag(p) {
  if (p && p.visa_result === 'rejected' && isRoomlistPax(p)) return 'visa ditolak di trip lama';
  return null;
}

// Orang tanpa passenger_id = TL / driver / tim (bukan peserta bayar).
export function isCrewMember(m) {
  return !!m && m.passenger_id == null;
}

// Kamar TL/driver: ditandai, atau isinya memang bukan peserta semua (data lama yang diketik manual).
export function isCrewRoom(r) {
  if (!r) return false;
  const members = r.members || [];
  if (members.some((m) => !isCrewMember(m))) return false;
  return !!r.is_crew || r.room_type === CREW_ROOM_TYPE || members.length > 0;
}

export function roomWarning(room) {
  const members = room.members || [];
  const cap = ROOM_CAPACITY[room.room_type] || members.length || 1;
  if (isCrewRoom(room)) {
    if (members.length > cap) return { level: 'error', text: `Kelebihan ${members.length - cap} orang dari kapasitas` };
    return null;
  }
  if (members.length === 0) return { level: 'info', text: 'Kamar kosong' };
  if (room.is_family) {
    if (members.length === 1 && cap > 1) return { level: 'warn', text: 'Sisa 1 anggota family — gabung kamar lain / upgrade' };
    return null;
  }
  const genders = new Set(members.map((m) => m.gender).filter((g) => g === 'M' || g === 'F'));
  if (genders.size > 1) return { level: 'error', text: 'CAMPUR GENDER — pisahkan atau jadikan family' };
  if (members.some((m) => !isCrewMember(m) && m.gender !== 'M' && m.gender !== 'F')) return { level: 'warn', text: 'Ada yang gender-nya belum diisi' };
  if (members.length < cap && cap > 1) return { level: 'warn', text: `Kurang ${cap - members.length} pax — NEED UPGRADE ROOM / cari roommate` };
  if (members.length > cap) return { level: 'error', text: `Kelebihan ${members.length - cap} pax dari kapasitas` };
  return null;
}

// Final Roomlist tersimpan -> versi terkini: peserta yang sudah tidak ikut dikeluarkan, kamar yang
// jadi kosong karenanya ikut hilang, dan catatan kamar sisanya dihitung ulang.
// Kamar yang memang disimpan kosong (extra room) dan orang tanpa passenger_id tetap ada.
export function resolveSavedRooms(savedRooms, passengers = []) {
  const byId = new Map((passengers || []).map((p) => [String(p.id), p]));
  const dropped = [];
  const rooms = [];
  (savedRooms || []).forEach((r, i) => {
    const before = r.members || [];
    const members = before.filter((m) => {
      if (isCrewMember(m)) return true;
      const reason = roomlistOutReason(byId.get(String(m.passenger_id)));
      if (!reason) return true;
      dropped.push({ passenger_id: m.passenger_id, name: m.name || `#${m.passenger_id}`, reason, room_no: r.room_no || i + 1 });
      return false;
    });
    if (before.length > 0 && members.length === 0) return;
    const room = { ...r, room_no: r.room_no || i + 1, members: members.map((m) => ({ ...m })) };
    room.is_crew = !!r.is_crew || r.room_type === CREW_ROOM_TYPE;
    room.note = roomWarning(room)?.text || '';
    rooms.push(room);
  });
  return { rooms, dropped };
}

// Kamar TL/driver dari Final Roomlist tersimpan, untuk ditempel ke roomlist yang disusun otomatis.
export function savedCrewRooms(trip, startNo = 0) {
  return (trip?.final_roomlist?.rooms || [])
    .filter(isCrewRoom)
    .map((r, i) => ({ ...r, is_crew: true, is_family: false, note: '', room_no: startNo + i + 1 }));
}
