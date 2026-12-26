-- ───────────── Réglages modifiables sans toucher au code ─────────────
create function public.reglage(p_cle text, p_defaut int, p_min int, p_max int) returns int
language sql stable security definer set search_path = public as $$
  select least(p_max, greatest(p_min, coalesce((select value::int from app_config where key = p_cle and value ~ '^\d{1,6}$'), p_defaut))) $$;
insert into public.app_config(key, value) values
  ('identite_par_compte', '3'),   -- contrôles d'identité par personne et par 24 h
  ('identite_par_jour', '100'),   -- contrôles RATÉS par 24 h avant le mode protégé (arrêt des inscriptions à trois fois plus)
  ('fermeture_attente_jours', '14'), -- compte fermé : attente après la dernière mission payée
  ('virement_auto_jours', '14')   -- l'argent oublié dans le porte-monnaie part après ce nombre de jours (75 au plus)
  on conflict (key) do nothing;

-- ───────────── Contrôles d'identité : chaque contrôle envoyé est payant ─────────────
-- Aucune donnée personnelle : l'email, le téléphone et la connexion sont des empreintes. Tout s'efface après 48 h.
create table public.identite_essais (
  id uuid primary key default gen_random_uuid(), cles text[] not null, connexion text, session_id text,
  envois text[] not null default '{}',  -- messages de Stripe « pièce contrôlée » : autant de contrôles payants
  echecs int not null default 0,        -- dont ratés
  cree_at timestamptz not null default now());
create index identite_essais_session on public.identite_essais(session_id);
alter table public.identite_essais enable row level security;
revoke all on public.identite_essais from anon, authenticated;

create function public.identite_compte(p_cles text[]) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(max(greatest(x.n, x.e)), 0)::int from unnest(p_cles) c cross join lateral
    (select count(*) n, coalesce(sum(cardinality(envois)), 0) e from identite_essais where cles @> array[c] and cree_at > now() - interval '24 hours') x $$;

-- Réserve un essai. Un seul à la fois : dix clics en même temps ne comptent pas pour un.
-- Des faux comptes ne doivent pas pouvoir priver les autres de vérification :
--  · seuls les contrôles RATÉS comptent dans la limite du jour : les vraies personnes qui réussissent ne l'usent jamais ;
--  · une connexion internet qui rate 6 contrôles est arrêtée, elle seule ;
--  · limite atteinte = mode protégé : les nouveaux inscrits ont 1 essai par personne et 2 par connexion, mais ils passent ;
--  · arrêt des inscriptions seulement à trois fois la limite, pour protéger l'argent de Confia ;
--  · un membre qui a déjà un compte (p_connexion vide) n'est jamais arrêté par les autres.
create function public.identite_essai(p_cles text[], p_connexion text) returns json
language plpgsql security definer set search_path = public as $$
declare rates int; plafond int := reglage('identite_par_jour', 100, 10, 5000); n int; f int; protege boolean; nouveau uuid;
begin
  perform pg_advisory_xact_lock(hashtext('identite_essai'));
  delete from identite_essais where cree_at < now() - interval '48 hours';
  select coalesce(sum(echecs), 0) into rates from identite_essais where cree_at > now() - interval '24 hours';
  protege := p_connexion is not null and rates >= plafond;
  if rates >= plafond / 2 then perform alerter('identite_jour', to_char(now() at time zone 'Europe/Paris', 'YYYY-MM-DD'), rates || ' contrôles d''identité ratés en 24 h. Mode protégé à ' || plafond || ', arrêt des inscriptions à ' || 3 * plafond || '. Ce sont peut-être des robots.'); end if;
  if identite_compte(p_cles) >= (case when protege then 1 else reglage('identite_par_compte', 3, 1, 20) end) then return json_build_object('refus', 'compte'); end if;
  if p_connexion is not null then
    select count(*), coalesce(sum(echecs), 0) into n, f from identite_essais where connexion = p_connexion and cree_at > now() - interval '24 hours';
    if n >= (case when protege then 2 else 30 end) or f >= 6 then return json_build_object('refus', 'connexion'); end if;
    if rates >= 3 * plafond then
      perform alerter('identite_arret', to_char(now() at time zone 'Europe/Paris', 'YYYY-MM-DD'), 'Inscriptions arrêtées : ' || rates || ' contrôles d''identité ratés en 24 h. Elles reprennent seules quand ce nombre redescend.');
      return json_build_object('refus', 'jour');
    end if;
  end if;
  insert into identite_essais(cles, connexion) values (p_cles, p_connexion) returning id into nouveau;
  return json_build_object('id', nouveau);
end $$;

-- Stripe a contrôlé une pièce. Renvoie vrai si cette personne a atteint sa limite (la page doit être fermée).
create function public.identite_envoi(p_session text, p_message text, p_rate boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare e identite_essais;
begin
  update identite_essais set envois = envois || p_message, echecs = echecs + p_rate::int where session_id = p_session and not envois @> array[p_message];
  select * into e from identite_essais where session_id = p_session;
  return found and identite_compte(e.cles) >= reglage('identite_par_compte', 3, 1, 20);
end $$;

-- ───────────── Compte fermé : son argent attend s'il y a une mission récente ou une contestation ─────────────
-- Renvoie la raison du blocage, ou rien.
create function public.virement_ferme_bloque(p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from jobs where worker = p_user and transfer_id is not null and banque in ('ouverte', 'perdue')) then 'contestation'
    when exists (select 1 from jobs where worker = p_user and status = 'disputed') then 'litige'
    when exists (select 1 from jobs where worker = p_user and transfer_id is not null
      and closed_at > now() - make_interval(days => reglage('fermeture_attente_jours', 14, 0, 60))) then 'mission_recente' end $$;

-- ───────────── Litiges qui attendent l'équipe : un rappel par jour, vers 9 h 30, tant qu'il en reste ─────────────
create function public.relance_litiges() returns void
language plpgsql security definer set search_path = public as $$
declare n int; vieux timestamptz; somme bigint; j text := to_char((now() at time zone 'Europe/Paris') - interval '9 hours', 'YYYY-MM-DD');
begin
  select count(*), min(d.created_at), sum(x.price_cents) into n, vieux, somme from disputes d join jobs x on x.id = d.job_id
    where d.status = 'open' and x.banque is distinct from 'ouverte' and d.created_at < now() - interval '24 hours';
  update alertes set fermee_at = now() where genre = 'litige_attente' and fermee_at is null and (n = 0 or ref <> j);
  if n > 0 and not exists (select 1 from alertes where genre = 'litige_attente' and ref = j) then
    perform alerter('litige_attente', j, n || ' litige(s) attendent votre décision, le plus ancien depuis ' || extract(day from now() - vieux)::int || ' jour(s). '
      || replace(to_char(somme / 100.0, 'FM999999990.00'), '.', ',') || ' € restent bloqués : rien ne part tant que vous n''avez pas tranché.');
  end if;
end $$;
create or replace function public.veille() returns void
language plpgsql security definer set search_path = public as $$
declare t taches;
begin
  for t in select * from taches loop
    if t.derniere_reussite < now() - make_interval(hours => t.max_heures) then
      perform alerter('tache_muette', t.nom, 'La tâche automatique « ' || t.nom || ' » n''a pas réussi depuis le ' || to_char(t.derniere_reussite at time zone 'Europe/Paris', 'DD/MM à HH24:MI') || '.');
    else perform alerte_finie('tache_muette', t.nom); end if;
  end loop;
  perform relance_litiges();
end $$;

-- ───────────── Code de fin aussi pour les missions à photos ─────────────
alter table public.jobs add column code_fin text check (code_fin in ('bon', 'sans', 'faux', 'tard'));

revoke execute on function public.reglage(text, int, int, int), public.identite_compte(text[]), public.identite_essai(text[], text), public.identite_envoi(text, text, boolean), public.virement_ferme_bloque(uuid), public.relance_litiges() from public, anon, authenticated;
grant execute on function public.reglage(text, int, int, int), public.identite_essai(text[], text), public.identite_envoi(text, text, boolean), public.virement_ferme_bloque(uuid) to service_role;
grant all on public.identite_essais to service_role;
