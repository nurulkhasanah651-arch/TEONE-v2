-- Undo pindah trip. Dijalankan di database TEOne DAN Khasanah, SEBELUM kode web-nya dipasang.
-- Hanya menambah 1 tabel riwayat + 1 fungsi: tidak mengubah atau menghapus data yang sudah ada.
begin;

create table if not exists public.transfer_undos (
  id bigint generated always as identity primary key,
  old_passenger_id bigint not null,
  new_passenger_id bigint not null,
  passenger_name text,
  source_trip_id text,
  target_trip_id text,
  moved numeric not null,
  forfeit numeric not null,
  reason text not null check (length(btrim(reason)) between 3 and 500),
  undone_by text not null,
  undone_by_id uuid,
  undone_at timestamptz not null default now(),
  -- Salinan semua yang dihapus/diubah, supaya selalu bisa ditelusuri dan dikembalikan.
  snapshot jsonb not null
);
create index if not exists transfer_undos_source_trip_idx on public.transfer_undos (source_trip_id);
create index if not exists transfer_undos_target_trip_idx on public.transfer_undos (target_trip_id);

-- Hanya server (service role) yang boleh membaca dan menulis.
alter table public.transfer_undos enable row level security;
revoke all on public.transfer_undos from anon, authenticated;
grant all on public.transfer_undos to service_role;

-- p_apply = false: hanya melihat apa yang akan terjadi. p_apply = true: jalankan.
-- Satu transaksi: semua berhasil, atau tidak ada yang berubah.
create or replace function public.undo_passenger_transfer(
  p_old_pax bigint,
  p_apply boolean default false,
  p_seen jsonb default null,   -- {"<id payment>": nominal} baris pindahan yang dilihat finance di layar
  p_reason text default null,
  p_by text default null,
  p_by_id uuid default null
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  o trip_passengers%rowtype;
  n trip_passengers%rowtype;
  prev trip_passengers%rowtype;
  tag text := '[Transferred from pax ' || p_old_pax || ']';
  cust text;
  moved_rows jsonb;
  seen_now jsonb;
  moved numeric;
  own numeric;
  refunded numeric;
  forfeit numeric;
  blockers jsonb := '[]';
  x jsonb;
  inc trip_finance_items%rowtype;
  has_inc boolean;
  inc_json jsonb;
  old_inv jsonb;
  entries jsonb;
  docs text[] := array['visa_uploaded_docs','visa_result_docs','visa_result_photo_url','visa_cost_hpp_item_id',
                       'visa_biometric_hpp_item_id','ticket_issued','delivery_resi','delivery_filled_at'];
  person text[] := array['passport_upload_path','passport_uploaded_at','passport_extra_paths','passport_autofilled',
                         'passport_name_mismatch','passport_scan_name','passport_verified','passport_verified_at',
                         'passport_verified_by','ktp_upload_path','ktp_uploaded_at','ktp_autofilled'];
  skip text[] := array['id','trip_id','joined_at','updated_at','created_at','family_group_id','is_family_head','visa_updated_at',
                       'payment_updated_at','delivery_token','passport_upload_token','visa_form_token','visa_upload_token',
                       'visa_result_token','review_token','review_sent_at','visa_drive_pax_folder_id','visa_drive_pax_folder_url',
                       'payment_drive_pax_folder_id','payment_drive_pax_folder_url','passport_drive_pax_folder_id',
                       'passport_drive_pax_folder_url','visa_uploads_last_viewed_at','visa_last_wa_sent_at','visa_last_wa_template',
                       'visa_ai_analysis','visa_ai_analyzed_at','delivery_link_sent_at'];
  oj jsonb;
  nj jsonb;
  changed jsonb;
  carry_pass boolean;
  carry_ktp boolean;
  t text;
begin
  select * into o from trip_passengers where id = p_old_pax for update;
  if not found or o.transfer_status is distinct from 'transferred' or o.transferred_to_passenger_id is null then
    raise exception 'NOT_TRANSFERRED';
  end if;
  select * into n from trip_passengers where id = o.transferred_to_passenger_id::bigint for update;
  if not found then raise exception 'NEW_PAX_MISSING'; end if;
  perform 1 from participant_payments where passenger_id in (o.id, n.id) for update;
  select c.name into cust from customers c where c.id = o.customer_id;

  -- Cash in yang dibuat oleh pindahan ini.
  select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]'), coalesce(jsonb_object_agg(p.id::text, p.amount), '{}'), coalesce(sum(p.amount), 0)
    into moved_rows, seen_now, moved
    from participant_payments p
   where p.passenger_id = n.id and (p.type = 'Dana Pindahan' or position(tag in coalesce(p.notes, '')) > 0);

  select coalesce(sum(p.amount), 0) into own from participant_payments p where p.passenger_id = o.id;
  select coalesce(sum(r.refund_amount), 0) into refunded from refunds r
   where r.passenger_id = o.id::text and r.status = 'approved' and r.reason like 'sebagian:%';
  forfeit := greatest(0, own - refunded - moved);

  -- Yang sudah terjadi di trip baru SETELAH pindah tidak boleh hilang diam-diam: undo ditolak.
  if n.transfer_status = 'transferred' then blockers := blockers || jsonb_build_object('kind', 'moved_again'); end if;
  select jsonb_agg(jsonb_build_object('type', p.type, 'amount', p.amount, 'paid_at', p.paid_at) order by p.id) into x
    from participant_payments p
   where p.passenger_id = n.id and not (p.type = 'Dana Pindahan' or position(tag in coalesce(p.notes, '')) > 0);
  if x is not null then blockers := blockers || jsonb_build_object('kind', 'payments', 'rows', x); end if;
  select jsonb_agg(coalesce(i.invoice_no, '#' || i.id) order by i.id) into x from invoices i
   where i.status is distinct from 'cancelled' and i.status is distinct from 'rejected'
     and (i.passenger_id = n.id or i.covers_passenger_ids @> to_jsonb(n.id) or i.covers_passenger_ids @> to_jsonb(n.id::text));
  if x is not null then blockers := blockers || jsonb_build_object('kind', 'invoices', 'rows', x); end if;
  if exists (select 1 from refunds r where r.passenger_id = n.id::text and r.status in ('approved', 'pending', 'pending_approval')) then
    blockers := blockers || jsonb_build_object('kind', 'refunds'); end if;
  if exists (select 1 from dp_payment_requests r where r.passenger_id = n.id and r.status is distinct from 'rejected') then
    blockers := blockers || jsonb_build_object('kind', 'dp_requests'); end if;
  if exists (select 1 from visa_apply_payments r where r.passenger_id = n.id) then
    blockers := blockers || jsonb_build_object('kind', 'visa_payments'); end if;
  if exists (select 1 from visa_form_responses r where r.passenger_id = n.id) then
    blockers := blockers || jsonb_build_object('kind', 'visa_form'); end if;
  if exists (select 1 from optional_tour_participants r where r.passenger_id = n.id) then
    blockers := blockers || jsonb_build_object('kind', 'optional_tour'); end if;
  if exists (select 1 from trip_reviews r where r.passenger_id = n.id) then
    blockers := blockers || jsonb_build_object('kind', 'reviews'); end if;
  if exists (select 1 from cs_closing_drafts r where r.passenger_id = n.id) then
    blockers := blockers || jsonb_build_object('kind', 'closing_draft'); end if;
  if exists (select 1 from family_groups g where g.head_passenger_id = n.id) then
    blockers := blockers || jsonb_build_object('kind', 'family_head'); end if;

  oj := to_jsonb(o); nj := to_jsonb(n);
  foreach t in array docs loop
    if nj->t is distinct from oj->t and coalesce(nj->t, 'null') not in ('null', '[]', '""', 'false') then
      blockers := blockers || jsonb_build_object('kind', 'documents'); exit;
    end if;
  end loop;

  -- Isian yang diubah di trip baru (harga, kamar, dst.): ikut hilang, jadi ditampilkan dulu di layar.
  select coalesce(jsonb_object_agg(k, nj->k), '{}') into changed from jsonb_object_keys(nj) k
   where nj->k is distinct from oj->k and not (k = any(skip || docs || person)) and k not like 'transfer%';
  -- Paspor & KTP milik orangnya, bukan milik trip: yang terbaru dibawa balik ke trip lama.
  -- Kalau di trip baru kosong, scan yang ada di trip lama tidak ditimpa.
  carry_pass := n.passport_upload_path is not null and (n.passport_upload_path, n.passport_extra_paths, n.passport_verified)
                is distinct from (o.passport_upload_path, o.passport_extra_paths, o.passport_verified);
  carry_ktp := n.ktp_upload_path is not null and n.ktp_upload_path is distinct from o.ktp_upload_path;

  -- Catatan dana ditahan (income) di trip lama yang dibuat oleh pindahan ini.
  select * into inc from trip_finance_items f
   where f.trip_id = o.trip_id and f.item_type = 'income' and f.category = 'Denda Pindah Trip'
     and ((f.source = 'pindah_trip' and f.source_id = o.id::text)
       or (f.source is null and forfeit > 0 and f.component = 'Dana ditahan/hangus pindah trip · ' || coalesce(cust, '#' || o.id)
           and (abs(extract(epoch from f.created_at - o.transferred_at)) < 86400 or f.total_amount = forfeit)))
   order by (f.source is not null) desc, abs(extract(epoch from f.created_at - o.transferred_at))
   limit 1 for update;
  has_inc := found;
  if has_inc then inc_json := to_jsonb(inc); end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'invoice_no', i.invoice_no, 'status', i.status, 'notes', i.notes,
           'amount', i.amount) order by i.id), '[]')
    into old_inv from invoices i
   where i.passenger_id = o.id and (position('[Transferred to ' in coalesce(i.notes, '')) > 0
      or (i.status = 'cancelled' and position('[Cancelled: peserta pindah]' in coalesce(i.notes, '')) > 0));

  if p_apply then
    if jsonb_array_length(blockers) > 0 then raise exception 'BLOCKED'; end if;
    if p_seen is distinct from seen_now then raise exception 'STALE'; end if;

    with d as (delete from accounting_entries a using jsonb_array_elements(moved_rows) m
                where a.linked_payment_id = (m->>'id')::bigint returning a.*)
    select coalesce(jsonb_agg(to_jsonb(d)), '[]') into entries from d;
    delete from participant_payments where passenger_id = n.id;
    delete from trip_passengers where id = n.id;
    if has_inc then delete from trip_finance_items where id = inc.id; end if;

    update participant_payments set is_transferred = false, transferred_to_payment_id = null, transfer_note = null
     where passenger_id = o.id and (is_transferred or transferred_to_payment_id is not null or transfer_note is not null);

    -- Invoice lama yang otomatis dibatalkan saat pindah, aktif lagi.
    update invoices i
       set status = case when i.status <> 'cancelled' then i.status when i.sent_at is not null then 'sent' else 'draft' end,
           notes = nullif(regexp_replace(replace(i.notes, E'\n[Cancelled: peserta pindah]', ''), E'\n\\[Transferred to [^\\]]*\\]', '', 'g'), '')
     where i.id in (select (e->>'id')::bigint from jsonb_array_elements(old_inv) e);

    -- Kalau peserta ini sendiri hasil pindahan sebelumnya, statusnya balik ke 'received'.
    if o.transferred_from_passenger_id is not null then
      select * into prev from trip_passengers where id = o.transferred_from_passenger_id::bigint;
    end if;
    update trip_passengers p
       set transfer_status = case when o.transferred_from_passenger_id is not null then 'received' else 'active' end,
           transferred_to_trip_id = null, transferred_to_passenger_id = null,
           transferred_at = prev.transferred_at, transfer_reason = prev.transfer_reason
     where p.id = o.id;
    if carry_pass then
      update trip_passengers p
         set passport_upload_path = n.passport_upload_path, passport_uploaded_at = n.passport_uploaded_at,
             passport_extra_paths = n.passport_extra_paths, passport_autofilled = n.passport_autofilled,
             passport_name_mismatch = n.passport_name_mismatch, passport_scan_name = n.passport_scan_name,
             passport_verified = n.passport_verified, passport_verified_at = n.passport_verified_at,
             passport_verified_by = n.passport_verified_by
       where p.id = o.id;
    end if;
    if carry_ktp then
      update trip_passengers p
         set ktp_upload_path = n.ktp_upload_path, ktp_uploaded_at = n.ktp_uploaded_at, ktp_autofilled = n.ktp_autofilled
       where p.id = o.id;
    end if;

    -- Hitung ulang seat kedua trip (rumus sama dengan recalculateTripStats di web).
    update trips tr set sold = c.aktif, seat_left = greatest(coalesce(tr.quota, 0) - c.aktif, 0)
      from (select t2.id, count(p.id) filter (where p.transfer_status is distinct from 'transferred'
                     and coalesce(p.refund_status, '') not in ('refunded', 'partial_refund')) as aktif
              from trips t2 left join trip_passengers p on p.trip_id = t2.id
             where t2.id in (o.trip_id, n.trip_id) group by t2.id) c
     where tr.id = c.id;

    insert into transfer_undos (old_passenger_id, new_passenger_id, passenger_name, source_trip_id, target_trip_id, moved, forfeit,
                                reason, undone_by, undone_by_id, snapshot)
    values (o.id, n.id, cust, o.trip_id, n.trip_id, moved, forfeit, btrim(coalesce(p_reason, '')), coalesce(p_by, 'unknown'), p_by_id,
            jsonb_build_object('new_passenger', nj, 'old_passenger', oj, 'payments', moved_rows, 'accounting_entries', entries,
                               'income', inc_json, 'invoices', old_inv));
  end if;

  return jsonb_build_object(
    'applied', p_apply, 'name', coalesce(cust, '#' || o.id), 'source_trip_id', o.trip_id, 'target_trip_id', n.trip_id,
    'seen', seen_now, 'moved', moved, 'forfeit', forfeit,
    'rows', (select coalesce(jsonb_agg(jsonb_build_object('type', m->'type', 'amount', m->'amount')), '[]') from jsonb_array_elements(moved_rows) m),
    'income_amount', case when has_inc then inc.total_amount end,
    'invoices_reactivated', (select count(*) from jsonb_array_elements(old_inv) e where e->>'status' = 'cancelled'),
    'changed', changed, 'blockers', blockers);
end $$;

revoke all on function public.undo_passenger_transfer(bigint, boolean, jsonb, text, text, uuid) from public, anon, authenticated;
grant execute on function public.undo_passenger_transfer(bigint, boolean, jsonb, text, text, uuid) to service_role;

commit;
