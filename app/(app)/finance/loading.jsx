import PageSkeleton from '@/components/common/PageSkeleton';

// Tanpa judul: loading ini juga dipakai sub-halaman /finance/* yang tidak punya loading.jsx sendiri.
export default function Loading() {
  return <PageSkeleton stats={4} cards={3} />;
}
