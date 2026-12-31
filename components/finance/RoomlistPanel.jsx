'use client';

// R231: Roomlist Panel — EDITOR INTERAKTIF + FINAL ROOMLIST
// - Auto tersusun dari master trip (room type + gender + family)
// - Bisa: pindah/tukar peserta antar kamar, tambah orang manual (TL/driver),
//   tambah room extra, ganti label, hapus room kosong
// - Tombol "+ Kamar TL" / "+ Kamar Driver": kamar tanpa bayar, tidak dihitung sebagai peserta
// - Peserta batal / pindah trip / visa ditolak tidak tampil (aturan: lib/utils/roomlist-members.js)
// - Tombol "Simpan Final Roomlist" → tersimpan permanen, ikut ke Google Sheet
// Path: components/finance/RoomlistPanel.jsx

import { useState, useTransition, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { generateRoomlist, normalizeGender } from '@/lib/utils/roomlist';
import { saveFinalRoomlist, clearFinalRoomlist } from '@/lib/actions/roomlist';
import { getRoomlistRows } from '@/lib/actions/manifest';
import { buildRoomlistAOA } from '@/lib/utils/roomlist-export';
import { ROOM_TYPES, ROOM_CAPACITY } from '@/lib/utils/room-pricing';
import {
  CREW_ROOM_TYPE, isCrewMember, isCrewRoom, isRoomlistPax, resolveSavedRooms, roomWarning, roomlistOutReason, roomlistPaxFlag,
} from '@/lib/utils/roomlist-members';

function genderOf(p, custMap) {
  const c = custMap[p.customer_id] || {};
  return normalizeGender({ gender: p.gender || p.sex || c.gender || c.sex });
}

// Konversi hasil auto-generate → bentuk editable (generateRoomlist sudah membuang yang tidak berangkat)
function autoToEditable(passengers, customers, custMap) {
  const rooms = generateRoomlist(passengers, customers);
  return rooms.map((r, i) => ({
    key: `auto-${i}`,
    room_type: r.room_type === 'unassigned' ? 'double' : r.room_type,
    label: r.label,
    is_family: !!r.is_family,
    members: (r.pax || []).map((p) => ({
      passenger_id: p.id,
      name: custMap[p.customer_id]?.name || `#${p.id}`,
      gender: genderOf(p, custMap),
      noBed: p.age_type === 'child_no_bed' || p.age_type === 'infant',
      ageType: p.age_type || null,
    })),
  }));
}

// Merge: roomlist FINAL tersimpan + peserta yang BELUM ada di roomlist (peserta baru).
// Yang batal / pindah trip / visa ditolak setelah roomlist disimpan otomatis dikeluarkan (dropped).
function mergeSavedWithNew(saved, passengers, custMap) {
  const { rooms, dropped } = resolveSavedRooms(saved?.rooms, passengers);
  const base = rooms.map((r, i) => ({
    key: `saved-${i}`,
    room_type: r.room_type || 'double',
    label: r.label || (r.is_crew ? 'TL & Tim' : `Room ${i + 1}`),
    is_family: !!r.is_family,
    is_crew: r.is_crew,
    members: r.members,
  }));
  const inList = new Set();
  for (const r of base) for (const m of r.members) if (!isCrewMember(m)) inList.add(String(m.passenger_id));
  const missing = passengers.filter((p) => isRoomlistPax(p) && !inList.has(String(p.id)));
  if (missing.length > 0) {
    base.push({
      key: `new-pax-${Date.now()}`,
      room_type: 'double',
      label: '⚠ Peserta Baru (belum di-roomlist)',
      is_family: false,
      members: missing.map((p) => ({
        passenger_id: p.id,
        name: custMap[p.customer_id]?.name || `#${p.id}`,
        gender: genderOf(p, custMap),
      })),
    });
  }
  return { rooms: base, dropped, hasMissing: missing.length > 0 };
}

export default function RoomlistPanel({ trip, passengers = [], customers = [], crew = [], assignedTl = null }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState(null);

  const custMap = useMemo(
    () => Object.fromEntries((customers || []).map((c) => [c.id, c])),
    [customers]
  );

  const paxById = useMemo(() => new Map((passengers || []).map((p) => [String(p.id), p])), [passengers]);

  // Peserta trip ini yang sengaja tidak tampil, beserta alasannya.
  const hidden = useMemo(() => (passengers || [])
    .map((p) => ({ id: p.id, name: custMap[p.customer_id]?.name || `#${p.id}`, reason: roomlistOutReason(p) }))
    .filter((h) => h.reason), [passengers, custMap]);

  const hasSaved = !!trip?.final_roomlist?.rooms;
  const initial = useMemo(
    () => {
      const base = hasSaved
        ? mergeSavedWithNew(trip.final_roomlist, passengers || [], custMap)
        : { rooms: autoToEditable(passengers, customers, custMap), dropped: [], hasMissing: false };
      // Suntik TL/Tim (crew) yg BELUM ada di kamar mana pun -> section "TL & Tim" yg bisa dipindah.
      const present = new Set();
      for (const r of base.rooms) for (const m of (r.members || [])) present.add(String(m.name || '').toLowerCase());
      const freshCrew = (crew || []).filter((c) => c.name && !present.has(String(c.name).toLowerCase()));
      if (freshCrew.length) {
        base.rooms = [...base.rooms, {
          key: 'crew-tl-tim', room_type: CREW_ROOM_TYPE, label: 'TL & Tim', is_family: false, is_crew: true,
          members: freshCrew.map((c) => ({
            passenger_id: null, name: c.name, gender: normalizeGender({ gender: c.gender }),
            manual: true, is_crew: true, role: c.role || 'Tour Leader',
          })),
        }];
      }
      return base;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const [rooms, setRooms] = useState(initial.rooms);
  // Peserta yang otomatis dikeluarkan dari roomlist tersimpan — ditampilkan sampai disimpan ulang.
  const [dropped, setDropped] = useState(initial.dropped);
  // kalau ada peserta baru yg belum masuk / ada yg dikeluarkan, tandai BUKAN final lagi (perlu re-save)
  const [isFinal, setIsFinal] = useState(hasSaved && !initial.hasMissing && initial.dropped.length === 0);
  const [savedAt, setSavedAt] = useState(trip?.final_roomlist?.saved_at || null);
  const [newNames, setNewNames] = useState({});

  function showMsg(text, type = 'success') {
    setMsg({ text, type });
    setTimeout(() => setMsg(null), 4000);
  }

  function update(fn) { setRooms((prev) => fn(structuredClone(prev))); setIsFinal(false); }

  function moveMember(fromIdx, memberIdx, toIdx) {
    update((rs) => {
      const [m] = rs[fromIdx].members.splice(memberIdx, 1);
      if (toIdx === -1) {
        const from = rs[fromIdx].room_type;
        const crewOnly = isCrewMember(m) && !!m.is_crew;
        rs.push({
          key: `new-${Date.now()}`, room_type: from === CREW_ROOM_TYPE ? 'single' : from,
          label: crewOnly ? (m.role || 'TL / Driver') : 'Room baru', is_family: false, is_crew: crewOnly, members: [m],
        });
      } else {
        rs[toIdx].members.push(m);
      }
      return rs;
    });
  }

  function swapWith(fromIdx, memberIdx, toIdx, toMemberIdx) {
    update((rs) => {
      const a = rs[fromIdx].members[memberIdx];
      const b = rs[toIdx].members[toMemberIdx];
      rs[fromIdx].members[memberIdx] = b;
      rs[toIdx].members[toMemberIdx] = a;
      return rs;
    });
  }

  function addManual(roomIdx) {
    const name = (newNames[roomIdx] || '').trim();
    if (!name) return;
    update((rs) => {
      const r = rs[roomIdx];
      r.members.push({
        passenger_id: null, name, gender: '?', manual: true,
        ...(r.is_crew ? { is_crew: true, role: r.members[0]?.role || r.label || 'TL / Driver' } : {}),
      });
      return rs;
    });
    setNewNames((n) => ({ ...n, [roomIdx]: '' }));
  }

  function removeMember(roomIdx, memberIdx) {
    update((rs) => { rs[roomIdx].members.splice(memberIdx, 1); return rs; });
  }

  function addRoom(type = 'double') {
    update((rs) => {
      rs.push({ key: `new-${Date.now()}`, room_type: type, label: `Extra Room`, is_family: false, members: [] });
      return rs;
    });
  }

  // Kamar TL / driver (tanpa bayar). Kalau orangnya sudah ada di section "TL & Tim", dia yang dipindah
  // ke kamar baru; kalau belum: TL = nama TL yang di-assign ke trip, driver = "Driver" (bisa diganti).
  function addCrewRoom(kind) {
    const isDriver = kind === 'driver';
    const role = isDriver ? 'Driver' : 'Tour Leader';
    update((rs) => {
      const sameRole = (m) => (isDriver ? /driver|supir|sopir/i : /tour leader|\btl\b|muthaw/i).test(m.role || '');
      const present = new Set(rs.flatMap((r) => r.members.map((m) => String(m.name || '').trim().toLowerCase())));
      let member = null;
      const si = rs.findIndex((r) => r.room_type === CREW_ROOM_TYPE && r.members.some((m) => isCrewMember(m) && sameRole(m)));
      if (si >= 0) {
        const mi = rs[si].members.findIndex((m) => isCrewMember(m) && sameRole(m));
        [member] = rs[si].members.splice(mi, 1);
        if (rs[si].members.length === 0) rs.splice(si, 1);
      }
      if (!member) {
        const tl = !isDriver && assignedTl?.name && !present.has(assignedTl.name.trim().toLowerCase()) ? assignedTl : null;
        let name = tl?.name || role;
        for (let n = 2; !tl && present.has(name.toLowerCase()); n++) name = `${role} ${n}`;
        member = { passenger_id: null, name, gender: normalizeGender({ gender: tl?.gender }), manual: true, is_crew: true, role };
      }
      rs.push({
        key: `crew-${Date.now()}`, room_type: 'single', label: isDriver ? 'Driver' : 'TL',
        is_family: false, is_crew: true, members: [member],
      });
      return rs;
    });
    showMsg(`Kamar ${isDriver ? 'driver' : 'TL'} ditambahkan di paling bawah. Cek nama & tipe kamarnya, lalu klik Simpan Final Roomlist.`);
  }

  function setMemberName(roomIdx, memberIdx, name) {
    update((rs) => { rs[roomIdx].members[memberIdx].name = name; return rs; });
  }

  function removeRoom(roomIdx) {
    update((rs) => { rs.splice(roomIdx, 1); return rs; });
  }

  function setRoomField(roomIdx, field, value) {
    update((rs) => { rs[roomIdx][field] = value; return rs; });
  }

  function regenerate() {
    // Kamar TL/driver dipertahankan; TL/driver yang tadinya sekamar dgn peserta masuk section "TL & Tim".
    setRooms((prev) => {
      const crewRooms = prev.filter(isCrewRoom);
      const strays = prev.filter((r) => !isCrewRoom(r)).flatMap((r) => r.members.filter(isCrewMember));
      return [
        ...autoToEditable(passengers, customers, custMap),
        ...crewRooms,
        ...(strays.length ? [{ key: `crew-${Date.now()}`, room_type: CREW_ROOM_TYPE, label: 'TL & Tim', is_family: false, is_crew: true, members: strays }] : []),
      ];
    });
    setIsFinal(false);
    showMsg('Disusun ulang otomatis dari master trip. Kamar TL/driver tetap ada.');
  }

  function handleSaveFinal() {
    if (rooms.some((r) => r.members.some((m) => !String(m.name || '').trim()))) { showMsg('Ada nama TL/driver yang masih kosong', 'error'); return; }
    startTransition(async () => {
      const payload = rooms.map((r, i) => ({
        room_no: i + 1,
        room_type: r.room_type,
        capacity: ROOM_CAPACITY[r.room_type] || r.members.length,
        label: r.label,
        is_family: r.is_family,
        is_crew: r.is_crew || false,
        gender: r.is_family ? 'family' : (r.members[0]?.gender || '?'),
        members: r.members,
        note: roomWarning(r)?.text || '',
      }));
      const res = await saveFinalRoomlist(trip.id, payload);
      if (res.error) { showMsg(res.error, 'error'); return; }
      setIsFinal(true);
      setSavedAt(res.saved_at);
      setDropped([]);
      showMsg('✅ Final Roomlist tersimpan!');
      router.refresh();
    });
  }

  function handleUnlock() {
    startTransition(async () => {
      const res = await clearFinalRoomlist(trip.id);
      if (res.error) { showMsg(res.error, 'error'); return; }
      setIsFinal(false);
      setSavedAt(null);
      showMsg('Final roomlist dibuka lagi. Selesai edit, klik Simpan Final lagi supaya susunannya tidak hilang.');
    });
  }

  // Excel roomlist = FORMAT SAMA dengan PDF (kolom paspor/tempat-tgl lahir/umur, Room Type
  // di-merge per kamar, ringkasan jumlah kamar). Ambil data dari sumber yang sama dgn PDF
  // (getRoomlistRows: pakai Final Roomlist tersimpan, kalau belum ada auto-generate) supaya
  // Excel & PDF identik. Tips: klik "Simpan Final Roomlist" dulu agar susunan terbaru ikut.
  async function downloadRoomlistExcel() {
    try {
      const res = await getRoomlistRows(trip.id);
      if (res?.error) { showMsg('Gagal: ' + res.error, 'error'); return; }
      const XLSX = await import('xlsx');
      const { aoa, merges, cols, sheetName, fileName } = buildRoomlistAOA({ trip: res.trip || trip, rooms: res.rooms || [] });
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      if (Array.isArray(merges)) ws['!merges'] = merges;
      if (Array.isArray(cols)) ws['!cols'] = cols;
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, sheetName || 'Roomlist');
      XLSX.writeFile(wb, fileName || `Roomlist - ${trip?.kode_trip || trip?.name || 'trip'}.xlsx`);
    } catch (e) {
      showMsg('Gagal download: ' + e.message, 'error');
    }
  }

  const allMembers = rooms.flatMap((r) => r.members);
  const totalCrew = allMembers.filter(isCrewMember).length;
  const totalPax = allMembers.length - totalCrew;
  const crewRoomCount = rooms.filter(isCrewRoom).length;
  const problemRooms = rooms.map((r) => roomWarning(r)).filter((w) => w && w.level !== 'info').length;

  return (
    <div className="bg-white rounded-xl shadow-card border border-indigo-200 overflow-hidden">
      {/* HEADER */}
      <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between flex-wrap gap-2">
        <div>
          <p className="font-bold text-slate-800">🛏 Roomlist {isFinal && <span className="ml-1 text-[10px] px-2 py-0.5 bg-green-100 text-green-700 rounded-full font-bold">✓ FINAL</span>}</p>
          <p className="text-[11px] text-slate-500">
            {isFinal
              ? `Final tersimpan ${savedAt ? new Date(savedAt).toLocaleString('id-ID') : ''} — ikut ke Google Sheet saat Sync`
              : 'Auto dari master trip — bisa tukar kamar, tambah TL/driver, tambah room, lalu Simpan Final'}
          </p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <button onClick={regenerate} disabled={pending} className="text-[11px] font-semibold px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded">
            🔄 Susun Ulang Otomatis
          </button>
          <button onClick={downloadRoomlistExcel} className="text-[11px] font-semibold px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded">
            📥 Download Excel
          </button>
          <button onClick={() => addCrewRoom('tl')} disabled={pending} className="text-[11px] font-semibold px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded">
            + Kamar TL
          </button>
          <button onClick={() => addCrewRoom('driver')} disabled={pending} className="text-[11px] font-semibold px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded">
            + Kamar Driver
          </button>
          {isFinal ? (
            <button onClick={handleUnlock} disabled={pending} className="text-[11px] font-semibold px-3 py-1.5 bg-amber-500 hover:bg-amber-600 text-white rounded">
              ✏️ Edit Lagi
            </button>
          ) : (
            <button onClick={handleSaveFinal} disabled={pending} className="text-[11px] font-bold px-3 py-1.5 bg-green-600 hover:bg-green-700 text-white rounded">
              {pending ? 'Menyimpan…' : '💾 Simpan Final Roomlist'}
            </button>
          )}
        </div>
      </div>

      {msg && (
        <div className={`px-5 py-2 text-xs font-semibold ${msg.type === 'error' ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'}`}>
          {msg.text}
        </div>
      )}

      {dropped.length > 0 && (
        <div className="px-5 py-3 bg-amber-50 border-b border-amber-200 text-xs text-amber-900">
          <p className="font-bold">{dropped.length} peserta otomatis dikeluarkan dari roomlist:</p>
          <ul className="mt-1 space-y-0.5">
            {dropped.map((d) => <li key={d.passenger_id}>• {d.name} ({d.reason}), tadinya Room {d.room_no}</li>)}
          </ul>
          <p className="mt-1">Data pesertanya tetap ada di master trip. Cek teman sekamarnya, lalu klik Simpan Final Roomlist.</p>
        </div>
      )}

      {/* SUMMARY */}
      <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap gap-2 text-[11px] font-semibold">
        <span className="px-2 py-1 bg-white border border-slate-200 rounded">Kamar peserta: {rooms.length - crewRoomCount}</span>
        <span className="px-2 py-1 bg-white border border-slate-200 rounded">Peserta: {totalPax}</span>
        {(crewRoomCount > 0 || totalCrew > 0) && (
          <span className="px-2 py-1 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded">Kamar TL/driver: {crewRoomCount} ({totalCrew} orang, tidak dihitung peserta)</span>
        )}
        <span className="px-2 py-1 bg-white border border-slate-200 rounded">Total kamar: {rooms.length}</span>
        {problemRooms > 0 && (
          <span className="px-2 py-1 bg-red-100 text-red-700 border border-red-200 rounded">🔔 {problemRooms} kamar perlu perhatian</span>
        )}
      </div>

      {hidden.length > 0 && (
        <details className="px-5 py-2 border-b border-slate-200 text-[11px] text-slate-600">
          <summary className="cursor-pointer font-semibold">{hidden.length} peserta tidak ditampilkan (batal, pindah trip, visa ditolak)</summary>
          <ul className="mt-1 space-y-0.5">
            {hidden.map((h) => <li key={h.id}>• {h.name}: {h.reason}</li>)}
          </ul>
        </details>
      )}

      {/* ROOM CARDS */}
      <div className="p-5">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {rooms.map((r, roomIdx) => {
            const warn = roomWarning(r);
            const cap = ROOM_CAPACITY[r.room_type] || 0;
            const crewRoom = !!r.is_crew && isCrewRoom(r); // peserta yang dipindah ke sini = jadi kamar biasa
            return (
              <div key={r.key} className={`border rounded-lg p-3 ${
                warn?.level === 'error' ? 'border-red-400 bg-red-50' :
                warn?.level === 'warn' ? 'border-amber-300 bg-amber-50/50' :
                crewRoom ? 'border-indigo-200 bg-indigo-50/40' :
                r.is_family ? 'border-pink-200 bg-pink-50/40' : 'border-slate-200 bg-slate-50/50'
              }`}>
                <div className="flex items-center justify-between gap-1 mb-2">
                  <span className="text-[11px] font-bold text-slate-600 shrink-0">{crewRoom ? `🧑‍✈️ Room ${roomIdx + 1}` : `Room ${roomIdx + 1}`}</span>
                  <select
                    value={r.room_type}
                    disabled={isFinal}
                    onChange={(e) => setRoomField(roomIdx, 'room_type', e.target.value)}
                    className="text-[10px] border border-slate-300 rounded px-1 py-0.5"
                  >
                    {(crewRoom || r.room_type === CREW_ROOM_TYPE) && <option value={CREW_ROOM_TYPE}>Belum pilih tipe</option>}
                    {ROOM_TYPES.map((rt) => <option key={rt.key} value={rt.key}>{rt.label} ({rt.capacity})</option>)}
                  </select>
                  {crewRoom ? (
                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 shrink-0">tanpa bayar</span>
                  ) : (
                    <label className="flex items-center gap-1 text-[9px] font-bold text-pink-600 cursor-pointer shrink-0">
                      <input autoComplete="off" type="checkbox" checked={r.is_family} disabled={isFinal}
                        onChange={(e) => setRoomField(roomIdx, 'is_family', e.target.checked)} />
                      FAM
                    </label>
                  )}
                  {(r.members.length === 0 || crewRoom) && !isFinal && (
                    <button onClick={() => removeRoom(roomIdx)} className="text-red-500 text-xs font-bold" title={crewRoom ? 'Hapus kamar TL/driver' : 'Hapus room kosong'}>✕</button>
                  )}
                </div>
                <input autoComplete="off"
                  value={r.label}
                  disabled={isFinal}
                  onChange={(e) => setRoomField(roomIdx, 'label', e.target.value)}
                  className="w-full mb-2 text-[11px] font-semibold border border-slate-200 rounded px-2 py-1 bg-white"
                  placeholder="Label kamar (mis. Family RIFAI / TL / Driver)"
                />
                <ul className="space-y-1">
                  {r.members.map((m, mi) => (
                    <li key={mi} className="flex items-center gap-1 bg-white border border-slate-200 rounded px-2 py-1">
                      <span className="text-[11px] text-slate-800 truncate flex-1">
                        {m.is_crew && isCrewMember(m) && !isFinal ? (
                          <input autoComplete="off" value={m.name} onChange={(e) => setMemberName(roomIdx, mi, e.target.value)}
                            aria-label="Nama TL/driver" className="w-24 border-b border-dashed border-slate-300 bg-transparent focus:outline-none" />
                        ) : m.name}
                        {m.gender && m.gender !== '?' && <span className="ml-1 text-[9px] text-slate-400">({m.gender === 'M' ? 'L' : 'P'})</span>}
                        {m.is_crew && <span className="ml-1 text-[8px] px-1 bg-indigo-100 text-indigo-700 rounded font-bold">{(m.role || 'TL').toUpperCase()}</span>}
                        {m.manual && !m.is_crew && <span className="ml-1 text-[8px] px-1 bg-indigo-100 text-indigo-600 rounded font-bold">MANUAL</span>}
                        {m.noBed && <span className="ml-1 text-[8px] px-1 bg-amber-100 text-amber-700 rounded font-bold">{m.ageType === 'infant' ? 'INFANT' : 'NO BED'}</span>}
                        {!isCrewMember(m) && roomlistPaxFlag(paxById.get(String(m.passenger_id))) && (
                          <span className="ml-1 text-[8px] px-1 bg-red-100 text-red-700 rounded font-bold">{roomlistPaxFlag(paxById.get(String(m.passenger_id)))}</span>
                        )}
                      </span>
                      {!isFinal && (
                        <>
                          <select
                            value=""
                            onChange={(e) => {
                              const v = e.target.value;
                              if (v === '') return;
                              if (v === 'new') moveMember(roomIdx, mi, -1);
                              else moveMember(roomIdx, mi, Number(v));
                            }}
                            className="text-[9px] border border-slate-300 rounded px-1 py-0.5 w-16 shrink-0"
                            title="Pindah ke kamar lain"
                          >
                            <option value="">↔ Pindah</option>
                            {rooms.map((rr, ri) => ri !== roomIdx && (
                              <option key={ri} value={ri}>→ Room {ri + 1}</option>
                            ))}
                            <option value="new">+ Room baru</option>
                          </select>
                          <button onClick={() => removeMember(roomIdx, mi)} className="text-red-400 text-[10px] font-bold shrink-0" title="Keluarkan dari roomlist">✕</button>
                        </>
                      )}
                    </li>
                  ))}
                  {cap > 0 && r.members.length < cap && (
                    <li className="text-[10px] text-slate-400 italic px-2 py-0.5">+ {cap - r.members.length} slot kosong</li>
                  )}
                </ul>
                {!isFinal && (
                  <div className="mt-2 flex gap-1">
                    <input autoComplete="off"
                      value={newNames[roomIdx] || ''}
                      onChange={(e) => setNewNames((n) => ({ ...n, [roomIdx]: e.target.value }))}
                      onKeyDown={(e) => e.key === 'Enter' && addManual(roomIdx)}
                      placeholder={crewRoom ? '+ Tambah nama TL/driver' : '+ Tambah orang (TL/driver…)'}
                      className="flex-1 text-[10px] border border-dashed border-slate-300 rounded px-2 py-1"
                    />
                    <button onClick={() => addManual(roomIdx)} className="text-[10px] px-2 bg-slate-200 hover:bg-slate-300 rounded font-bold">+</button>
                  </div>
                )}
                {warn && warn.level !== 'info' && (
                  <p className={`mt-2 text-[10px] font-semibold ${warn.level === 'error' ? 'text-red-700' : 'text-amber-700'}`}>
                    🔔 {warn.text}
                  </p>
                )}
              </div>
            );
          })}

          {!isFinal && (
            <button
              onClick={() => addRoom('double')}
              className="border-2 border-dashed border-slate-300 rounded-lg p-6 text-slate-400 hover:text-slate-600 hover:border-slate-400 text-sm font-semibold"
            >
              + Tambah Room (extra)
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
