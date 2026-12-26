-- ───────────── Réglages modifiables sans toucher au code ─────────────
create function public.reglage(p_cle text, p_defaut int, p_min int, p_max int) returns int
language sql stable security definer set search_path = public as $$
  select least(p_max, greatest(p_min, coalesce((select value::int from app_config where key = p_cle and value ~ '^\d{1,6}$'), p_defaut))) $$;
insert into public.app_config(key, value) values
  ('identite_par_compte', '3'),   -- contrôles d'identité par personne et par 24 h
  ('identite_par_jour', '100'),   -- contrôles payants pour toute l'appli et par 24 h
  ('virement_auto_jours', '14')   -- l'argent oublié dans le porte-monnaie part après ce nombre de jours (75 au plus)
  on conflict (key) do nothing;

-- ───────────── Contrôles d'identité : chaque contrôle envoyé est payant ─────────────
-- Aucune donnée personnelle : l'email, le téléphone et la connexion sont des empreintes. Tout s'efface après 48 h.
create table public.identite_essais (
  id uuid primary key default gen_random_uuid(), cles text[] not null, connexion text, session_id text,
  envois text[] not null default '{}',  -- messages de Stripe « pièce contrôlée » : autant de contrôles payants
  cree_at timestamptz not null default now());
create index identite_essais_session on public.identite_essais(session_id);
alter table public.identite_essais enable row level security;
revoke all on public.identite_essais from anon, authenticated;

create function public.identite_compte(p_cles text[]) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(max(greatest(x.n, x.e)), 0)::int from unnest(p_cles) c cross join lateral
    (select count(*) n, coalesce(sum(cardinality(envois)), 0) e from identite_essais where cles @> array[c] and cree_at > now() - interval '24 hours') x $$;

-- Réserve un essai. Un seul à la fois : dix clics en même temps ne comptent pas pour un.
create function public.identite_essai(p_cles text[], p_connexion text) returns json
language plpgsql security definer set search_path = public as $$
declare jour int; plafond int := reglage('identite_par_jour', 100, 10, 5000); nouveau uuid;
begin
  perform pg_advisory_xact_lock(hashtext('identite_essai'));
  delete from identite_essais where cree_at < now() - interval '48 hours';
  if identite_compte(p_cles) >= reglage('identite_par_compte', 3, 1, 20) then return json_build_object('refus', 'compte'); end if;
  if p_connexion is not null and (select count(*) from identite_essais where connexion = p_connexion and cree_at > now() - interval '24 hours') >= 30 then
    return json_build_object('refus', 'connexion'); end if;
  -- Le plafond du jour compte les pièces vraiment envoyées, pas les pages ouvertes : sinon ouvrir des pages gratuites suffirait à bloquer tout le monde.
  select coalesce(sum(cardinality(envois)), 0) into jour from identite_essais where cree_at > now() - interval '24 hours';
  if jour >= plafond / 2 then perform alerter('identite_jour', to_char(now() at time zone 'Europe/Paris', 'YYYY-MM-DD'), jour || ' contrôles d''identité payants en 24 h (blocage à ' || plafond || '). Vérifiez que ce ne sont pas des robots.'); end if;
  if jour >= plafond then return json_build_object('refus', 'jour'); end if;
  insert into identite_essais(cles, connexion) values (p_cles, p_connexion) returning id into nouveau;
  return json_build_object('id', nouveau);
end $$;

-- Stripe a contrôlé une pièce. Renvoie vrai si cette personne a atteint sa limite (la page doit être fermée).
create function public.identite_envoi(p_session text, p_message text) returns boolean
language plpgsql security definer set search_path = public as $$
declare e identite_essais;
begin
  update identite_essais set envois = envois || p_message where session_id = p_session and not envois @> array[p_message];
  select * into e from identite_essais where session_id = p_session;
  return found and identite_compte(e.cles) >= reglage('identite_par_compte', 3, 1, 20);
end $$;

-- ───────────── Code de fin aussi pour les missions à photos ─────────────
alter table public.jobs add column code_fin text check (code_fin in ('bon', 'sans', 'faux', 'tard'));

revoke execute on function public.reglage(text, int, int, int), public.identite_compte(text[]), public.identite_essai(text[], text), public.identite_envoi(text, text) from public, anon, authenticated;
grant execute on function public.reglage(text, int, int, int), public.identite_essai(text[], text), public.identite_envoi(text, text) to service_role;
grant all on public.identite_essais to service_role;
