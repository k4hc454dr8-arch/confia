-- Copie de secours de la nuit : un compte de base qui lit ce qu'il faut copier, rien d'autre, et ne peut rien modifier.
-- Il est créé SANS mot de passe (donc inutilisable) : le mot de passe se choisit à la mise en place, jamais dans ce fichier public.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'sauvegarde') then create role sauvegarde nologin; end if; end $$;
alter role sauvegarde bypassrls connection limit 3;
alter role sauvegarde set default_transaction_read_only = on;
grant usage on schema public, storage to sauvegarde;
-- Lecture des tables de l'appli, y compris les futures. Pas de lecture générale : les sessions de connexion et les clés internes
-- permettraient d'agir à la place de quelqu'un.
grant select on all tables in schema public to sauvegarde;
grant select on all sequences in schema public to sauvegarde;
alter default privileges in schema public grant select on tables to sauvegarde;
alter default privileges in schema public grant select on sequences to sauvegarde;
revoke select on public.app_config from sauvegarde;
grant select on storage.objects, storage.buckets to sauvegarde;

-- Les comptes de connexion, sans mot de passe ni code de connexion
create function public.copie_comptes(p_table text) returns setof jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if p_table = 'users' then
    return query select to_jsonb(u) || (select coalesce(jsonb_object_agg(k, ''), '{}') from jsonb_object_keys(to_jsonb(u)) k
      where k like '%token%' or k = 'encrypted_password') from auth.users u;
  elsif p_table = 'identities' then return query select to_jsonb(i) from auth.identities i;
  else raise exception 'Table refusée'; end if;
end $$;

-- Les documents (photos, justificatifs) se lisent par la fonction copie-fichier, avec un ticket valable 2 heures : pas de clé générale à confier à GitHub.
create table public.copie_ticket (seul boolean primary key default true check (seul), empreinte text not null, expire_at timestamptz not null);
alter table public.copie_ticket enable row level security;
revoke all on public.copie_ticket from anon, authenticated, sauvegarde;
create function public.copie_ouvrir() returns text language plpgsql security definer set search_path = public as $$
declare t text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  insert into copie_ticket(empreinte, expire_at) values (encode(sha256(t::bytea), 'hex'), now() + interval '2 hours')
    on conflict (seul) do update set empreinte = excluded.empreinte, expire_at = excluded.expire_at;
  return t;
end $$;
create function public.copie_ticket_ok(p_ticket text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from copie_ticket where empreinte = encode(sha256(p_ticket::bytea), 'hex') and expire_at > now()) $$;
-- « La copie de cette nuit est faite » : le ticket se ferme. Sans nouvelle depuis 36 h, la veille prévient l'administrateur.
create function public.sauvegarde_ok() returns void language sql security definer set search_path = public as $$
  delete from copie_ticket;
  insert into taches(nom, max_heures) values ('sauvegarde', 36) on conflict (nom) do update set derniere_reussite = now() $$;
revoke execute on function public.sauvegarde_ok(), public.copie_ouvrir(), public.copie_comptes(text), public.copie_ticket_ok(text) from public, anon, authenticated;
grant execute on function public.sauvegarde_ok(), public.copie_ouvrir(), public.copie_comptes(text) to sauvegarde;
grant execute on function public.copie_ticket_ok(text) to service_role;
