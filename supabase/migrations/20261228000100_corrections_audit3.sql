-- Troisième audit (28/12/2026) : données gardées, textes piégés, limites. Un test par erreur : tests/audit3.test.ts

-- ───────────── 1. Fermer un compte efface aussi son inscription ─────────────
-- La fiche d'inscription répète nom, email, téléphone et naissance : elle restait après la fermeture.
-- Placé sur la fermeture elle-même : vaut aussi quand une copie de secours est restaurée.
create function public.oublier_inscription() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from signups s where s.user_id = new.id
    or lower(s.email) = (select lower(u.email) from auth.users u where u.id = new.id)
    or s.phone = (select pp.phone from profiles_private pp where pp.id = new.id);
  return new;
end $$;
create trigger oublier_inscription after update of closed_at on public.profiles
  for each row when (new.closed_at is not null and old.closed_at is null) execute function public.oublier_inscription();
delete from public.signups s using public.profiles p where p.id = s.user_id and p.closed_at is not null;

-- ───────────── 2. Fichiers que plus rien n'utilise ─────────────
-- Justificatif remplacé ou jamais envoyé jusqu'au bout, et tout fichier resté après une fermeture.
-- Le ménage de la nuit les efface. Un jour d'attente : un envoi en cours n'est jamais touché.
create function public.fichiers_a_effacer() returns table (bucket text, nom text)
language sql stable security definer set search_path = public as $$
  select o.bucket_id::text, o.name::text from storage.objects o
  where o.created_at < now() - interval '1 day' and (
    (o.bucket_id = 'address-docs' and not exists (select 1 from profiles_private pp where pp.address_doc_path = o.name))
    or (o.bucket_id = 'avatars' and exists (select 1 from profiles p where p.id::text = split_part(o.name, '/', 1) and p.closed_at is not null)))
  order by o.created_at limit 500 $$;

-- ───────────── 3. Noms, villes et adresses : pas de code, pas de texte géant ─────────────
alter table public.profiles
  add constraint nom_raisonnable check (char_length(first_name) <= 80 and char_length(last_initial) <= 3 and last_initial !~ '[<>&"]');
alter table public.profiles_private
  add constraint prive_raisonnable check (char_length(last_name) <= 80 and char_length(postal_address) <= 300 and char_length(birth_city) <= 80 and char_length(birth_country) <= 80);
alter table public.missions add constraint ville_raisonnable check (char_length(city) <= 80);
alter table public.mission_private add constraint adresse_raisonnable check (char_length(address) <= 300);

-- ───────────── 4. Signalements : 10 par personne et par 24 h ─────────────
create or replace function public.member_report(p_kind text, p_ref text, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); o uuid; x text;
begin
  if me is null then raise exception 'Veuillez vous connecter.'; end if;
  if p_kind in ('chat', 'dm') and coalesce(p_ref, '') !~ '^\d{1,18}$' then raise exception 'Signalement impossible.'; end if;
  if char_length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Dites-nous pourquoi vous signalez.'; end if;
  if p_kind = 'chat' then select author, body into o, x from chat_messages where id = p_ref::bigint;
  elsif p_kind = 'dm' then select sender, body into o, x from dms where id = p_ref::bigint and receiver = me;
  elsif p_kind = 'membre' then o := c_uid(p_ref);
  end if;
  if o is null or o = me then raise exception 'Signalement impossible.'; end if;
  -- une demande à la fois par personne : cent envois au même instant ne passent pas la limite
  perform pg_advisory_xact_lock(hashtext('signalement' || me));
  if exists (select 1 from reports where reporter = me and kind = p_kind and ref = p_ref) then return; end if;
  if (select count(*) from reports where reporter = me and created_at > now() - interval '24 hours') >= 10 then
    raise exception 'Vous avez déjà envoyé 10 signalements aujourd''hui. En cas d''urgence, écrivez à l''équipe dans Mon Confia.'; end if;
  insert into reports(reporter, target, kind, ref, excerpt, reason) values (me, o, p_kind, p_ref, x, left(trim(p_reason), 300)) on conflict do nothing;
  -- trois personnes différentes : le message est caché en attendant la modération
  if p_kind = 'chat' and (select count(*) from reports where kind = 'chat' and ref = p_ref) >= 3 then update chat_messages set hidden = true where id = p_ref::bigint; end if;
end $$;

-- ───────────── 5. Mon Confia : une urgence prévient tout de suite, puis au plus toutes les 10 minutes ─────────────
-- Tous les messages arrivent et restent marqués « grave ». Seul le nombre d'emails à l'équipe est limité.
do $$
declare s text := pg_get_functiondef('public.team_send(text,text)'::regprocedure); a text;
begin
  a := $r$  ring := danger or viol or not exists ($r$;
  if position(a in s) = 0 then raise exception 'team_send a changé : reprendre cette correction à la main'; end if;
  s := replace(s, a, $r$  ring := ((danger or viol) and not (exists (select 1 from team_threads where member = me and waiting and urgent)
      and exists (select 1 from team_msgs where member = me and kind = 'membre' and mail and created_at > now() - interval '10 minutes')))
    or not exists ($r$);
  a := $r$  -- pas de limite de messages, seulement une protection contre les robots
$r$;
  if position(a in s) = 0 then raise exception 'team_send a changé : reprendre cette correction à la main'; end if;
  s := replace(s, a, a || $r$  perform pg_advisory_xact_lock(hashtext('mon_confia' || me));
$r$);
  execute s;
end $$;

revoke execute on function public.oublier_inscription(), public.fichiers_a_effacer() from public, anon, authenticated;
grant execute on function public.fichiers_a_effacer() to service_role;
