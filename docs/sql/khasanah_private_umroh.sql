-- Umroh Private + estimasi harga. KHUSUS database Khasanah, jangan dijalankan di database TEOne.
-- Hanya menambah: tidak mengubah atau menghapus data yang sudah ada.
begin;

create table if not exists public.private_umroh_periods (
  id bigint generated always as identity primary key,
  name text not null check (length(btrim(name)) between 1 and 60),
  start_date date not null,
  end_date date not null,
  updated_at timestamptz not null default now(),
  updated_by text,
  check (end_date >= start_date),
  constraint private_umroh_periods_no_overlap exclude using gist (daterange(start_date, end_date, '[]') with &&)
);

create table if not exists public.private_umroh_prices (
  key text primary key,
  value numeric not null check (value >= 0),
  updated_at timestamptz not null default now(),
  updated_by text
);

-- Lembar HPP per request: "original" = harga saat customer submit, "sheet" = versi yang diubah tim.
-- Dipisah dari private_trip_requests karena tabel itu bisa dibaca semua akun yang login.
create table if not exists public.private_umroh_costs (
  request_id bigint primary key references public.private_trip_requests(id) on delete cascade,
  original jsonb not null,
  sheet jsonb,
  updated_at timestamptz not null default now(),
  updated_by text
);

alter table public.private_trip_requests add column if not exists umroh_detail jsonb;

-- Hanya server (service role) yang boleh membaca dan menulis.
alter table public.private_umroh_periods enable row level security;
alter table public.private_umroh_prices enable row level security;
alter table public.private_umroh_costs enable row level security;
revoke all on public.private_umroh_periods, public.private_umroh_prices, public.private_umroh_costs from anon, authenticated;
grant all on public.private_umroh_periods, public.private_umroh_prices, public.private_umroh_costs to service_role;

commit;
