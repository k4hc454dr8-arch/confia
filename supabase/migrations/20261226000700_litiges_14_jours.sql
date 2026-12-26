-- ───────────── Litige sans réponse de l'équipe : 14 jours, puis selon les preuves ─────────────
-- Preuves claires et personne ne dit le contraire : décision automatique. Au moindre doute ou à la moindre contradiction : l'administrateur, lui seul.
-- Toujours rien 85 jours après le paiement (limite de Stripe : 90) : un litige douteux est remboursé au demandeur.
insert into public.app_config(key, value) values ('litige_jours', '14') on conflict (key) do nothing;
alter table public.disputes add column limite_at timestamptz, add column fin_at timestamptz, add column rappel_at timestamptz, add column veille_at timestamptz, add column auto boolean not null default false;
-- Les litiges déjà ouverts repartent pour un délai complet : personne n'avait été prévenu de la règle
update public.disputes d set limite_at = now() + interval '14 days', fin_at = greatest(j.paid_at + interval '85 days', now() + interval '14 days') from public.jobs j where j.id = d.job_id and d.status = 'open';
create function public.litige_limite() returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- mission payée très longtemps à l'avance : chacun garde au moins 3 jours pour s'expliquer
  new.fin_at := greatest((select paid_at from jobs where id = new.job_id) + interval '85 days', now() + interval '3 days');
  new.limite_at := least(now() + make_interval(days => reglage('litige_jours', 14, 7, 30)), new.fin_at);
  return new;
end $$;
create trigger litige_limite before insert on public.disputes for each row execute function public.litige_limite();

revoke insert, update, delete, truncate on public.disputes from anon, authenticated; -- seul le serveur ouvre, prolonge ou ferme un litige

-- La version de chacun, avec ses photos
create table public.dispute_versions (
  id bigint generated always as identity primary key,
  dispute_id bigint not null references public.disputes(id) on delete cascade,
  auteur uuid not null references public.profiles(id),
  texte text not null, photos text[] not null default '{}', at timestamptz not null default now());
create index dispute_versions_litige on public.dispute_versions(dispute_id);
create index dispute_versions_auteur on public.dispute_versions(auteur);
alter table public.dispute_versions enable row level security;
revoke all on public.dispute_versions from anon, authenticated;
grant select on public.dispute_versions to authenticated;
create policy "versions visibles" on public.dispute_versions for select to authenticated using (public.is_admin() or exists (
  select 1 from public.disputes d join public.jobs j on j.id = d.job_id where d.id = dispute_id and (select auth.uid()) in (j.requester, j.worker)));
create policy "photos litige dépôt" on storage.objects for insert to authenticated with check (
  bucket_id = 'proofs' and exists (select 1 from public.jobs j where j.id::text = (storage.foldername(name))[1] and auth.uid() in (j.requester, j.worker) and j.status = 'disputed')
  and starts_with(name, (storage.foldername(name))[1] || '/litige-' || auth.uid()::text || '-')
  and public.nb_fichiers('proofs', (storage.foldername(name))[1]) < 40);

create function public.litige_version(p_job bigint, p_texte text, p_photos text[] default '{}') returns void
language plpgsql security definer set search_path = public as $$
declare d disputes; j jobs; moi uuid := auth.uid(); t text := trim(coalesce(p_texte, '')); p text;
begin
  select * into j from jobs where id = p_job and moi in (requester, worker) for update;
  if not found then raise exception 'Mission introuvable.'; end if;
  select * into d from disputes where job_id = p_job and status = 'open' for update;
  if not found or j.status <> 'disputed' or j.decision is not null then raise exception 'Ce litige est déjà tranché.'; end if;
  if length(t) < 10 then raise exception 'Expliquez ce qui s''est passé en une phrase au moins.'; end if;
  if length(t) > 2000 then raise exception 'Texte trop long (2000 caractères au plus).'; end if;
  if coalesce(cardinality(p_photos), 0) > 4 then raise exception 'Quatre photos au plus à la fois.'; end if;
  if (select count(*) from dispute_versions where dispute_id = d.id and auteur = moi) >= 5 then raise exception 'Vous avez déjà envoyé cinq messages pour ce litige.'; end if;
  foreach p in array coalesce(p_photos, '{}') loop
    if not starts_with(p, p_job || '/litige-' || moi || '-') or not exists (select 1 from storage.objects where bucket_id = 'proofs' and name = p) then raise exception 'Photo introuvable, veuillez réessayer.'; end if;
  end loop;
  insert into dispute_versions(dispute_id, auteur, texte, photos) values (d.id, moi, t, coalesce(p_photos, '{}'));
end $$;

-- Ce que disent les preuves. issue : « release » (payer l'intervenant), « refund » (rembourser) ou « vous » (l'administrateur décide).
create function public.litige_avis(p_dispute bigint) returns json
language plpgsql stable security definer set search_path = public as $$
declare d disputes; j jobs; m missions; a mission_private; r text[] := '{}'; plainte boolean; reponse boolean; duree boolean; lieu boolean; bonnes boolean; faux int; bon boolean; trace boolean;
begin
  select * into d from disputes where id = p_dispute; select * into j from jobs where id = d.job_id;
  select * into m from missions where id = j.mission_id; select * into a from mission_private where mission_id = j.mission_id;
  plainte := coalesce(d.opened_by = j.requester, false) or exists (select 1 from dispute_versions where dispute_id = d.id and auteur = j.requester);
  reponse := coalesce(d.opened_by = j.worker, false) or exists (select 1 from dispute_versions where dispute_id = d.id and auteur = j.worker);
  select count(*) filter (where not ok), coalesce(bool_or(ok and in_slot), false) into faux, bon from code_attempts where job_id = j.id;
  duree := coalesce(j.ended_at - j.started_at >= least((m.slot_end - m.slot_start) / 4, interval '30 minutes'), false);
  lieu := coalesce(greatest(distance_m(j.before_lat, j.before_lng, a.lat, a.lng), distance_m(j.after_lat, j.after_lng, a.lat, a.lng)) <= 500, false)
    and j.before_lat is not null and j.after_lat is not null;
  if j.banque is not null then r := r || 'le demandeur a contesté le paiement auprès de sa banque'::text; end if;
  if faux >= 3 then r := r || (faux || ' codes faux ont été saisis'); end if;
  if j.validation = 'photo' then
    bonnes := j.before_path is not null and j.after_path is not null and lieu and duree and faux < 3;
    if j.before_path is not null or j.after_path is not null then
      if j.before_path is null or j.after_path is null then r := r || 'il manque une photo'::text;
      elsif not lieu then r := r || 'les photos ne sont pas prouvées sur place'::text; end if;
      if not duree then r := r || 'la durée n''est pas normale'::text; end if;
    end if;
  else
    bonnes := bon and duree and faux < 3;
    if bon and not duree then r := r || 'la durée n''est pas normale'::text; end if;
  end if;
  if bonnes and plainte then r := r || 'les preuves disent que le travail est fait, le demandeur dit le contraire'::text; end if;
  if cardinality(r) = 0 and bonnes then return json_build_object('issue', 'release', 'raison', 'preuves complètes sur place, et le demandeur n''a rien signalé'); end if;
  if cardinality(r) = 0 then
    -- aucune preuve de travail
    if reponse then r := r || 'l''intervenant dit avoir travaillé, mais sans preuve'::text;
    elsif faux > 0 or bon then r := r || 'un code a été saisi, mais la mission n''est pas prouvée'::text;
    elsif plainte then return json_build_object('issue', 'refund', 'raison', 'aucune preuve de travail, le demandeur a signalé un problème et l''intervenant n''a pas répondu');
    else
      trace := (j.started_at is not null and coalesce(distance_m(j.start_lat, j.start_lng, a.lat, a.lng) <= 500, true))
        or exists (select 1 from job_locations l where l.job_id = j.id and distance_m(l.lat, l.lng, a.lat, a.lng) <= 500);
      if not trace then return json_build_object('issue', 'refund', 'raison', 'aucune preuve que l''intervenant soit venu, et il n''a pas répondu'); end if;
      r := r || 'l''intervenant semble être venu, mais rien ne prouve le travail'::text;
    end if;
  end if;
  return json_build_object('issue', 'vous', 'raison', array_to_string(r, ' ; '));
end $$;

-- Délai passé : réserve la décision si, et seulement si, tout est clair et que chacun a été prévenu la veille.
create function public.litige_auto(p_dispute bigint) returns text
language plpgsql security definer set search_path = public as $$
declare d disputes; j jobs; v json; i text; fin boolean;
begin
  select x.* into j from jobs x where x.id = (select job_id from disputes where id = p_dispute) for update;
  select * into d from disputes where id = p_dispute and status = 'open' for update;
  if not found or j.status <> 'disputed' or j.decision is not null then return null; end if;
  fin := coalesce(d.fin_at <= now(), false);
  if not fin and (d.limite_at > now() or d.veille_at is null or d.veille_at > now() - interval '20 hours') then return null; end if;
  v := litige_avis(p_dispute); i := v->>'issue';
  if fin and i = 'vous' then i := 'refund'; end if; -- décision du 26/12/2026 : douteux et sans réponse au 85e jour, le demandeur est remboursé
  if i not in ('release', 'refund') or decider(j.id, i, array['disputed']) <> 'ok' then return null; end if;
  update disputes set auto = true, note = case when v->>'issue' = 'vous' then 'Remboursement automatique 85 jours après le paiement, sans décision de l''équipe. Le doute : ' else 'Décision automatique après le délai : ' end || (v->>'raison') || '.' where id = p_dispute;
  return i;
end $$;
create function public.litiges_avis() returns json language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  return (select coalesce(json_object_agg(id, litige_avis(id)), '{}') from disputes where status = 'open');
end $$;

create trigger notify_version after insert on public.dispute_versions for each row execute function public.notify_ping('litige_version');
create trigger notify_rappel after update of rappel_at on public.disputes for each row when (old.rappel_at is null and new.rappel_at is not null) execute function public.notify_ping('litige_rappel');
create trigger notify_veille after update of veille_at on public.disputes for each row when (old.veille_at is null and new.veille_at is not null) execute function public.notify_ping('litige_veille');

-- Chaque heure : rappels aux deux personnes (à mi-délai, puis la veille), et à l'administrateur (une fois par jour ; plus fort si lui seul peut décider)
create or replace function public.relance_litiges() returns void
language plpgsql security definer set search_path = public as $$
declare n int; vieux timestamptz; somme bigint; t timestamp := (now() at time zone 'Europe/Paris') - interval '9 hours'; j text := to_char(t, 'YYYY-MM-DD'); x record; v json; c text; gardees text[] := '{}';
begin
  update disputes set rappel_at = now() where status = 'open' and rappel_at is null and limite_at < now() + interval '7 days';
  update disputes set veille_at = now() where status = 'open' and veille_at is null and limite_at < now() + interval '24 hours';
  select count(*), min(d.created_at), sum(k.price_cents) into n, vieux, somme from disputes d join jobs k on k.id = d.job_id
    where d.status = 'open' and k.banque is distinct from 'ouverte' and d.created_at < now() - interval '24 hours';
  update alertes set fermee_at = now() where genre = 'litige_attente' and fermee_at is null and (n = 0 or ref <> j);
  if n > 0 and not exists (select 1 from alertes where genre = 'litige_attente' and ref = j) then
    perform alerter('litige_attente', j, n || ' litige(s) attendent votre décision, le plus ancien depuis ' || extract(day from now() - vieux)::int || ' jour(s). '
      || replace(to_char(somme / 100.0, 'FM999999990.00'), '.', ',') || ' € restent bloqués.');
  end if;
  -- Preuves douteuses : alerte forte chaque jour dès la mi-délai, matin et soir une fois le délai passé
  for x in select d.id, d.limite_at, d.fin_at, k.price_cents, k.paid_at, m.title from disputes d join jobs k on k.id = d.job_id join missions m on m.id = k.mission_id
    where d.status = 'open' and k.banque is distinct from 'ouverte' and k.decision is null and d.limite_at < now() + interval '7 days' loop
    v := litige_avis(x.id); if v->>'issue' <> 'vous' then continue; end if;
    c := x.id || '-' || j || case when x.limite_at < now() and extract(hour from t) >= 9 then '-soir' else '' end; gardees := gardees || c;
    if not exists (select 1 from alertes where genre = 'litige_urgent' and ref = c) then
      perform alerter('litige_urgent', c, 'URGENT : litige « ' || left(x.title, 60) || ' » (' || replace(to_char(x.price_cents / 100.0, 'FM999999990.00'), '.', ',') || ' €). Preuves douteuses : ' || (v->>'raison')
        || '. C''est à vous de décider ; sans réponse, le demandeur sera remboursé le ' || to_char(x.fin_at at time zone 'Europe/Paris', 'DD/MM/YYYY') || '. ' || case when x.limite_at < now() then 'Le délai est dépassé.' else 'Délai : ' || to_char(x.limite_at at time zone 'Europe/Paris', 'DD/MM') || '.' end
        || coalesce(' Argent payé il y a ' || extract(day from now() - x.paid_at)::int || ' jours.', ''));
    end if;
  end loop;
  update alertes set fermee_at = now() where genre = 'litige_urgent' and fermee_at is null and not ref = any(gardees);
  -- Argent payé depuis 60 jours et toujours bloqué par un litige, même quand la banque n'a pas répondu : alerte forte chaque jour, bien avant les 90 jours de Stripe
  gardees := '{}';
  for x in select k.id, k.paid_at, d.fin_at, k.price_cents, k.banque, m.title from disputes d join jobs k on k.id = d.job_id join missions m on m.id = k.mission_id
    where d.status = 'open' and k.paid_at < now() - interval '60 days' loop
    c := x.id || '-' || j; gardees := gardees || c;
    if not exists (select 1 from alertes where genre = 'limite_stripe' and ref = c) then
      perform alerter('limite_stripe', c, 'URGENT, LIMITE STRIPE : litige « ' || left(x.title, 60) || ' » (' || replace(to_char(x.price_cents / 100.0, 'FM999999990.00'), '.', ',') || ' €), payé il y a ' || extract(day from now() - x.paid_at)::int
        || ' jours. Décidez avant le ' || to_char(x.fin_at at time zone 'Europe/Paris', 'DD/MM/YYYY') || ' : après, si les preuves restent douteuses, le demandeur est remboursé.' || case when x.banque = 'ouverte' then ' La banque n''a pas encore répondu : voyez le litige dans Stripe.' else '' end);
    end if;
  end loop;
  update alertes set fermee_at = now() where genre = 'limite_stripe' and fermee_at is null and not ref = any(gardees);
end $$;

-- Mission réglée, par qui que ce soit : les alertes sur cette mission se ferment, sinon l'administrateur croirait à un problème déjà réglé
create function public.mission_reglee() returns trigger language plpgsql security definer set search_path = public as $$
begin perform alerte_finie('decision_inachevee', new.id::text); perform alerte_finie('versement_rate', new.id::text); return null; end $$;
create trigger mission_reglee after update of status on public.jobs for each row when (new.status in ('released', 'refunded', 'split') and old.status is distinct from new.status) execute function public.mission_reglee();
revoke execute on function public.mission_reglee() from public, anon, authenticated;

-- ───────────── Contestation : l'argent retenu ne se libère jamais sans prévenir l'administrateur, et jamais au-delà de la limite de Stripe ─────────────
alter table public.jobs add column banque_prevenu_at timestamptz;
create function public.banque_nouvelle() returns trigger language plpgsql set search_path = public as $$
begin new.banque_prevenu_at := null; return new; end $$; -- la banque a répondu : on prévient de nouveau, avec un nouveau délai de 2 semaines
create trigger banque_nouvelle before update of banque on public.jobs for each row when (new.banque is distinct from old.banque) execute function public.banque_nouvelle();

revoke execute on function public.litige_limite(), public.banque_nouvelle(), public.litige_avis(bigint), public.litige_auto(bigint), public.litiges_avis(), public.litige_version(bigint, text, text[]) from public, anon, authenticated;
grant execute on function public.litige_version(bigint, text, text[]), public.litiges_avis() to authenticated;
grant execute on function public.litige_avis(bigint), public.litige_auto(bigint) to service_role;
grant all on public.dispute_versions to service_role;
