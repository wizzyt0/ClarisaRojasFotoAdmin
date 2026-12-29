-- Local pilot only. The schema is not exposed to the browser or PostgREST.
create schema if not exists private_gallery_pilot;
revoke all on schema private_gallery_pilot from public;

create table if not exists private_gallery_pilot.galleries (
  job_id uuid primary key references public.jobs(id) on delete cascade,
  state jsonb not null check (jsonb_typeof(state) = 'object')
);

create table if not exists private_gallery_pilot.orders (
  id uuid primary key,
  job_id uuid not null references private_gallery_pilot.galleries(job_id) on delete cascade,
  kind text not null check (kind in ('base', 'extras')),
  quantity integer not null check ((kind = 'base' and quantity = 0) or (kind = 'extras' and quantity in (1, 5, 10, 20))),
  status text not null check (status in ('pending', 'confirmed', 'canceled', 'refunded')),
  stripe_attempt boolean not null,
  stripe_session text unique check (stripe_session is null or stripe_session ~ '^cs_test_[A-Za-z0-9]+$'),
  position integer not null check (position >= 0)
);

create table if not exists private_gallery_pilot.access (
  username text primary key,
  client_id uuid not null unique references public.clients(id) on delete cascade,
  credential jsonb not null check (jsonb_typeof(credential) = 'object')
);

create table if not exists private_gallery_pilot.staff_roles (
  user_id uuid primary key,
  role text not null check (role in ('owner', 'editor'))
);

create index if not exists private_gallery_orders_job_idx on private_gallery_pilot.orders(job_id, position);

create or replace view private_gallery_pilot.particular_clients as
  select c.* from public.clients c where c.client_type = 'PHOTO_SESSION';
create or replace view private_gallery_pilot.particular_jobs as
  select j.* from public.jobs j join private_gallery_pilot.particular_clients c on c.id = j.client_id
  where j.job_type = 'PHOTO_SESSION';
create or replace view private_gallery_pilot.particular_deposits as
  select d.* from public.deposits d join private_gallery_pilot.particular_jobs j on j.id = d.job_id;

revoke all on all tables in schema private_gallery_pilot from public;
