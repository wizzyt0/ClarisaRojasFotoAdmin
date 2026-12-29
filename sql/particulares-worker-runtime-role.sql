-- Run after particulares-worker-preview.sql. This role has no password or LOGIN.
-- Provision the runtime password separately through an approved secret channel.
begin;
create role clarisa_particulares_worker nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls noreplication;
grant usage on schema public to clarisa_particulares_worker;
grant execute on function public.particulares_worker_rpc(text,jsonb) to clarisa_particulares_worker;

do $$
declare
  principal constant name := 'clarisa_particulares_worker';
begin
  if pg_has_role('authenticator', principal, 'MEMBER') then
    raise exception 'The Particulares runtime role must not be reachable through PostgREST';
  end if;
  if has_function_privilege('anon','public.particulares_worker_rpc(text,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.particulares_worker_rpc(text,jsonb)','EXECUTE')
    or has_function_privilege('service_role','public.particulares_worker_rpc(text,jsonb)','EXECUTE')
    or has_schema_privilege(principal,'particulares_worker','USAGE') then
    raise exception 'Particulares isolation checks failed';
  end if;
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public','particulares_worker') and c.relkind in ('r','p','v','m','f')
      and (has_table_privilege(principal,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        or has_any_column_privilege(principal,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
  ) then
    raise exception 'The Particulares runtime role has unexpected direct table privileges';
  end if;
end;
$$;
commit;
