-- Corrections de l'audit du 25/12/2026. Chaque bloc porte le numéro de l'erreur ; tests/erreurs.test.ts la surveille.

-- ───────────── 15. Alertes : plus rien n'échoue en silence ─────────────
create table public.alertes (
  id bigint generated always as identity primary key,
  genre text not null, ref text not null default '', message text not null,
  creee_a timestamptz not null default now(), fermee_at timestamptz
);
create unique index alertes_une_ouverte on public.alertes(genre, ref) where fermee_at is null;
alter table public.alertes enable row level security;
revoke all on public.alertes from anon, authenticated;
create trigger notify_alerte after insert on public.alertes for each row execute function public.notify_ping('alerte');

create function public.alerter(p_genre text, p_ref text, p_message text) returns void
language sql security definer set search_path = public as $$
  insert into alertes(genre, ref, message) values (p_genre, p_ref, left(p_message, 500)) on conflict do nothing $$;
create function public.alerte_finie(p_genre text, p_ref text) returns void
language sql security definer set search_path = public as $$
  update alertes set fermee_at = now() where genre = p_genre and ref = p_ref and fermee_at is null $$;
create function public.alertes_liste() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  return (select coalesce(json_agg(json_build_object('id', id, 'genre', genre, 'message', message, 'at', creee_a) order by id desc), '[]') from alertes where fermee_at is null);
end $$;
create function public.alerte_fermer(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  update alertes set fermee_at = now() where id = p_id;
end $$;

-- Chaque tâche note sa dernière vraie réussite. La veille ne dépend d'aucune fonction serveur : si le serveur tombe, elle le voit.
create table public.taches (nom text primary key, max_heures int not null, derniere_reussite timestamptz not null default now());
alter table public.taches enable row level security;
revoke all on public.taches from anon, authenticated;
insert into public.taches(nom, max_heures) values ('release-due', 1), ('payout-due', 26), ('menage', 26);
create function public.tache_ok(p_nom text) returns void
language sql security definer set search_path = public as $$ update taches set derniere_reussite = now() where nom = p_nom $$;
create function public.veille() returns void
language plpgsql security definer set search_path = public as $$
declare t taches;
begin
  for t in select * from taches loop
    if t.derniere_reussite < now() - make_interval(hours => t.max_heures) then
      perform alerter('tache_muette', t.nom, 'La tâche automatique « ' || t.nom || ' » n''a pas réussi depuis le ' || to_char(t.derniere_reussite at time zone 'Europe/Paris', 'DD/MM à HH24:MI') || '.');
    else perform alerte_finie('tache_muette', t.nom); end if;
  end loop;
end $$;
select cron.schedule('confia-veille', '37 * * * *', 'select public.veille()');
-- Le ménage était programmé à la main en production, sans trace dans le projet.
select cron.schedule('confia-menage', '41 4 * * *', $job$
  select net.http_post(
    url := 'https://bsdmkjthbebklbwfgbph.supabase.co/functions/v1/menage',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select value from public.app_config where key = 'cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 55000);
$job$);

-- ───────────── 4, 5, 15. Missions : suivi de l'argent ─────────────
alter table public.jobs add column absence_prevenu_at timestamptz,
  add column banque text check (banque in ('ouverte', 'gagnee', 'perdue'));
create index jobs_paiement_idx on public.jobs(payment_intent_id);
create trigger notify_absence after update of absence_prevenu_at on public.jobs for each row
  when (old.absence_prevenu_at is null and new.absence_prevenu_at is not null) execute function public.notify_ping('absence_alerte');
-- Les annulations d'avant ce correctif sont déjà réglées chez Stripe : ne jamais les rejouer.
update public.jobs set refund_id = coalesce(refund_id, 'avant-correctif'), transfer_id = coalesce(transfer_id, 'avant-correctif')
  where status = 'cancelled';

-- ───────────── 11. Candidatures : on peut se représenter ─────────────
alter table public.offers add column auto_refused boolean not null default false;
alter table public.offers drop constraint offers_mission_id_worker_key;
create unique index offers_une_active on public.offers(mission_id, worker) where status in ('pending', 'accepted');
-- Un membre ne touche qu'au statut d'une candidature, jamais à son prix.
revoke insert, update on public.offers from anon, authenticated;
grant insert (mission_id, worker, price_cents, message) on public.offers to authenticated;
grant update (status) on public.offers to authenticated;

create or replace function public.check_offer_slot() returns trigger
language plpgsql security definer set search_path = public as $$
declare m missions;
begin
  select * into m from missions where id = new.mission_id;
  if m.slot_start <= now() then raise exception 'Le créneau de cette mission est déjà commencé.'; end if;
  if exists (select 1 from offers where mission_id = new.mission_id and worker = new.worker and status = 'refused' and not auto_refused) then
    raise exception 'Le demandeur a déjà refusé votre candidature pour ce créneau.'; end if;
  if public.worker_busy(new.worker, m.slot_start, m.slot_end) then
    raise exception 'Vous avez déjà une mission sur ce créneau. Il faut au moins 20 minutes libres entre deux missions.';
  end if;
  return new;
end $$;

-- ───────────── 1. Accepter : jamais après le début du créneau ─────────────
create or replace function public.accept_offer(p_offer bigint) returns bigint
language plpgsql security definer set search_path = public as $$
declare o offers; m missions; j bigint;
begin
  select * into o from offers where id = p_offer for update;
  if not found or o.status <> 'pending' then raise exception 'Offre indisponible'; end if;
  select * into m from missions where id = o.mission_id for update;
  if m.requester <> auth.uid() then raise exception 'Cette mission ne vous appartient pas'; end if;
  if m.status <> 'open' then raise exception 'Mission déjà attribuée'; end if;
  if m.slot_start <= now() then raise exception 'Le créneau est déjà commencé : publiez une nouvelle demande.'; end if;
  if not public.is_verified(auth.uid()) then raise exception 'Compte non vérifié'; end if;
  perform pg_advisory_xact_lock(hashtext(o.worker::text));
  if public.worker_busy(o.worker, m.slot_start, m.slot_end) then
    raise exception 'Ce prestataire vient d''accepter une autre mission sur ce créneau. Choisissez un autre candidat.';
  end if;

  insert into jobs(mission_id, offer_id, requester, worker, validation, price_cents, fee_cents)
  values (m.id, o.id, m.requester, o.worker,
          case when public.photo_category(m.category) then 'photo' else 'code' end,
          o.price_cents, round(o.price_cents * 0.15))
  returning id into j;

  insert into job_secrets(job_id, code) values (j, lpad(((get_byte(extensions.gen_random_bytes(2),0)*256 + get_byte(extensions.gen_random_bytes(2),1)) % 10000)::text, 4, '0'));
  update offers set status = case when id = o.id then 'accepted' else 'refused' end, auto_refused = (id <> o.id)
    where mission_id = m.id and status = 'pending';
  update missions set status = 'assigned' where id = m.id;

  update offers set status = 'withdrawn'
  where worker = o.worker and status = 'pending' and id <> o.id
    and mission_id in (select id from missions
                       where slot_start < m.slot_end + interval '20 minutes'
                         and slot_end > m.slot_start - interval '20 minutes');
  return j;
end $$;

-- Remet une mission en ligne avec ses candidats. p_garder : la candidature retenue redevient aussi « en attente » (le demandeur n'a pas payé).
create function public.remettre_en_ligne(p_mission bigint, p_garder boolean) returns void
language plpgsql security definer set search_path = public as $$
declare m missions;
begin
  select * into m from missions where id = p_mission for update;
  if m.status <> 'assigned' or exists (select 1 from jobs where mission_id = p_mission and status <> 'cancelled') then return; end if;
  if m.slot_start <= now() then
    update missions set status = 'closed' where id = p_mission; return;
  end if;
  update offers set status = 'withdrawn' where mission_id = p_mission and status = 'accepted' and not p_garder;
  update missions set status = 'open' where id = p_mission;
  update offers o set status = 'pending', auto_refused = false
  where o.mission_id = p_mission and (o.status = 'accepted' or (o.status = 'refused' and o.auto_refused))
    and not public.worker_busy(o.worker, m.slot_start, m.slot_end)
    and not exists (select 1 from profiles p where p.id = o.worker and (p.excluded or p.closed_at is not null));
  update offers set status = 'withdrawn' where mission_id = p_mission and status = 'accepted';
end $$;

-- ───────────── 12. Code : cinq essais, même envoyés tous en même temps ─────────────
create function public.essayer_code(p_job bigint, p_code text, p_max int, p_marge interval, p_lat double precision, p_lng double precision) returns text
language plpgsql security definer set search_path = public as $$
declare j jobs; m missions; n int; bon boolean; dedans boolean;
begin
  select * into j from jobs where id = p_job for update;
  if j.status <> 'paid' then return 'ferme'; end if;
  select * into m from missions where id = j.mission_id;
  select count(*) into n from code_attempts where job_id = p_job;
  if n >= p_max then return 'bloque'; end if;
  bon := p_code = (select code from job_secrets where job_id = p_job);
  dedans := now() between m.slot_start - interval '1 hour' and m.slot_end + p_marge;
  insert into code_attempts(job_id, code_entered, ok, in_slot, lat, lng) values (p_job, p_code, bon, dedans, p_lat, p_lng);
  if not bon then return case when n + 1 >= p_max then 'bloque' else 'faux:' || (p_max - n - 1) end; end if;
  return case when dedans then 'bon' else 'hors_creneau' end;
end $$;

-- ───────────── 14. Cartons : ils s'effacent après 12 mois, l'administrateur peut en retirer un ─────────────
alter table public.profiles add column last_card_at timestamptz;
update public.profiles set last_card_at = now() where yellow_cards > 0;
create function public.carton_jaune(p_user uuid, p_heures int, p_rouge int) returns boolean
language plpgsql security definer set search_path = public as $$
declare n int; rouge boolean;
begin
  select case when last_card_at > now() - interval '12 months' then yellow_cards else 0 end + 1 into n from profiles where id = p_user for update;
  rouge := n >= p_rouge;
  -- remise à zéro d'abord : le retrait de points se déclenche quand le nombre augmente
  update profiles set yellow_cards = n - 1 where id = p_user and yellow_cards <> n - 1;
  update profiles set yellow_cards = n, last_card_at = now(),
    banned_until = case when rouge then 'infinity' else now() + make_interval(hours => p_heures) end,
    excluded = excluded or rouge, excluded_at = case when rouge then now() else excluded_at end where id = p_user;
  if rouge then
    update missions set status = 'cancelled' where requester = p_user and status = 'open';
    update offers set status = 'withdrawn' where worker = p_user and status = 'pending';
  end if;
  return rouge;
end $$;
create function public.carton_retirer(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  update profiles set yellow_cards = greatest(0, yellow_cards - 1), excluded = false, excluded_at = null, banned_until = null where id = p_user;
end $$;

-- ───────────── 8. Justificatif de domicile : un vrai contrôle ─────────────
alter table public.profiles_private add column address_refused boolean not null default false;
update public.profiles_private set address_refused = true where address_status = 'rejected';
create or replace function public.is_verified(uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from auth.users u
    join profiles p on p.id = u.id
    join profiles_private pp on pp.id = u.id
    where u.id = uid
      and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)
      and coalesce(pp.phone, '') ~ '^\+33[67][0-9]{8}$'
      and (pp.birthdate is null or pp.birthdate <= current_date - interval '18 years')
      and p.id_verified and not p.excluded and p.closed_at is null
      and (pp.address_status = 'ok' or (pp.address_status = 'pending' and not pp.address_refused))
  )
$$;
-- Travailler chez les gens : seulement après l'accord de l'administrateur sur le justificatif.
create or replace function public.can_work(uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_verified(uid)
    and coalesce((select payouts_enabled and address_status = 'ok' and location_consent_at is not null from profiles_private where id = uid), false)
    and coalesce((select banned_until from profiles where id = uid), now() - interval '1 second') < now()
$$;
create or replace function public.review_address(p_user uuid, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admin uniquement'; end if;
  update profiles_private set address_status = case when p_ok then 'ok' else 'rejected' end, address_refused = not p_ok where id = p_user;
  update profiles set address_ok = p_ok where id = p_user;
end $$;
create or replace function public.submit_address(p_path text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_path not like auth.uid()::text || '/%' then raise exception 'Chemin invalide'; end if;
  if not exists (select 1 from storage.objects where bucket_id = 'address-docs' and name = p_path) then
    raise exception 'Le document n''est pas arrivé, veuillez le renvoyer.'; end if;
  update profiles_private set address_doc_path = p_path, address_status = 'pending' where id = auth.uid();
  update profiles set address_ok = false where id = auth.uid();
end $$;
revoke update (address_doc_path) on public.profiles_private from authenticated;

-- ───────────── 6. Identité vérifiée = identité verrouillée ─────────────
create table public.photos_a_controler (
  user_id uuid primary key references public.profiles(id) on delete cascade, url text not null, envoyee_a timestamptz not null default now());
alter table public.photos_a_controler enable row level security;
revoke all on public.photos_a_controler from anon, authenticated;

-- Le verrou s'applique aux membres, pas au serveur ni aux fonctions d'administration (qui tournent sous un autre rôle).
create function public.verrou_profil() returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if old.id_verified and (new.first_name, new.last_initial) is distinct from (old.first_name, old.last_initial) then
    raise exception 'Votre identité est vérifiée : pour corriger votre nom, écrivez à l''équipe dans Mon Confia.'; end if;
  if new.avatar_url is distinct from old.avatar_url then
    if new.avatar_url is null or not starts_with(new.avatar_url, 'https://bsdmkjthbebklbwfgbph.supabase.co/storage/v1/object/public/avatars/' || old.id || '/') then
      raise exception 'Photo invalide.'; end if;
    if old.id_verified then
      perform photo_proposer(new.avatar_url);
      new.avatar_url := old.avatar_url;
    end if;
  end if;
  return new;
end $$;
create function public.photo_proposer(p_url text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not starts_with(p_url, 'https://bsdmkjthbebklbwfgbph.supabase.co/storage/v1/object/public/avatars/' || auth.uid() || '/') then
    raise exception 'Photo invalide.'; end if;
  insert into photos_a_controler(user_id, url) values (auth.uid(), p_url) on conflict (user_id) do update set url = excluded.url, envoyee_a = now();
end $$;
create trigger verrou_profil before update on public.profiles for each row execute function public.verrou_profil();

create function public.verrou_prive() returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if (select id_verified from profiles where id = old.id)
     and ((new.last_name, new.birthdate) is distinct from (old.last_name, old.birthdate) or (old.phone is not null and new.phone is distinct from old.phone)) then
    raise exception 'Votre identité est vérifiée : pour corriger votre nom ou votre téléphone, écrivez à l''équipe dans Mon Confia.'; end if;
  if new.postal_address is distinct from old.postal_address and old.address_status = 'ok' then new.address_status := 'pending'; end if;
  return new;
end $$;
create trigger verrou_prive before update on public.profiles_private for each row execute function public.verrou_prive();
create function public.suivre_adresse() returns trigger language plpgsql security definer set search_path = public as $$
begin update profiles set address_ok = false where id = new.id and address_ok; return new; end $$;
create trigger suivre_adresse after update on public.profiles_private for each row
  when (new.address_status <> 'ok' and old.address_status = 'ok') execute function public.suivre_adresse();

create function public.photos_liste() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  return (select coalesce(json_agg(json_build_object('id', c.user_id, 'url', c.url, 'avant', p.avatar_url, 'nom', p.first_name || ' ' || p.last_initial || '.') order by c.envoyee_a), '[]')
          from photos_a_controler c join profiles p on p.id = c.user_id);
end $$;
create function public.photo_decider(p_user uuid, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  if p_ok then update profiles set avatar_url = c.url from photos_a_controler c where c.user_id = p_user and id = p_user; end if;
  delete from photos_a_controler where user_id = p_user;
end $$;
create function public.oublier_photo() returns trigger language plpgsql security definer set search_path = public as $$
begin delete from photos_a_controler where user_id = new.id; return new; end $$;
create trigger oublier_photo after update of closed_at on public.profiles for each row when (new.closed_at is not null) execute function public.oublier_photo();
create function public.admin_corriger(p_user uuid, p_first text, p_last text, p_phone text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  if char_length(trim(p_first)) < 2 or char_length(trim(p_last)) < 2 then raise exception 'Nom et prénom obligatoires.'; end if;
  update profiles set first_name = trim(p_first), last_initial = upper(left(trim(p_last), 1)) where id = p_user;
  update profiles_private set last_name = trim(p_last), phone = p_phone where id = p_user;
exception when unique_violation then raise exception 'Ce numéro est déjà utilisé par un autre compte.';
  when check_violation then raise exception 'Numéro de mobile français obligatoire (+336… ou +337…).';
end $$;

-- ───────────── 7. Mineurs ─────────────
alter table public.signups drop constraint signups_status_check;
alter table public.signups add constraint signups_status_check check (status in ('identity', 'identity_ok', 'duplicate', 'minor', 'done'));

-- ───────────── 9. Consignes d'un proche ─────────────
create or replace function public.proche_apercu(p_mission bigint)
returns table (first_name text, relation text, notes text, demandeur text)
language sql stable security definer set search_path = public as $$
  select p.first_name, p.relation, p.notes, d.first_name
  from missions m join proches p on p.id = m.proche_id join profiles d on d.id = m.requester
  where m.id = p_mission and (
    m.requester = auth.uid()
    or exists (select 1 from jobs j where j.mission_id = m.id and j.worker = auth.uid() and j.status in ('awaiting_payment', 'paid', 'in_review', 'disputed'))
    or (m.status = 'open' and m.slot_start > now() and public.can_work()
        and (m.wanted_worker is null or m.wanted_until is null or m.wanted_until < now() or m.wanted_worker = auth.uid())))
$$;

-- ───────────── Qui peut appeler quoi ─────────────
revoke execute on function public.alerter(text, text, text), public.alerte_finie(text, text), public.tache_ok(text), public.veille(),
  public.remettre_en_ligne(bigint, boolean), public.essayer_code(bigint, text, int, interval, double precision, double precision),
  public.carton_jaune(uuid, int, int), public.verrou_profil(), public.verrou_prive(), public.suivre_adresse(), public.oublier_photo() from public, anon, authenticated;
grant execute on function public.alerter(text, text, text), public.alerte_finie(text, text), public.tache_ok(text),
  public.remettre_en_ligne(bigint, boolean), public.essayer_code(bigint, text, int, interval, double precision, double precision),
  public.carton_jaune(uuid, int, int) to service_role;
revoke execute on function public.alertes_liste(), public.alerte_fermer(bigint), public.carton_retirer(uuid), public.photos_liste(),
  public.photo_decider(uuid, boolean), public.photo_proposer(text), public.admin_corriger(uuid, text, text, text) from public, anon;
grant execute on function public.alertes_liste(), public.alerte_fermer(bigint), public.carton_retirer(uuid), public.photos_liste(),
  public.photo_decider(uuid, boolean), public.photo_proposer(text), public.admin_corriger(uuid, text, text, text) to authenticated;
