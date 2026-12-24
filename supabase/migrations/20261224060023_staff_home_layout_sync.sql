create table public.staff_home_layouts (
  staff_code text primary key check (staff_code ~ '^[a-zA-Z0-9_-]{1,64}$'),
  revision integer not null check (revision > 0),
  layout jsonb not null check (jsonb_typeof(layout)='object' and octet_length(layout::text) <= 65536),
  mutation_id uuid not null,
  updated_at timestamptz not null default now()
);
alter table public.staff_home_layouts enable row level security;
revoke all on table public.staff_home_layouts from public, anon, authenticated;
grant select, insert, update on table public.staff_home_layouts to service_role;
comment on table public.staff_home_layouts is 'Private per-staff home layout. Access exclusively through staff-home-layout-v1 authenticated session verification.';
