// Skeleton ringan untuk loading.jsx — tampil instan saat navigasi
// selagi data server-side halaman masih diambil.
export default function PageSkeleton({ title, stats = 4, cards = 3, rows = 0 }) {
  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-pulse" aria-busy="true" aria-live="polite">
      <div>
        {title ? <h1 className="text-3xl font-bold text-brand-700">{title}</h1> : <div className="h-8 w-64 rounded bg-slate-200" />}
        <div className="mt-2 h-4 w-80 max-w-full rounded bg-slate-100" />
        <span className="sr-only">Memuat…</span>
      </div>
      {stats > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {Array.from({ length: stats }).map((_, i) => (
            <div key={i} className="h-20 rounded-xl border border-slate-200 bg-slate-100" />
          ))}
        </div>
      )}
      {cards > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {Array.from({ length: cards }).map((_, i) => (
            <div key={i} className="h-40 rounded-xl border border-slate-200 bg-white" />
          ))}
        </div>
      )}
      {rows > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="h-12 px-4 flex items-center"><div className="h-3 w-full rounded bg-slate-100" /></div>
          ))}
        </div>
      )}
    </div>
  );
}
