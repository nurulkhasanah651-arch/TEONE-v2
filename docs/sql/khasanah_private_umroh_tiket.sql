-- Simpanan harga tiket live untuk estimasi Umroh Private. KHUSUS database Khasanah, jangan dijalankan di database TEOne.
-- Hanya menambah satu tabel. Isinya rute, tanggal, harga, dan maskapai, tanpa data customer.
create table if not exists public.private_umroh_fares (
  id bigint generated always as identity primary key,
  key text not null,
  status text not null check (status in ('pending', 'ok', 'none', 'error', 'quota')),
  price numeric check (price > 0),
  airline text,
  flights text,
  via text,
  created_at timestamptz not null default now(),
  check (status <> 'ok' or price is not null)
);
create index if not exists private_umroh_fares_key_idx on public.private_umroh_fares (key, created_at desc);
create index if not exists private_umroh_fares_created_idx on public.private_umroh_fares (created_at);

alter table public.private_umroh_fares enable row level security;
revoke all on public.private_umroh_fares from anon, authenticated;
grant all on public.private_umroh_fares to service_role;
