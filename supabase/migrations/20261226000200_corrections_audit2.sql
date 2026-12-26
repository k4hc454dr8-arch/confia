-- Corrections du deuxième audit (26/12/2026) : mauvaise foi, sécurité des personnes, abus.
-- Chaque bloc porte le numéro du test qui le surveille dans tests/abus.test.ts.

-- ───────────── Colonnes ─────────────
alter table public.jobs
  add column decision text check (decision in ('release', 'refund', 'split')), add column decision_at timestamptz,
  add column absence_signalee_at timestamptz;
alter table public.offers add column retiree_par bigint;
alter table public.profiles_private add column paiement_bloque boolean not null default false, add column address_checked_at timestamptz;
update public.profiles_private set address_checked_at = now() where address_status = 'ok';
alter table public.closed_identities add column carton_jusqu timestamptz;
alter table public.signups add column ip_hash text, add column essais int not null default 1;
create index signups_ip_idx on public.signups(ip_hash, created_at);
create table public.decisions_admin (
  id bigint generated always as identity primary key, admin uuid, cible uuid not null references public.profiles(id) on delete cascade,
  action text not null, motif text, faite_a timestamptz not null default now());
create index decisions_admin_cible on public.decisions_admin(cible);
alter table public.decisions_admin enable row level security;
revoke all on public.decisions_admin from anon, authenticated;

-- ───────────── Suivi en direct : ces deux fonctions n'existaient qu'en ligne, pas dans le projet ─────────────
create or replace function public.push_location(p_job bigint, p_lat double precision, p_lng double precision, p_acc real default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare j jobs; m missions;
begin
  select * into j from jobs where id = p_job;
  if not found or j.worker is distinct from auth.uid() then raise exception 'Non autorisé'; end if;
  if j.status <> 'paid' or j.ended_at is not null then return false; end if;
  select * into m from missions where id = j.mission_id;
  if now() < m.slot_start - interval '10 minutes' or now() > m.slot_end + interval '2 hours' then return false; end if;
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then return true; end if;
  insert into job_locations(job_id, lat, lng, accuracy, updated_at) values (p_job, p_lat, p_lng, p_acc, now())
  on conflict (job_id) do update set lat = excluded.lat, lng = excluded.lng, accuracy = excluded.accuracy, updated_at = now();
  return true;
end $$;
create or replace function public.clear_location() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.ended_at is not null or new.status <> 'paid' then delete from job_locations where job_id = new.id; end if;
  return new;
end $$;
drop trigger if exists clear_location on public.jobs;
create trigger clear_location after update on public.jobs for each row execute function public.clear_location();

-- ───────────── 09, 20. L'argent : une seule décision par mission, qui se termine toujours ─────────────
-- Réserve la décision avant de toucher à Stripe. Une mission partagée à moitié ne peut plus être payée en entier.
create function public.decider(p_job bigint, p_decision text, p_etats text[]) returns text
language plpgsql security definer set search_path = public as $$
declare j jobs;
begin
  select * into j from jobs where id = p_job for update;
  if not found or not (j.status = any(p_etats)) or j.status not in ('paid', 'in_review', 'disputed') then return 'etat'; end if;
  if j.banque = 'ouverte' then return 'banque'; end if;
  if j.decision is not null and j.decision <> p_decision then return 'autre'; end if;
  update jobs set decision = p_decision, decision_at = now() where id = p_job;
  return 'ok';
end $$;
create function public.decision_annulee(p_job bigint, p_decision text) returns void
language sql security definer set search_path = public as $$
  update jobs set decision = null, decision_at = null where id = p_job and decision = p_decision and status in ('paid', 'in_review', 'disputed') $$;
-- Tout ce qui suit un mouvement d'argent, d'un seul bloc : mission, compteur et litige.
create function public.cloturer(p_job bigint, p_status text, p_refund text, p_transfer text) returns boolean
language plpgsql security definer set search_path = public as $$
declare j jobs;
begin
  update jobs set status = p_status, closed_at = now(), refund_id = coalesce(p_refund, refund_id), transfer_id = coalesce(p_transfer, transfer_id)
    where id = p_job and status in ('paid', 'in_review', 'disputed') returning * into j;
  if not found then return false; end if;
  update missions set status = 'closed' where id = j.mission_id;
  if p_status = 'released' then update profiles set missions_done = coalesce(missions_done, 0) + 1 where id = j.worker; end if;
  update disputes set status = case p_status when 'released' then 'pay_worker' when 'split' then 'split' else 'refund' end, decided_at = coalesce(decided_at, now())
    where job_id = p_job and status = 'open';
  return true;
end $$;
create function public.ouvrir_litige(p_job bigint, p_reason text, p_by uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update jobs set status = 'disputed' where id = p_job and status in ('paid', 'in_review') and decision is null;
  if not found then return false; end if;
  insert into disputes(job_id, reason, opened_by) values (p_job, p_reason, p_by);
  return true;
end $$;

-- ───────────── 10. Coordonnées et liens interdits dans les textes publics ─────────────
create function public.contient_contact(t text) returns boolean language sql immutable set search_path = public as $$
  select coalesce(t ~* '(https?://|www\.|\m[[:alnum:]-]+\.(com|fr|net|org|io|me|gg|ru|xyz)\M|[[:alnum:]._-]+@[[:alnum:]-]+)'
    or t ~ '(\+33|0033|\m0)[\s.\-]*[1-9]([\s.\-]*\d){8}(?!\d)' or t ~ '\m0[67](/\d\d){4}(?!\d)', false) $$;

-- ───────────── 11. Contestation bancaire : plus de nouvelle demande tant qu'elle n'est pas réglée ─────────────
create function public.compte_peut_demander(p_user uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if (select paiement_bloque from profiles_private where id = p_user) then
    raise exception 'Un de vos paiements a été contesté auprès de votre banque : vous ne pouvez plus faire de demande. Écrivez à l''équipe dans Mon Confia.'; end if;
end $$;
create function public.paiement_debloquer(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  update profiles_private set paiement_bloque = false where id = p_user;
  insert into decisions_admin(admin, cible, action) values (auth.uid(), p_user, 'debloquer_paiement');
end $$;

-- ───────────── 16, 18, 21. Publier une demande ─────────────
create function public.mission_autorisee(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform compte_peut_demander(p_user);
  perform pg_advisory_xact_lock(hashtext('publier' || p_user)); -- plusieurs envois en même temps comptent aussi
  if (select count(*) from missions where requester = p_user and created_at > now() - interval '24 hours') >= 10 then
    raise exception 'Vous avez déjà publié 10 demandes aujourd''hui. Réessayez demain.'; end if;
  if (select count(*) from missions where requester = p_user and status = 'open') >= 20 then
    raise exception 'Vous avez déjà 20 demandes ouvertes. Annulez-en une avant d''en publier une autre.'; end if;
end $$;
-- S'applique aux membres, pas au serveur ni aux fonctions de la base (qui tournent sous un autre rôle).
create function public.garde_mission() returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    new.created_at := now(); new.status := 'open'; new.photos := '{}'; new.wanted_answer := null;
    if new.slot_start <= now() then raise exception 'Le créneau doit être dans le futur.'; end if;
    if new.slot_end > new.slot_start + interval '31 days' then raise exception 'Le créneau est trop long.'; end if;
    perform mission_autorisee(new.requester);
  else
    new.created_at := old.created_at; new.photos := old.photos; new.wanted_answer := old.wanted_answer;
    if new.slot_start is distinct from old.slot_start and new.slot_start <= now() then raise exception 'Le créneau doit être dans le futur.'; end if;
    if new.proche_id is distinct from old.proche_id and exists (select 1 from offers o where o.mission_id = old.id and o.status in ('pending', 'accepted')) then
      raise exception 'Des personnes ont déjà postulé : annulez cette demande et republiez-la si vous voulez la modifier.'; end if;
  end if;
  if char_length(new.city) > 60 then raise exception 'Nom de ville trop long.'; end if;
  if new.status = 'open' and contient_contact(concat_ws(' ', new.title, new.description, new.city)) then
    raise exception 'Pas de numéro de téléphone, d''email ni de lien dans une demande. L''intervenant choisi aura l''adresse après le paiement.'; end if;
  return new;
end $$;
create trigger garde_mission before insert or update on public.missions for each row execute function public.garde_mission();
-- L'appli n'envoie pas de photo d'annonce : personne n'a besoin d'écrire dans ce dossier public.
drop policy "photos annonces écriture" on storage.objects;

-- Une demande annulée ou expirée rend leur liberté à ses candidats.
create function public.fermer_candidatures() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update offers set status = 'refused', auto_refused = true where mission_id = new.id and status = 'pending';
  return new;
end $$;
create trigger fermer_candidatures after update of status on public.missions for each row
  when (new.status in ('cancelled', 'closed') and old.status is distinct from new.status) execute function public.fermer_candidatures();
create function public.fermer_perimees() returns void
language sql security definer set search_path = public as $$
  update missions m set status = 'closed' where status = 'open' and slot_start <= now() $$;
select cron.schedule('confia-perimees', '*/15 * * * *', 'select public.fermer_perimees()');
update public.offers o set status = 'withdrawn' from public.missions m where m.id = o.mission_id and o.status = 'pending' and m.status in ('cancelled', 'closed');

-- ───────────── 13. Candidatures : pas de harcèlement ─────────────
create or replace function public.check_offer_slot() returns trigger
language plpgsql security definer set search_path = public as $$
declare m missions;
begin
  select * into m from missions where id = new.mission_id;
  if m.slot_start <= now() then raise exception 'Le créneau de cette mission est déjà commencé.'; end if;
  if contient_contact(new.message) then raise exception 'Pas de numéro de téléphone, d''email ni de lien dans une candidature.'; end if;
  if exists (select 1 from offers where mission_id = new.mission_id and worker = new.worker and status = 'refused' and not auto_refused) then
    raise exception 'Le demandeur a déjà refusé votre candidature pour ce créneau.'; end if;
  if (select count(*) from offers where mission_id = new.mission_id and worker = new.worker) >= 3 then
    raise exception 'Vous avez déjà postulé 3 fois à cette mission.'; end if;
  if (select count(*) from offers where worker = new.worker and created_at > now() - interval '24 hours') >= 40 then
    raise exception 'Vous avez envoyé beaucoup de candidatures aujourd''hui. Réessayez demain.'; end if;
  if public.worker_busy(new.worker, m.slot_start, m.slot_end) then
    raise exception 'Vous avez déjà une mission sur ce créneau. Il faut au moins 20 minutes libres entre deux missions.';
  end if;
  return new;
end $$;

-- ───────────── 12, 15, 16. Accepter ─────────────
create or replace function public.accept_offer(p_offer bigint) returns bigint
language plpgsql security definer set search_path = public as $$
declare o offers; m missions; j bigint;
begin
  select * into o from offers where id = p_offer for update;
  if not found or o.status <> 'pending' then raise exception 'Offre indisponible'; end if;
  select * into m from missions where id = o.mission_id for update;
  if m.requester is distinct from auth.uid() then raise exception 'Cette mission ne vous appartient pas'; end if;
  if m.status <> 'open' then raise exception 'Mission déjà attribuée'; end if;
  if m.slot_start <= now() then raise exception 'Le créneau est déjà commencé : publiez une nouvelle demande.'; end if;
  if not public.is_verified(auth.uid()) then raise exception 'Compte non vérifié'; end if;
  perform compte_peut_demander(m.requester);
  if not exists (select 1 from mission_private where mission_id = m.id and char_length(trim(address)) >= 5) then
    raise exception 'Il manque l''adresse de la mission. Touchez « Corriger l''adresse » avant d''accepter.'; end if;
  if (select count(*) from jobs where requester = m.requester and status = 'cancelled' and paid_at is null and created_at > now() - interval '30 days'
        and (cancel_reason = 'non_paye' or cancelled_by = m.requester)) >= 3 then
    raise exception 'Vous avez accepté 3 personnes sans payer ce mois-ci. Écrivez à l''équipe dans Mon Confia pour continuer.'; end if;
  perform pg_advisory_xact_lock(hashtext(o.worker::text));
  if not public.can_work(o.worker) then raise exception 'Ce candidat ne peut pas intervenir en ce moment. Choisissez-en un autre.'; end if;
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

  update offers set status = 'withdrawn', retiree_par = j
  where worker = o.worker and status = 'pending' and id <> o.id
    and mission_id in (select id from missions
                       where slot_start < m.slot_end + interval '20 minutes'
                         and slot_end > m.slot_start - interval '20 minutes');
  return j;
end $$;
-- Mission jamais payée ou annulée : les candidatures que l'intervenant avait perdues à cause d'elle reviennent.
create function public.rendre_candidatures() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update offers o set status = 'pending', retiree_par = null from missions m
  where o.retiree_par = new.id and o.status = 'withdrawn' and m.id = o.mission_id and m.status = 'open' and m.slot_start > now()
    and public.can_work(o.worker) and not public.worker_busy(o.worker, m.slot_start, m.slot_end)
    and not exists (select 1 from offers x where x.mission_id = o.mission_id and x.worker = o.worker and x.status in ('pending', 'accepted'))
    and o.id = (select max(x.id) from offers x where x.mission_id = o.mission_id and x.worker = o.worker);
  return new;
end $$;
create trigger rendre_candidatures after update of status on public.jobs for each row
  when (new.status = 'cancelled' and old.status is distinct from new.status) execute function public.rendre_candidatures();

create or replace function public.remettre_en_ligne(p_mission bigint, p_garder boolean) returns void
language plpgsql security definer set search_path = public as $$
declare m missions;
begin
  select * into m from missions where id = p_mission for update;
  if m.status <> 'assigned' or exists (select 1 from jobs where mission_id = p_mission and status <> 'cancelled') then return; end if;
  if m.slot_start <= now() then
    update missions set status = 'closed' where id = p_mission; return;
  end if;
  -- deux acceptations jamais payées : la demande n'est pas sérieuse, elle s'arrête
  if p_garder and (select count(*) from jobs where mission_id = p_mission and cancel_reason = 'non_paye') >= 2 then
    update offers set status = 'withdrawn' where mission_id = p_mission and status = 'accepted';
    update missions set status = 'cancelled' where id = p_mission; return;
  end if;
  update offers set status = 'withdrawn' where mission_id = p_mission and status = 'accepted' and not p_garder;
  update missions set status = 'open' where id = p_mission;
  -- seulement la dernière candidature de chacun : quelqu'un qui a postulé deux fois ne revient qu'une fois
  update offers o set status = 'pending', auto_refused = false
  where o.mission_id = p_mission and (o.status = 'accepted' or (o.status = 'refused' and o.auto_refused))
    and o.id = (select max(x.id) from offers x where x.mission_id = p_mission and x.worker = o.worker)
    and public.can_work(o.worker) and not public.worker_busy(o.worker, m.slot_start, m.slot_end);
  update offers set status = 'withdrawn' where mission_id = p_mission and status = 'accepted';
end $$;

-- ───────────── 01, 02. Exclure quelqu'un, et protéger les autres tout de suite ─────────────
-- Les missions pas encore commencées sont annulées ; release-due rembourse dans les 15 minutes (refund_id est vide).
create function public.retirer_des_missions(p_user uuid, p_motif_intervenant text, p_motif_demandeur text) returns int
language plpgsql security definer set search_path = public as $$
declare j jobs; n int := 0;
begin
  for j in select * from jobs where (worker = p_user or (requester = p_user and p_motif_demandeur is not null)) and status in ('awaiting_payment', 'paid')
      and started_at is null and before_path is null and decision is null for update loop
    update jobs set status = 'cancelled', cancel_reason = case when j.worker = p_user then p_motif_intervenant else p_motif_demandeur end,
      cancel_fee_cents = 0, closed_at = now() where id = j.id;
    if j.worker = p_user then perform remettre_en_ligne(j.mission_id, false);
    else update missions set status = 'cancelled' where id = j.mission_id; end if;
    n := n + 1;
  end loop;
  return n;
end $$;
create or replace function public.carton_jaune(p_user uuid, p_heures int, p_rouge int) returns boolean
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
    perform retirer_des_missions(p_user, 'intervenant_exclu', 'demandeur_exclu');
  end if;
  return rouge;
end $$;
create function public.carton_donner(p_user uuid, p_motif text) returns boolean
language plpgsql security definer set search_path = public as $$
declare rouge boolean;
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  if char_length(trim(coalesce(p_motif, ''))) < 5 then raise exception 'Écrivez la raison en quelques mots.'; end if;
  if (select is_admin from profiles where id = p_user) then raise exception 'Impossible pour un administrateur.'; end if;
  rouge := carton_jaune(p_user, 48, 2);
  insert into decisions_admin(admin, cible, action, motif) values (auth.uid(), p_user, 'carton', left(trim(p_motif), 500));
  perform notify_call(jsonb_build_object('type', case when rouge then 'exclusion' else 'carton' end, 'id', p_user, 'motif', left(trim(p_motif), 500)));
  return rouge;
end $$;
create function public.compte_exclure(p_user uuid, p_motif text) returns void
language plpgsql security definer set search_path = public as $$
declare j record;
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  if char_length(trim(coalesce(p_motif, ''))) < 5 then raise exception 'Écrivez la raison en quelques mots.'; end if;
  if (select is_admin from profiles where id = p_user) then raise exception 'Impossible d''exclure un administrateur.'; end if;
  update profiles set excluded = true, excluded_at = now(), banned_until = 'infinity' where id = p_user and closed_at is null and not excluded;
  if not found then raise exception 'Ce compte est déjà exclu ou fermé.'; end if;
  update missions set status = 'cancelled' where requester = p_user and status = 'open';
  update offers set status = 'withdrawn' where worker = p_user and status = 'pending';
  perform retirer_des_missions(p_user, 'intervenant_exclu', 'demandeur_exclu');
  -- missions déjà commencées ou finies mais pas encore payées : rien ne part sans une décision de l'équipe
  for j in select id from jobs where (worker = p_user or requester = p_user) and status in ('paid', 'in_review') loop
    perform ouvrir_litige(j.id, 'Un des deux comptes vient d''être exclu par l''équipe Confia. L''argent reste bloqué.', null);
  end loop;
  insert into decisions_admin(admin, cible, action, motif) values (auth.uid(), p_user, 'exclure', left(trim(p_motif), 500));
  perform notify_call(jsonb_build_object('type', 'exclusion', 'id', p_user, 'motif', left(trim(p_motif), 500)));
end $$;
create or replace function public.carton_retirer(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  -- rouvrir un compte exclu à la main n'efface pas un carton mérité
  update profiles set yellow_cards = case when excluded and yellow_cards < 2 then yellow_cards else greatest(0, yellow_cards - 1) end,
    excluded = false, excluded_at = null, banned_until = null where id = p_user;
  insert into decisions_admin(admin, cible, action) values (auth.uid(), p_user, 'retirer_carton');
end $$;
-- ───────────── 12. Justificatif refusé : plus de candidature en attente, plus de mission à venir ─────────────
create or replace function public.review_address(p_user uuid, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admin uniquement'; end if;
  update profiles_private set address_status = case when p_ok then 'ok' else 'rejected' end, address_refused = not p_ok,
    address_checked_at = now() where id = p_user;
  update profiles set address_ok = p_ok where id = p_user;
  if not p_ok then
    update offers set status = 'withdrawn' where worker = p_user and status = 'pending';
    perform retirer_des_missions(p_user, 'justificatif_refuse', null);
  end if;
end $$;

-- ───────────── 03. L'adresse n'est visible que le temps de la mission, jamais par un exclu ─────────────
create function public.adresse_lisible(p_mission bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from jobs j join profiles p on p.id = j.worker
    where j.mission_id = p_mission and j.worker = auth.uid() and j.status in ('paid', 'in_review') and not p.excluded) $$;
drop policy "adresse visible" on public.mission_private;
create policy "adresse visible" on public.mission_private for select to authenticated using (
  (select public.is_admin())
  or exists (select 1 from public.missions m where m.id = mission_id and m.requester = (select auth.uid()))
  or public.adresse_lisible(mission_id));
create or replace function public.proche_of_job(p_job bigint)
returns table (first_name text, last_name text, relation text, phone text, notes text, demandeur text)
language sql stable security definer set search_path = public as $$
  select p.first_name, p.last_name, p.relation, p.phone, p.notes, d.first_name
  from jobs j join missions m on m.id = j.mission_id
  join proches p on p.id = m.proche_id join profiles d on d.id = j.requester
  where j.id = p_job and ((j.worker = auth.uid() and adresse_lisible(j.mission_id))
    or ((j.requester = auth.uid() or is_admin()) and j.status in ('paid', 'in_review', 'disputed', 'released')))
$$;
create or replace function public.proche_apercu(p_mission bigint)
returns table (first_name text, relation text, notes text, demandeur text)
language sql stable security definer set search_path = public as $$
  select p.first_name, p.relation, p.notes, d.first_name
  from missions m join proches p on p.id = m.proche_id join profiles d on d.id = m.requester
  where m.id = p_mission and (
    m.requester = auth.uid()
    or exists (select 1 from jobs j where j.mission_id = m.id and j.worker = auth.uid() and j.status in ('awaiting_payment', 'paid', 'in_review'))
    or (m.status = 'open' and m.slot_start > now() and public.can_work()
        and (m.wanted_worker is null or m.wanted_until is null or m.wanted_until < now() or m.wanted_worker = auth.uid())))
$$;

-- ───────────── 16. Corriger une adresse, sans pouvoir envoyer l'intervenant à l'autre bout du pays ─────────────
create function public.distance_m(a_lat double precision, a_lng double precision, b_lat double precision, b_lng double precision) returns double precision
language sql immutable set search_path = public as $$
  select 12742000 * asin(least(1, sqrt(power(sin(radians(b_lat - a_lat) / 2), 2) + cos(radians(a_lat)) * cos(radians(b_lat)) * power(sin(radians(b_lng - a_lng) / 2), 2)))) $$;
create function public.corriger_adresse(p_mission bigint, p_address text, p_lat double precision, p_lng double precision) returns void
language plpgsql security definer set search_path = public as $$
declare m missions; j jobs; v mission_private; t text := trim(coalesce(p_address, ''));
begin
  select * into m from missions where id = p_mission for update;
  if not found or m.requester is distinct from auth.uid() then raise exception 'Cette mission ne vous appartient pas'; end if;
  if m.status not in ('open', 'assigned') then raise exception 'Cette mission est terminée.'; end if;
  if char_length(t) not between 5 and 200 then raise exception 'Écrivez l''adresse complète.'; end if;
  select * into j from jobs where mission_id = p_mission and status <> 'cancelled' for update;
  if j.id is not null and (j.status not in ('awaiting_payment', 'paid') or j.started_at is not null or j.before_path is not null) then
    raise exception 'La mission a commencé : l''adresse ne peut plus changer.'; end if;
  select * into v from mission_private where mission_id = p_mission;
  if j.status = 'paid' and v.lat is not null then
    if p_lat is null or p_lng is null then raise exception 'Adresse introuvable sur la carte. Vérifiez le numéro, la rue et la ville.'; end if;
    if distance_m(v.lat, v.lng, p_lat, p_lng) > 10000 then raise exception 'La nouvelle adresse est à plus de 10 km. Annulez la mission et publiez-en une autre.'; end if;
  end if;
  insert into mission_private(mission_id, address, lat, lng) values (p_mission, t, p_lat, p_lng)
    on conflict (mission_id) do update set address = excluded.address, lat = excluded.lat, lng = excluded.lng;
  if j.status = 'paid' and t is distinct from v.address then perform notify_call(jsonb_build_object('type', 'adresse_corrigee', 'id', j.id)); end if;
end $$;

-- ───────────── 04. Ce qu'on voit sans compte, et ce que les membres voient des autres ─────────────
create function public.mission_concerne(p_mission bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from jobs where mission_id = p_mission and worker = auth.uid())
      or exists (select 1 from offers where mission_id = p_mission and worker = auth.uid()) $$;
drop policy "missions lisibles" on public.missions;
-- Une maison vide ne se montre pas à n'importe qui : seulement aux intervenants contrôlés.
create policy "missions visiteur" on public.missions for select to anon using (
  status = 'open' and category <> 'absence' and (wanted_worker is null or wanted_until is null or wanted_until < now()));
create policy "missions membre" on public.missions for select to authenticated using (
  requester = (select auth.uid())
  or (status = 'open' and (wanted_worker is null or wanted_until is null or wanted_until < now() or wanted_worker = (select auth.uid()))
      and (category <> 'absence' or (select public.can_work())))
  or (status <> 'open' and (select public.is_admin()))
  or public.mission_concerne(id));
create or replace function public.c_mission(m bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', id, 'title', title, 'price', price_cents, 'city', city, 'open', status = 'open' and slot_end > now()) from missions
  where id = m and status = 'open' and category <> 'absence' and (wanted_worker is null or wanted_until is null or wanted_until < now()) $$;

create function public.demandeur_visible(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from missions where requester = p_user and status = 'open' and category <> 'absence'
    and (wanted_worker is null or wanted_until is null or wanted_until < now())) $$;
drop policy "profils lisibles" on public.profiles;
create policy "profils visiteur" on public.profiles for select to anon using (public.demandeur_visible(id));
create policy "profils membre" on public.profiles for select to authenticated using (true);
-- Son propre profil en entier ; celui des autres sans les cartons ni les exclusions (droits retirés dans la migration suivante).
create function public.mon_profil() returns setof public.profiles
language sql stable security definer set search_path = public as $$ select * from profiles where id = auth.uid() $$;

-- Ces questions ne concernent que soi-même (ou l'administrateur).
create or replace function public.is_admin(uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from profiles where id = uid and uid = auth.uid()), false) $$;
create or replace function public.close_blockers(uid uuid default auth.uid()) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when auth.uid() is null or uid = auth.uid() then jsonb_build_object(
    'demandes', (select count(*) from missions where requester = uid and (status = 'assigned' or (status = 'open' and slot_start > now()))),
    'candidatures', (select count(*) from offers o join missions m on m.id = o.mission_id where o.worker = uid and o.status = 'pending' and m.status = 'open' and m.slot_start > now()),
    'missions', (select count(*) from jobs where (requester = uid or worker = uid)
                   and status in ('awaiting_payment','paid','in_review','disputed')),
    'admin', (select coalesce(is_admin, false) from profiles where id = uid)) end
$$;
create or replace function public.nb_proches(uid uuid default auth.uid()) returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::int from proches where owner = uid and (auth.uid() is null or uid = auth.uid()) $$;
create or replace function public.deja_intervenu(p_worker uuid, p_requester uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from jobs j where j.worker = p_worker and j.requester = p_requester and j.status = 'released'
    and (auth.uid() is null or auth.uid() in (p_worker, p_requester))) $$;

-- ───────────── 14. Carton puis fermeture : la même sanction qu'en restant, pas une exclusion à vie ─────────────
create or replace function public.block_closed_identity() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.identity_hash is not null and exists (select 1 from public.closed_identities c where c.identity_hash = new.identity_hash
      and (c.excluded or c.carton_jusqu > now())) then
    new.identity_hash := null;
    if tg_table_name = 'signups' then new.status := 'duplicate';
    else new.identity_status := 'duplicate';
    end if;
  end if;
  return new;
end $$;
create function public.identite_bloquee(p_hash text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from closed_identities where identity_hash = p_hash and (excluded or carton_jusqu > now())) $$;
create or replace function public.close_account_do(uid uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare enc jsonb; p profiles%rowtype; pp profiles_private%rowtype; fichiers jsonb;
begin
  select * into p from profiles where id = uid for update;
  if not found then raise exception 'compte introuvable'; end if;
  if p.closed_at is not null then raise exception 'compte déjà fermé'; end if;
  if coalesce(p.is_admin, false) then raise exception 'un compte administrateur ne peut pas être fermé ici'; end if;

  enc := close_blockers(uid);
  if (enc->>'demandes')::int > 0 or (enc->>'candidatures')::int > 0 or (enc->>'missions')::int > 0 then
    raise exception 'en cours: %', enc;
  end if;
  update missions set status = 'closed' where requester = uid and status = 'open';

  select * into pp from profiles_private where id = uid;
  fichiers := jsonb_build_object('avatar', p.avatar_url, 'justificatif', pp.address_doc_path);

  if pp.identity_hash is not null and (p.excluded or pp.paiement_bloque or (coalesce(p.yellow_cards, 0) > 0 and coalesce(p.last_card_at, now()) > now() - interval '12 months')) then
    insert into public.closed_identities as c (identity_hash, excluded, carton_jusqu)
    values (pp.identity_hash, p.excluded or pp.paiement_bloque, case when coalesce(p.yellow_cards, 0) > 0 then coalesce(p.last_card_at, now()) + interval '12 months' end)
    on conflict (identity_hash) do update set excluded = c.excluded or excluded.excluded, carton_jusqu = greatest(c.carton_jusqu, excluded.carton_jusqu), closed_at = now();
  end if;

  update profiles set first_name = 'Compte', last_initial = 'F', avatar_url = null,
    quiz = '{}'::jsonb, closed_at = now() where id = uid;

  update profiles_private set last_name = '', phone = null, birthdate = null,
    postal_address = null, birth_city = null, birth_country = null,
    address_doc_path = null, address_status = 'none',
    identity_session_id = null, identity_status = 'closed', identity_hash = null,
    location_consent_at = null
  where id = uid;

  update community_profiles set pseudo = 'membre' || substr(replace(uid::text, '-', ''), 1, 8),
    city = null, interests = '{}', avatar = null, joined = false where user_id = uid;

  delete from push_subs where user_id = uid;
  delete from dms where sender = uid or receiver = uid;
  delete from friendships f where f.a = uid or f.b = uid;
  delete from blocks bl where bl.blocker = uid or bl.blocked = uid;
  delete from invite_codes where user_id = uid;
  delete from job_locations jl using jobs j where j.id = jl.job_id and (j.worker = uid or j.requester = uid);
  -- Les adresses des missions terminées sont souvent celle du domicile : elles partent aussi.
  delete from mission_private mp using missions m where m.id = mp.mission_id and m.requester = uid;
  -- Les proches n'ont jamais eu de compte : leurs coordonnées partent avec celui qui les a saisies.
  delete from proches where owner = uid;

  return fichiers;
end $$;

-- ───────────── 17. Noter aussi quand ça s'est mal passé ─────────────
create or replace function public.leave_review(p_job bigint, p_stars integer, p_comment text) returns void
language plpgsql security definer set search_path = public as $$
declare jb jobs; tgt uuid;
begin
  select * into jb from jobs where id = p_job;
  if jb.id is null or auth.uid() is null or auth.uid() not in (jb.requester, jb.worker) then raise exception 'Non autorisé'; end if;
  if not (jb.status in ('released', 'split', 'refunded') or (jb.status = 'cancelled' and coalesce(jb.cancel_reason, '') = 'no_show' and auth.uid() = jb.requester)) then
    raise exception 'Vous pourrez noter une fois la mission terminée.'; end if;
  tgt := case when auth.uid() = jb.requester then jb.worker else jb.requester end;
  if p_stars is null or p_stars not between 1 and 5 then raise exception 'Note entre 1 et 5 étoiles.'; end if;
  if contient_contact(p_comment) then raise exception 'Pas de numéro de téléphone, d''email ni de lien dans un avis.'; end if;
  if exists (select 1 from reviews where job_id = p_job and author = auth.uid()) then raise exception 'Vous avez déjà noté cette mission.'; end if;
  insert into reviews(job_id, author, target, stars, comment) values (p_job, auth.uid(), tgt, p_stars, nullif(trim(p_comment), ''));
  update profiles set
    rating = (select round(avg(stars)::numeric, 1) from reviews where target = tgt),
    rating_count = (select count(*) from reviews where target = tgt)
  where id = tgt;
end $$;

-- ───────────── 10, 21. Profil et fichiers ─────────────
create function public.garde_quiz() returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if jsonb_typeof(new.quiz) is distinct from 'object' or char_length(new.quiz::text) > 20000 then raise exception 'Votre présentation est trop longue.'; end if;
  if contient_contact(new.quiz::text) then raise exception 'Pas de numéro de téléphone, d''email ni de lien dans votre présentation.'; end if;
  return new;
end $$;
create trigger garde_quiz before update of quiz on public.profiles for each row execute function public.garde_quiz();
create function public.nb_fichiers(p_bucket text, p_dossier text) returns bigint
language sql stable security definer set search_path = public as $$
  select count(*) from storage.objects where bucket_id = p_bucket and starts_with(name, p_dossier || '/') and created_at > now() - interval '24 hours' $$;
drop policy "photo profil dépôt" on storage.objects;
create policy "photo profil dépôt" on storage.objects for insert to authenticated with check (
  bucket_id = 'avatars' and (storage.foldername(name))[1] = (auth.uid())::text and public.nb_fichiers('avatars', (auth.uid())::text) < 10);
drop policy "justificatif dépôt" on storage.objects;
create policy "justificatif dépôt" on storage.objects for insert to authenticated with check (
  bucket_id = 'address-docs' and (storage.foldername(name))[1] = (auth.uid())::text and public.nb_fichiers('address-docs', (auth.uid())::text) < 10);
drop policy "preuves dépôt" on storage.objects;
create policy "preuves dépôt" on storage.objects for insert to authenticated with check (
  bucket_id = 'proofs' and exists (select 1 from public.jobs j where j.id::text = (storage.foldername(name))[1] and j.worker = auth.uid() and j.status = 'paid')
  and public.nb_fichiers('proofs', (storage.foldername(name))[1]) < 20);

-- ───────────── Fiche de l'administrateur ─────────────
create or replace function public.admin_user_info(p_user uuid) returns json
language plpgsql stable security definer set search_path = public as $$
declare r json;
begin
  if not public.is_admin() then raise exception 'Admin uniquement'; end if;
  select json_build_object(
    'id', u.id, 'email', u.email, 'created_at', u.created_at, 'last_sign_in_at', u.last_sign_in_at,
    'first_name', p.first_name, 'avatar_url', p.avatar_url, 'last_name', pp.last_name, 'phone', pp.phone, 'birthdate', pp.birthdate,
    'birth_city', pp.birth_city, 'birth_country', pp.birth_country, 'postal_address', pp.postal_address,
    'id_verified', p.id_verified, 'identity_status', pp.identity_status, 'identity_session_id', pp.identity_session_id,
    'address_status', pp.address_status, 'address_doc_path', pp.address_doc_path,
    'stripe_account_id', pp.stripe_account_id, 'payouts_enabled', pp.payouts_enabled, 'paiement_bloque', pp.paiement_bloque,
    'yellow_cards', p.yellow_cards, 'excluded', p.excluded, 'is_admin', p.is_admin, 'rating', p.rating, 'missions_done', p.missions_done,
    'missions_requested', (select count(*) from jobs where requester = u.id),
    'missions_worked', (select count(*) from jobs where worker = u.id),
    'a_venir', (select count(*) from jobs where worker = u.id and status in ('awaiting_payment', 'paid') and started_at is null),
    'disputes', (select count(*) from disputes d join jobs j on j.id = d.job_id where j.requester = u.id or j.worker = u.id),
    'decisions', (select coalesce(json_agg(json_build_object('action', d.action, 'motif', d.motif, 'at', d.faite_a) order by d.id desc), '[]') from decisions_admin d where d.cible = u.id)
  ) into r
  from auth.users u join profiles p on p.id = u.id join profiles_private pp on pp.id = u.id
  where u.id = p_user;
  return r;
end $$;

-- ───────────── Qui peut appeler quoi ─────────────
do $$ declare f text; begin
  -- le serveur seulement
  foreach f in array array['decider(bigint,text,text[])', 'decision_annulee(bigint,text)', 'cloturer(bigint,text,text,text)', 'ouvrir_litige(bigint,text,uuid)', 'identite_bloquee(text)'] loop
    execute 'revoke execute on function public.' || f || ' from public, anon, authenticated'; execute 'grant execute on function public.' || f || ' to service_role'; end loop;
  -- la base seulement
  foreach f in array array['clear_location()', 'fermer_candidatures()', 'fermer_perimees()', 'rendre_candidatures()', 'retirer_des_missions(uuid,text,text)', 'garde_mission()', 'garde_quiz()',
    'carton_jaune(uuid,integer,integer)', 'c_mission(bigint)', 'block_closed_identity()', 'close_account_do(uuid)'] loop
    execute 'revoke execute on function public.' || f || ' from public, anon, authenticated'; end loop;
  -- les membres connectés
  foreach f in array array['push_location(bigint,double precision,double precision,real)', 'compte_peut_demander(uuid)', 'mission_autorisee(uuid)', 'paiement_debloquer(uuid)', 'carton_donner(uuid,text)', 'compte_exclure(uuid,text)',
    'adresse_lisible(bigint)', 'corriger_adresse(bigint,text,double precision,double precision)', 'mission_concerne(bigint)', 'mon_profil()', 'contient_contact(text)', 'distance_m(double precision,double precision,double precision,double precision)',
    'nb_fichiers(text,text)', 'admin_user_info(uuid)', 'demandeur_visible(uuid)'] loop
    execute 'revoke execute on function public.' || f || ' from public, anon'; execute 'grant execute on function public.' || f || ' to authenticated'; end loop;
end $$;
grant execute on function public.demandeur_visible(uuid) to anon;
