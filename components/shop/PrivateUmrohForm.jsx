'use client';

// Form estimasi Umroh Private — KHUSUS Khasanah (TEOne tetap pakai PrivateTripRequestForm).
// Semua hitungan harga terjadi di server; browser hanya menerima harga jadinya.
import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { estimatePrivateUmroh, submitPrivateUmroh } from '@/lib/actions/private-umroh';
import {
  ADDONS, addDays, carCount, carFor, CARS, DEFAULT_CHOICES, EXPERIENCES, FLIGHTS, HOTELS_MADINAH, HOTELS_MAKKAH,
  fmtJam, INTERCITY, LIMITS, manualText, MUTHOWIF, originLabel, paxTotal, ROOM_SIZES, rupiah, seatsNeeded, stepError,
  summaryRows, ticketFromCity, todayJakarta, tourLabel, tripNights, waMessage,
} from '@/lib/private-umroh/options';

const TITLES = ['Mulai dari sini', 'Mau hotel bintang berapa?', 'City tour dan mobil', 'Mau ditemani siapa?', 'Mau tambah apa?', 'Cek pilihan dan isi data kamu'];
const REVIEW = 5;
const inputCls = 'w-full px-3 py-2.5 border-2 border-slate-200 rounded-lg text-base sm:text-sm focus:border-orange-500 focus:ring-2 focus:ring-orange-100 outline-none bg-white transition';

function Label({ children, htmlFor, first }) {
  const cls = `block text-sm font-semibold text-slate-700 mb-1.5 ${first ? '' : 'mt-5'}`;
  return htmlFor ? <label htmlFor={htmlFor} className={cls}>{children}</label> : <p className={cls}>{children}</p>;
}

function Choices({ label, options, selected, onPick, multi, cols }) {
  return (
    <div role="group" aria-label={label} className={cols ? 'grid grid-cols-2 sm:grid-cols-3 gap-2' : 'space-y-2'}>
      {options.map((o) => {
        const on = multi ? selected.includes(o.value) : selected === o.value;
        return (
          <button key={String(o.value)} type="button" aria-pressed={on} onClick={() => onPick(o.value)}
            className={`w-full min-h-[44px] px-3 py-2.5 rounded-lg border-2 text-left text-sm transition flex items-center gap-3 ${on ? 'border-orange-600 bg-orange-50' : 'border-slate-200 bg-white hover:border-orange-300'}`}>
            <span className="flex-1 min-w-0">
              <span className="block font-semibold text-slate-800">{o.label}</span>
              {o.note && <span className="block text-xs text-slate-500 mt-0.5">{o.note}</span>}
            </span>
            {multi && (
              <span aria-hidden="true" className={`shrink-0 w-5 h-5 rounded border-2 flex items-center justify-center text-xs font-bold ${on ? 'bg-orange-600 border-orange-600 text-white' : 'border-slate-300'}`}>{on ? '✓' : ''}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function Stepper({ label, value, range, onChange }) {
  const btn = 'w-11 h-11 rounded-lg border-2 border-slate-200 text-lg font-bold text-slate-700 hover:border-orange-300 disabled:opacity-40';
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-sm text-slate-800">{label}</span>
      <span className="flex items-center gap-2">
        <button type="button" className={btn} aria-label={`Kurangi ${label}`} disabled={value <= range[0]} onClick={() => onChange(value - 1)}>-</button>
        <span className="w-7 text-center text-sm font-semibold tabular-nums" aria-live="polite">{value}</span>
        <button type="button" className={btn} aria-label={`Tambah ${label}`} disabled={value >= range[1]} onClick={() => onChange(value + 1)}>+</button>
      </span>
    </div>
  );
}

function Rows({ rows }) {
  return (
    <dl className="divide-y divide-slate-100">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-4 py-2 text-sm">
          <dt className="text-slate-500 shrink-0">{k}</dt><dd className="text-right font-medium text-slate-800 break-words min-w-0">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

// Asal harga tiket: dari kota customer, dari Jakarta, dan kapan dicek.
function TicketNote({ c, ticket, className }) {
  return (
    <>
      {ticket && <p className={className}>Tiket {ticket.airline}, dicek {fmtJam(ticket.checked_at)}.</p>}
      {!c.fromJakarta && !ticketFromCity(c, ticket) && <p className={className}>Dihitung dari Jakarta. Tiket dari {originLabel(c)} dicek CS.</p>}
    </>
  );
}

function Estimate({ c, state, onRetry }) {
  if (state.loading) return <p className="text-sm text-slate-600">Menghitung estimasi...</p>;
  if (state.error) return <p className="text-sm text-slate-700">{state.error} <button type="button" onClick={onRetry} className="font-semibold text-orange-700 underline">Coba lagi</button></p>;
  const e = state.data;
  if (!e) return null;
  if (e.manual) return <p className="text-sm text-slate-700">{manualText(e.reason)} setelah kamu submit.</p>;
  return (
    <>
      <p className="text-sm text-slate-600">Estimasi biaya per pax</p>
      <p className="text-2xl font-extrabold text-slate-900">{rupiah(e.adult)}</p>
      {c.children > 0 && <p className="text-sm text-slate-700">Anak {rupiah(e.child)} per anak</p>}
      {c.infants > 0 && <p className="text-sm text-slate-700">Infant {rupiah(e.infant)} per infant</p>}
      <div className="flex justify-between gap-3 border-t border-orange-200 mt-3 pt-3 text-sm">
        <span>Total {paxTotal(c)} orang</span><span className="font-bold">{rupiah(e.total)}</span>
      </div>
      <TicketNote c={c} ticket={e.ticket} className="text-xs text-slate-600 mt-2" />
      {state.ticketCheck && <p className="text-xs text-slate-600 mt-2">Estimasi sementara. Harga tiket terbaru dicek setelah kamu submit.</p>}
    </>
  );
}

function FormInner({ waNumber }) {
  const params = useSearchParams();
  const [c, setC] = useState(DEFAULT_CHOICES);
  const [step, setStep] = useState(0);
  const [error, setError] = useState(null);
  const [est, setEst] = useState({ loading: false, data: null, error: null });
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [trap, setTrap] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const card = useRef(null), heading = useRef(null), moved = useRef(false), run = useRef(0);

  const set = (patch) => { setError(null); setC((p) => ({ ...p, ...patch })); };

  // Pindah layar: bawa ke atas kartu dan fokus ke judulnya (juga untuk pembaca layar).
  useEffect(() => {
    if (!moved.current) return;
    const top = card.current?.getBoundingClientRect().top;
    if (top !== undefined) window.scrollTo({ top: window.scrollY + top - 80, behavior: 'smooth' });
    heading.current?.focus({ preventScroll: true });
  }, [step, result]);

  async function loadEstimate(choices) {
    const id = ++run.current;
    setEst({ loading: true, data: null, error: null });
    let r;
    try { r = await estimatePrivateUmroh(choices); } catch { r = null; }
    if (id !== run.current) return; // customer sudah pindah layar
    setEst(r?.ok ? { loading: false, data: r.estimate, error: null, ticketCheck: r.ticketCheck } : { loading: false, data: null, error: r?.error || 'Estimasi belum bisa dihitung.' });
  }

  function go(to) { moved.current = true; setError(null); setStep(to); }

  function next() {
    const e = stepError(step, c, todayJakarta());
    if (e) { setError(e); return; }
    if (step === 0) {
      const nights = tripNights(c) - 1;
      if (c.nightsMakkah + c.nightsMadinah !== nights) {
        const m = Math.ceil(nights / 2);
        set({ nightsMakkah: m, nightsMadinah: nights - m });
      }
    }
    if (step === REVIEW - 1) loadEstimate(c);
    go(step + 1);
  }

  async function submit() {
    if (name.trim().length < 2 || phone.replace(/\D/g, '').length < 9) { setError('Isi nama dan nomor WhatsApp dulu.'); return; }
    setSending(true); setError(null);
    let r;
    try {
      r = await submitPrivateUmroh(c, {
        name, phone, website_url: trap,
        utm_source: params.get('utm_source'), utm_medium: params.get('utm_medium'), utm_campaign: params.get('utm_campaign'),
      });
    } catch { r = null; }
    setSending(false);
    if (!r?.ok) { setError(r?.error || 'Gagal mengirim. Coba lagi, atau hubungi CS lewat WhatsApp.'); return; }
    moved.current = true;
    setResult(r);
  }

  const cardCls = 'bg-white rounded-2xl shadow-sm border border-slate-200 p-5 md:p-7';
  const primary = 'flex-1 min-h-[48px] px-5 rounded-xl bg-orange-700 hover:bg-orange-800 text-white font-bold disabled:opacity-60 inline-flex items-center justify-center';
  const secondary = 'flex-1 min-h-[48px] px-5 rounded-xl border-2 border-slate-200 text-slate-700 font-semibold hover:bg-slate-50';

  if (result) {
    const e = result.estimate;
    return (
      <div ref={card} className={`${cardCls} text-center`}>
        <h2 ref={heading} tabIndex={-1} className="text-base font-semibold text-slate-700 outline-none">
          {e.manual ? `${manualText(e.reason)}.` : 'Estimasi harga umroh private kamu'}
        </h2>
        {!e.manual && (
          <>
            <p className="text-3xl font-extrabold text-slate-900 mt-1">{rupiah(e.adult)}</p>
            <p className="text-sm text-slate-600 mt-1">per orang dewasa, total rombongan {rupiah(e.total)}</p>
            {c.children > 0 && <p className="text-sm text-slate-600">Anak {rupiah(e.child)} per anak</p>}
            {c.infants > 0 && <p className="text-sm text-slate-600">Infant {rupiah(e.infant)} per infant</p>}
            <TicketNote c={c} ticket={e.ticket} className="text-sm text-slate-600" />
          </>
        )}
        <p className="font-bold text-slate-900 mt-5">Lanjut untuk hubungi CS?</p>
        <div className="flex flex-col sm:flex-row gap-3 mt-4">
          <a className={primary} target="_blank" rel="noreferrer" href={`https://wa.me/${waNumber}?text=${encodeURIComponent(waMessage(name.trim(), c, e, result.id))}`}>Hubungi CS</a>
          <button type="button" className={secondary} onClick={() => { setResult(null); go(0); }}>Ubah pilihan</button>
        </div>
        <p className="text-xs text-slate-500 mt-4">Request kamu sudah kami terima. {e.manual ? '' : e.ticket ? 'Harga tiket bisa berubah sampai di-issue. Harga final setelah CS cek tiket dan kamar.' : 'Estimasi berlaku 3 hari. Harga final setelah CS cek tiket dan kamar.'}</p>
      </div>
    );
  }

  const today = todayJakarta();
  const hasTour = c.tourMakkah || c.tourMadinah;
  const cars = CARS.filter((x) => x.value !== 'hiace' || seatsNeeded(c) > 6 || c.car === 'hiace');
  const guides = [
    { value: 'umroh', label: MUTHOWIF.umroh, note: 'Menemani tawaf, sai, sampai tahallul' },
    ...(hasTour ? [{ value: 'umroh_tour', label: MUTHOWIF.umroh_tour, note: `Menemani umroh dan city tour ${tourLabel(c)}` }] : []),
    { value: 'full', label: MUTHOWIF.full, note: 'Menemani dari datang sampai pulang' },
  ];
  const pickTour = (v) => {
    const n = { tourMakkah: v === 'makkah' ? !c.tourMakkah : c.tourMakkah, tourMadinah: v === 'madinah' ? !c.tourMadinah : c.tourMadinah };
    if (!n.tourMakkah && !n.tourMadinah && c.muthowif === 'umroh_tour') n.muthowif = 'umroh';
    set(n);
  };

  return (
    <form ref={card} className={cardCls} noValidate onSubmit={(ev) => { ev.preventDefault(); if (step === REVIEW) { if (!sending) submit(); } else next(); }}>
      <input type="text" name="website_url" value={trap} onChange={(ev) => setTrap(ev.target.value)} tabIndex={-1} aria-hidden="true" autoComplete="off" style={{ position: 'absolute', left: '-9999px', height: 0, width: 0, opacity: 0 }} />
      <p className="text-xs font-semibold text-slate-500">Langkah {step + 1} dari 6</p>
      <div className="h-1.5 rounded-full bg-orange-100 mt-1.5 mb-5" aria-hidden="true"><div className="h-1.5 rounded-full bg-orange-600 transition-all" style={{ width: `${((step + 1) / 6) * 100}%` }} /></div>
      <h2 ref={heading} tabIndex={-1} className="text-lg font-bold text-slate-900 mb-4 outline-none">{TITLES[step]}</h2>

      {step === 0 && (
        <>
          <Label first>Ini umroh pertama kamu?</Label>
          <Choices label="Pengalaman umroh" options={EXPERIENCES} selected={c.experience} onPick={(v) => set({ experience: v })} />
          <div className="grid grid-cols-1 sm:grid-cols-2 sm:gap-3">
            <div className="min-w-0"><Label htmlFor="pu-start">Tanggal pergi</Label><input id="pu-start" type="date" className={inputCls} min={addDays(today, 1)} value={c.start} onChange={(ev) => set({ start: ev.target.value })} /></div>
            <div className="min-w-0"><Label htmlFor="pu-end">Tanggal pulang</Label><input id="pu-end" type="date" className={inputCls} min={c.start || addDays(today, 1)} value={c.end} onChange={(ev) => set({ end: ev.target.value })} /></div>
          </div>
          <Label htmlFor="pu-from">Berangkat dari</Label>
          <select id="pu-from" className={inputCls} value={c.fromJakarta ? 'jkt' : 'other'} onChange={(ev) => set({ fromJakarta: ev.target.value === 'jkt' })}>
            <option value="jkt">Jakarta</option><option value="other">Kota lain</option>
          </select>
          {!c.fromJakarta && <><Label htmlFor="pu-city">Kota mana?</Label><input id="pu-city" className={inputCls} maxLength={60} placeholder="Contoh: Surabaya" value={c.city} onChange={(ev) => set({ city: ev.target.value })} /></>}
          <Label>Maskapai</Label>
          <Choices label="Maskapai" options={FLIGHTS} selected={c.flight} onPick={(v) => set({ flight: v })} />
          <Label>Jumlah jamaah</Label>
          <Stepper label="Dewasa" value={c.adults} range={LIMITS.adults} onChange={(v) => set({ adults: v })} />
          <Stepper label="Anak 2 sampai 11 tahun" value={c.children} range={LIMITS.children} onChange={(v) => set({ children: v })} />
          <Stepper label="Infant di bawah 2 tahun" value={c.infants} range={LIMITS.infants} onChange={(v) => set({ infants: v })} />
        </>
      )}
      {step === 1 && (
        <>
          <Stepper label="Malam di Makkah" value={c.nightsMakkah} range={LIMITS.nights} onChange={(v) => set({ nightsMakkah: v })} />
          <Stepper label="Malam di Madinah" value={c.nightsMadinah} range={LIMITS.nights} onChange={(v) => set({ nightsMadinah: v })} />
          <Label>Hotel Makkah</Label>
          <Choices label="Hotel Makkah" options={HOTELS_MAKKAH} selected={c.hotelMakkah} onPick={(v) => set({ hotelMakkah: v })} />
          <Label>Hotel Madinah</Label>
          <Choices label="Hotel Madinah" options={HOTELS_MADINAH} selected={c.hotelMadinah} onPick={(v) => set({ hotelMadinah: v })} />
          <Label>Isi per kamar</Label>
          <Choices cols label="Isi per kamar" options={ROOM_SIZES} selected={c.roomSize} onPick={(v) => set({ roomSize: v })} />
        </>
      )}
      {step === 2 && (
        <>
          <Label first>City tour, centang yang kamu mau</Label>
          <Choices multi label="City tour" options={[{ value: 'makkah', label: 'City tour Makkah', note: 'Setengah hari' }, { value: 'madinah', label: 'City tour Madinah', note: 'Setengah hari' }]}
            selected={[c.tourMakkah && 'makkah', c.tourMadinah && 'madinah']} onPick={pickTour} />
          <Label>Pilih mobil</Label>
          <Choices label="Pilih mobil" options={cars} selected={c.car} onPick={(v) => set({ car: v })} />
          <Label>Madinah ke Makkah</Label>
          <Choices label="Madinah ke Makkah" options={INTERCITY} selected={c.intercity} onPick={(v) => set({ intercity: v })} />
          <p className="text-xs text-slate-500 mt-3">Untuk rombonganmu: {carCount(c)} {carFor(c).label}, termasuk jemput bandara. Muthowif ikut dihitung satu kursi.</p>
        </>
      )}
      {step === 3 && (
        <>
          <Choices label="Muthowif" options={guides} selected={c.muthowif} onPick={(v) => set({ muthowif: v })} />
          <Label>Tour leader dari Indonesia</Label>
          <Choices label="Tour leader" options={[{ value: false, label: 'Tanpa tour leader' }, { value: true, label: 'Dengan tour leader', note: 'Ikut dari Jakarta' }]} selected={c.tourLeader} onPick={(v) => set({ tourLeader: v })} />
        </>
      )}
      {step === 4 && <Choices multi label="Tambahan" options={ADDONS} selected={c.addons} onPick={(v) => set({ addons: c.addons.includes(v) ? c.addons.filter((x) => x !== v) : [...c.addons, v] })} />}
      {step === REVIEW && (
        <>
          <Rows rows={summaryRows(c)} />
          <div aria-live="polite" className="bg-orange-50 border border-orange-200 rounded-xl p-4 mt-4"><Estimate c={c} state={est} onRetry={() => loadEstimate(c)} /></div>
          <Label htmlFor="pu-name">Nama</Label><input id="pu-name" className={inputCls} maxLength={100} autoComplete="name" value={name} onChange={(ev) => { setName(ev.target.value); setError(null); }} />
          <Label htmlFor="pu-wa">Nomor WhatsApp</Label><input id="pu-wa" className={inputCls} type="tel" maxLength={25} autoComplete="tel" placeholder="08xxxxxxxxxx" value={phone} onChange={(ev) => { setPhone(ev.target.value); setError(null); }} />
        </>
      )}

      <p role="alert" className="text-sm text-red-600 mt-4 min-h-[20px]">{error}</p>
      <div className="flex gap-3 mt-2">
        {step > 0 && <button type="button" className={secondary} disabled={sending} onClick={() => go(step - 1)}>Kembali</button>}
        <button type="submit" className={primary} disabled={sending}>{step < REVIEW ? 'Lanjut' : sending ? (est.ticketCheck ? 'Mengecek harga tiket...' : 'Mengirim...') : 'Submit'}</button>
      </div>
      {step === REVIEW && <p className="text-xs text-center text-slate-500 mt-3">Dengan submit, kamu setuju tim kami menghubungi lewat WhatsApp di nomor ini.</p>}
    </form>
  );
}

export default function PrivateUmrohForm({ waNumber }) {
  return <Suspense fallback={null}><FormInner waNumber={waNumber} /></Suspense>;
}
