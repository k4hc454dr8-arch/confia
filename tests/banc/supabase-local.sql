-- Imite ce que Supabase fournit d'office, pour rejouer les vraies migrations sur une base vide et jetable.
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create role authenticator login noinherit password 'banc'; grant anon, authenticated, service_role to authenticator;
  end if; end $$;
create schema extensions; create schema auth; create schema storage; create schema cron; create schema net;
grant usage on schema public, extensions, auth, storage to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create table auth.users (
  id uuid primary key default gen_random_uuid(), email text unique, phone text,
  email_confirmed_at timestamptz, phone_confirmed_at timestamptz, banned_until timestamptz,
  last_sign_in_at timestamptz, created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid $$;
grant execute on function auth.uid() to public;

create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, created_at timestamptz default now());
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
grant all on storage.objects, storage.buckets to authenticated, service_role;

create table cron.job (jobid serial, jobname text primary key, schedule text, command text, active boolean default true);
create function cron.schedule(n text, s text, c text) returns int language sql as $$
  insert into cron.job(jobname, schedule, command) values (n, s, c)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning jobid $$;
create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname = n returning true $$;

-- Les appels sortants (notifications) sont notés au lieu de partir
create table net.appels (id serial primary key, url text, body jsonb);
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 1000)
returns bigint language sql security definer as $$ insert into net.appels(url, body) values (url, body) returning id::bigint $$;
grant usage on schema net to public;
