-- Apply only to an isolated project. Existing school tables are read-only here.
begin;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
do $$
begin
  if to_regprocedure('extensions.crypt(text,text)') is null
    or to_regprocedure('extensions.gen_salt(text,integer)') is null
    or to_regprocedure('extensions.digest(text,text)') is null then
    raise exception 'Particulares requires pgcrypto in extensions; do not move a shared extension automatically';
  end if;
end;
$$;
create schema particulares_worker;
revoke all on schema particulares_worker from public;

create table particulares_worker.gallery (
  job_id uuid primary key references public.jobs(id) on delete cascade,
  revision integer not null default 0,
  state jsonb not null check (jsonb_typeof(state) = 'object')
);
create index gallery_order_index on particulares_worker.gallery using gin ((state->'orders') jsonb_path_ops);
create table particulares_worker.access (
  client_id uuid primary key references public.clients(id) on delete cascade,
  username text unique not null,
  password_hash text not null,
  temporary boolean not null default true,
  used boolean not null default false,
  expires_at timestamptz not null,
  failures integer not null default 0
);
create table particulares_worker.sessions (
  token_hash bytea primary key,
  actor uuid not null,
  staff_job uuid references public.jobs(id) on delete cascade,
  temporary boolean not null default false,
  expires_at timestamptz not null
);
create index session_actor_index on particulares_worker.sessions(actor) where staff_job is null;
create index session_expiration_index on particulares_worker.sessions(expires_at);
create table particulares_worker.controls (
  singleton boolean primary key default true check (singleton),
  purchases_paused boolean not null default true,
  gallery_blocked boolean not null default true
);
insert into particulares_worker.controls default values;

alter table particulares_worker.gallery enable row level security;
alter table particulares_worker.access enable row level security;
alter table particulares_worker.sessions enable row level security;
alter table particulares_worker.controls enable row level security;
revoke all on all tables in schema particulares_worker from public, anon, authenticated, service_role;

-- Only the Worker's server credential can invoke this RPC. It never returns password hashes.
create function public.particulares_worker_rpc(action text, args jsonb)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, particulares_worker, extensions
as $$
declare
  token bytea := decode(args->>'token', 'hex');
  rotation bytea := decode(args->>'nextToken', 'hex');
  job uuid := (args->>'job')::uuid;
  principal uuid := (args->>'actor')::uuid;
  password text := encode(extensions.digest(args->>'password','sha256'),'hex');
  s particulares_worker.sessions%rowtype;
  a particulares_worker.access%rowtype;
  g particulares_worker.gallery%rowtype;
  work record;
  flags particulares_worker.controls%rowtype;
begin
  select * into flags from particulares_worker.controls where singleton;
  if action = 'controls' then
    return jsonb_build_object('purchasesPaused',flags.purchases_paused,'galleryBlocked',flags.gallery_blocked);
  end if;
  if action = 'event' then
    select * into g from particulares_worker.gallery
      where state->'orders' @> jsonb_build_array(jsonb_build_object('id',args->>'order'));
    if not found then return null; end if;
    return jsonb_build_object('id',g.job_id,'revision',g.revision,'state',g.state);
  elsif action = 'settle' then
    update particulares_worker.gallery set state = args->'state', revision = revision + 1
      where job_id = job and revision = (args->>'revision')::integer;
    return to_jsonb(found);
  end if;
  if flags.gallery_blocked then return null; end if;

  if action = 'staff' then
    if not exists (select 1 from public.staff_roles where user_id = principal and role = 'owner')
       or not exists (select 1 from public.jobs j join public.clients c on c.id = j.client_id
         where j.id = job and j.job_type = 'PHOTO_SESSION' and c.client_type = 'PHOTO_SESSION') then return null; end if;
    delete from particulares_worker.sessions where expires_at <= now() or token_hash = token;
    insert into particulares_worker.sessions values (rotation, principal, job, false, now() + interval '1 hour');
    return 'true'::jsonb;
  elsif action = 'signout' then
    delete from particulares_worker.sessions where token_hash = token;
    return 'true'::jsonb;
  elsif action = 'login' then
    if char_length(args->>'password') not between 12 and 128 or password is null then return null; end if;
    select * into a from particulares_worker.access where username = upper(trim(args->>'username')) for update;
    if not found or a.failures >= 5 or (a.temporary and (a.used or a.expires_at <= now())) then return null; end if;
    if extensions.crypt(password,a.password_hash) <> a.password_hash then
      update particulares_worker.access set failures = failures + 1 where client_id = a.client_id;
      return null;
    end if;
    update particulares_worker.access set failures = 0, used = a.temporary where client_id = a.client_id;
    delete from particulares_worker.sessions where expires_at <= now() or token_hash = token;
    insert into particulares_worker.sessions values (rotation,a.client_id,null,a.temporary,now() + interval '8 hours');
    return jsonb_build_object('actor',a.client_id,'temporary',a.temporary);
  elsif action = 'password' then
    if char_length(args->>'password') not between 12 and 128 or password is null then return null; end if;
    select * into s from particulares_worker.sessions where token_hash = token and staff_job is null and temporary and expires_at > now();
    if not found then return null; end if;
    select * into a from particulares_worker.access where client_id = s.actor for update;
    if not found or not a.temporary or not a.used or a.expires_at <= now()
      or not exists (select 1 from particulares_worker.sessions where token_hash = token)
      or extensions.crypt(password,a.password_hash) = a.password_hash then return null; end if;
    update particulares_worker.access set temporary = false, password_hash = extensions.crypt(password,extensions.gen_salt('bf',10))
      where client_id = s.actor;
    delete from particulares_worker.sessions where actor = s.actor and staff_job is null;
    insert into particulares_worker.sessions values (rotation,s.actor,null,false,now() + interval '8 hours');
    return jsonb_build_object('actor',s.actor,'temporary',false);
  end if;

  select * into s from particulares_worker.sessions where token_hash = token and expires_at > now()
    and (staff_job is null or exists (select 1 from public.staff_roles where user_id = actor and role = 'owner')) for share;
  if not found then return null; end if;
  if action = 'session' then return jsonb_build_object('actor',s.actor,'temporary',s.temporary); end if;
  if s.temporary then return null; end if;
  select j.client_id, j.title into work from public.jobs j join public.clients c on c.id = j.client_id
    where j.id = job and j.job_type = 'PHOTO_SESSION' and c.client_type = 'PHOTO_SESSION';
  if not found or (s.staff_job = job or (s.staff_job is null and s.actor = work.client_id)) is not true then return null; end if;
  if action = 'load' then
    if s.staff_job is not null then
      insert into particulares_worker.gallery (job_id,state)
        values (job,'{"included":null,"selection":[],"additionalSelection":[],"additionalOrders":{},"confirmed":false,"delivered":false,"orders":[],"photos":{},"edited":{}}')
        on conflict do nothing;
    end if;
    select * into g from particulares_worker.gallery where job_id = job;
    if not found then return null; end if;
    return jsonb_build_object('id',job,'revision',g.revision,'state',g.state,'title',work.title,'staff',s.staff_job is not null);
  elsif action = 'save' then
    if coalesce((args->>'purchase')::boolean,false) and flags.purchases_paused then return 'false'::jsonb; end if;
    update particulares_worker.gallery set state = args->'state', revision = revision + 1
      where job_id = job and revision = (args->>'revision')::integer;
    return to_jsonb(found);
  elsif action in ('issue','revoke') and s.staff_job is not null then
    perform 1 from public.clients where id = work.client_id for update;
    -- Lock existing credentials before sessions, as login and password changes do.
    perform 1 from particulares_worker.access where client_id = work.client_id for update;
    delete from particulares_worker.sessions where actor = work.client_id and staff_job is null;
    if action = 'revoke' then
      delete from particulares_worker.access where client_id = work.client_id;
      return 'true'::jsonb;
    end if;
    select * into g from particulares_worker.gallery where job_id = job;
    if not found or g.state->>'included' is null or password is null then return null; end if;
    insert into particulares_worker.access values (work.client_id,args->>'username',
      extensions.crypt(password,extensions.gen_salt('bf',10)),true,false,now() + interval '24 hours',0)
      on conflict (client_id) do update set password_hash = excluded.password_hash, temporary = true,
        used = false, expires_at = excluded.expires_at, failures = 0 returning * into a;
    return jsonb_build_object('username',a.username,'expiresAt',floor(extract(epoch from a.expires_at)*1000));
  end if;
  return null;
end;
$$;
revoke execute on function public.particulares_worker_rpc(text,jsonb) from public, anon, authenticated, service_role;
commit;
