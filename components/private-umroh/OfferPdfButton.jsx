'use client';

import { useState } from 'react';
import { buildOfferPdf, offerFileName } from '@/lib/private-umroh/pdf';

// getOffer: dipanggil saat tombol ditekan, mengembalikan { offer } atau { error }.
export default function OfferPdfButton({ request, phone, offer, getOffer, disabled }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function download() {
    setBusy(true); setError(null);
    try {
      const r = getOffer ? await getOffer() : { offer };
      if (r?.offer) (await buildOfferPdf({ ...request, phone, offer: r.offer })).save(offerFileName(request.name, request.id));
      else setError(r?.error || 'PDF belum bisa dibuat.');
    } catch { setError('PDF gagal dibuat. Coba lagi.'); }
    setBusy(false);
  }
  return (
    <span className="inline-flex items-center gap-3 flex-wrap">
      <button type="button" onClick={download} disabled={disabled || busy} className="px-4 min-h-[44px] rounded-lg bg-orange-700 hover:bg-orange-800 text-white text-sm font-bold disabled:opacity-40">{busy ? 'Menyiapkan PDF...' : 'Download PDF'}</button>
      <span role="alert" className="text-sm text-red-600">{error}</span>
    </span>
  );
}
