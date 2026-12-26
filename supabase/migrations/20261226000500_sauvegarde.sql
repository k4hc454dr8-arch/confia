-- Copie de secours de la nuit : un compte de base qui lit tout et ne peut rien modifier.
-- Il est créé SANS mot de passe (donc inutilisable) : le mot de passe se choisit à la mise en place, jamais dans ce fichier public.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'sauvegarde') then create role sauvegarde nologin; end if; end $$;
alter role sauvegarde bypassrls connection limit 3;
grant pg_read_all_data to sauvegarde;
alter role sauvegarde set default_transaction_read_only = on;
-- Seule écriture permise : « la copie de cette nuit est faite ». Sans nouvelle depuis 36 h, la veille prévient l'administrateur.
create function public.sauvegarde_ok() returns void language sql security definer set search_path = public as $$
  insert into taches(nom, max_heures) values ('sauvegarde', 36) on conflict (nom) do update set derniere_reussite = now() $$;
revoke execute on function public.sauvegarde_ok() from public, anon, authenticated;
grant execute on function public.sauvegarde_ok() to sauvegarde;
