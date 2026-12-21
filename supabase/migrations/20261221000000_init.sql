-- Confia — schéma initial
-- Principe : le navigateur ne peut presque rien modifier directement.
-- Tout ce qui touche à l'argent, aux codes et aux statuts passe par des
-- fonctions serveur (Edge Functions avec la clé service_role) ou des RPC contrôlées.

create extension if not exists pgcrypto with schema extensions;

-- ───────────── Profils ─────────────
-- Partie publique (visible par tous, même les visiteurs)
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  first_name text not null default '',
  last_initial text not null default '',
  quiz jsonb not null default '{}'::jsonb,
  id_verified boolean not null default false,
  address_ok boolean not null default false,
  rating numeric(2,1),
  missions_done int not null default 0,
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

-- Partie privée (le titulaire et l'admin seulement)
create table public.profiles_private (
  id uuid primary key references public.profiles(id) on delete cascade,
  last_name text not null default '',
  phone text,
  address_doc_path text,
  address_status text not null default 'none' check (address_status in ('none','pending','ok','rejected')),
  identity_session_id text,
  identity_status text not null default 'none',
  stripe_account_id text,
  payouts_enabled boolean not null default false
);

-- Création automatique à l'inscription (après le SMS)
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id) values (new.id) on conflict do nothing;
  insert into public.profiles_private(id, phone) values (new.id, new.phone) on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.is_admin(uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from profiles where id = uid), false)
$$;

-- Compte vérifié = téléphone confirmé + identité (pièce + selfie) + justificatif envoyé
create function public.is_verified(uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from auth.users u
    join profiles p on p.id = u.id
    join profiles_private pp on pp.id = u.id
    where u.id = uid
      and u.phone_confirmed_at is not null
      and p.id_verified
      and pp.address_status in ('pending','ok')
  )
$$;

-- Peut travailler = vérifié + compte de versement Stripe actif
create function public.can_work(uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_verified(uid) and coalesce((select payouts_enabled from profiles_private where id = uid), false)
$$;

-- ───────────── Missions ─────────────
create table public.missions (
  id bigint generated always as identity primary key,
  requester uuid not null references public.profiles(id),
  category text not null check (category in ('travaux','sortie','menage','jardin','courses','info')),
  title text not null check (char_length(title) between 5 and 90),
  description text not null check (char_length(description) between 10 and 2000),
  price_cents int not null check (price_cents >= 500),
  city text not null,
  slot_start timestamptz not null,
  slot_end timestamptz not null check (slot_end > slot_start),
  photos text[] not null default '{}',
  status text not null default 'open' check (status in ('open','assigned','closed','cancelled')),
  created_at timestamptz not null default now()
);
create index on public.missions (status, slot_start);

-- Adresse exacte : visible par le demandeur, puis par l'intervenant une fois payé
create table public.mission_private (
  mission_id bigint primary key references public.missions(id) on delete cascade,
  address text not null
);

-- ───────────── Offres / contre-offres ─────────────
create table public.offers (
  id bigint generated always as identity primary key,
  mission_id bigint not null references public.missions(id) on delete cascade,
  worker uuid not null references public.profiles(id),
  price_cents int not null check (price_cents >= 500),
  message text check (char_length(message) <= 500),
  status text not null default 'pending' check (status in ('pending','accepted','refused','withdrawn')),
  created_at timestamptz not null default now(),
  unique (mission_id, worker)
);

-- ───────────── Missions attribuées ─────────────
create table public.jobs (
  id bigint generated always as identity primary key,
  mission_id bigint not null references public.missions(id),
  offer_id bigint not null references public.offers(id),
  requester uuid not null references public.profiles(id),
  worker uuid not null references public.profiles(id),
  validation text not null check (validation in ('photo','code')),
  price_cents int not null,
  fee_cents int not null,
  status text not null default 'awaiting_payment' check (status in
    ('awaiting_payment','paid','in_review','disputed','released','refunded','split','cancelled')),
  checkout_session_id text,
  payment_intent_id text,
  charge_id text,
  transfer_id text,
  refund_id text,
  before_path text, before_at timestamptz, before_lat double precision, before_lng double precision,
  after_path text,  after_at timestamptz,  after_lat double precision,  after_lng double precision,
  review_deadline timestamptz,
  paid_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index one_live_job on public.jobs(mission_id) where status <> 'cancelled';

-- Code de validation : lisible par le demandeur uniquement
create table public.job_secrets (
  job_id bigint primary key references public.jobs(id) on delete cascade,
  code text not null
);

create table public.code_attempts (
  id bigint generated always as identity primary key,
  job_id bigint not null references public.jobs(id) on delete cascade,
  code_entered text not null,
  ok boolean not null,
  in_slot boolean not null,
  lat double precision, lng double precision,
  at timestamptz not null default now()
);

create table public.disputes (
  id bigint generated always as identity primary key,
  job_id bigint not null references public.jobs(id),
  opened_by uuid references public.profiles(id),
  reason text not null,
  status text not null default 'open' check (status in ('open','pay_worker','refund','split')),
  decided_by uuid references public.profiles(id),
  decided_at timestamptz,
  note text,
  created_at timestamptz not null default now()
);
create unique index one_open_dispute on public.disputes(job_id) where status = 'open';

create table public.reviews (
  job_id bigint not null references public.jobs(id),
  author uuid not null references public.profiles(id),
  target uuid not null references public.profiles(id),
  stars int not null check (stars between 1 and 5),
  comment text check (char_length(comment) <= 500),
  created_at timestamptz not null default now(),
  primary key (job_id, author)
);

-- ───────────── Accepter une offre (demandeur) ─────────────
create function public.accept_offer(p_offer bigint) returns bigint
language plpgsql security definer set search_path = public as $$
declare o offers; m missions; j bigint;
begin
  select * into o from offers where id = p_offer for update;
  if not found or o.status <> 'pending' then raise exception 'Offre indisponible'; end if;
  select * into m from missions where id = o.mission_id for update;
  if m.requester <> auth.uid() then raise exception 'Cette mission ne vous appartient pas'; end if;
  if m.status <> 'open' then raise exception 'Mission déjà attribuée'; end if;
  if not public.is_verified(auth.uid()) then raise exception 'Compte non vérifié'; end if;

  insert into jobs(mission_id, offer_id, requester, worker, validation, price_cents, fee_cents)
  values (m.id, o.id, m.requester, o.worker,
          case when m.category in ('travaux','menage','jardin') then 'photo' else 'code' end,
          o.price_cents, round(o.price_cents * 0.15))
  returning id into j;

  insert into job_secrets(job_id, code) values (j, lpad(((get_byte(extensions.gen_random_bytes(2),0)*256 + get_byte(extensions.gen_random_bytes(2),1)) % 10000)::text, 4, '0'));
  update offers set status = case when id = o.id then 'accepted' else 'refused' end
    where mission_id = m.id and status = 'pending';
  update missions set status = 'assigned' where id = m.id;
  return j;
end $$;

-- Note après une mission terminée
create function public.leave_review(p_job bigint, p_stars int, p_comment text) returns void
language plpgsql security definer set search_path = public as $$
declare jb jobs; tgt uuid;
begin
  select * into jb from jobs where id = p_job;
  if jb.status not in ('released','split') then raise exception 'Mission non terminée'; end if;
  if auth.uid() = jb.requester then tgt := jb.worker;
  elsif auth.uid() = jb.worker then tgt := jb.requester;
  else raise exception 'Non autorisé'; end if;
  insert into reviews(job_id, author, target, stars, comment) values (p_job, auth.uid(), tgt, p_stars, p_comment);
  update profiles set rating = (select round(avg(stars)::numeric,1) from reviews where target = tgt) where id = tgt;
end $$;

-- ───────────── Sécurité ligne par ligne (RLS) ─────────────
alter table public.profiles enable row level security;
alter table public.profiles_private enable row level security;
alter table public.missions enable row level security;
alter table public.mission_private enable row level security;
alter table public.offers enable row level security;
alter table public.jobs enable row level security;
alter table public.job_secrets enable row level security;
alter table public.code_attempts enable row level security;
alter table public.disputes enable row level security;
alter table public.reviews enable row level security;

-- profils publics
create policy "profils lisibles" on public.profiles for select using (true);
create policy "modifier son profil" on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());
revoke update on public.profiles from anon, authenticated;
grant update (first_name, last_initial, quiz) on public.profiles to authenticated;

-- profils privés
create policy "voir son privé" on public.profiles_private for select using (id = auth.uid() or public.is_admin());
create policy "modifier son privé" on public.profiles_private for update using (id = auth.uid() or public.is_admin());
revoke update on public.profiles_private from anon, authenticated;
grant update (last_name, address_doc_path) on public.profiles_private to authenticated;
-- l'admin valide les justificatifs via la fonction ci-dessous
create function public.review_address(p_user uuid, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admin uniquement'; end if;
  update profiles_private set address_status = case when p_ok then 'ok' else 'rejected' end where id = p_user;
  update profiles set address_ok = p_ok where id = p_user;
end $$;
-- l'utilisateur signale qu'il a déposé son justificatif
create function public.submit_address(p_path text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_path not like auth.uid()::text || '/%' then raise exception 'Chemin invalide'; end if;
  update profiles_private set address_doc_path = p_path, address_status = 'pending' where id = auth.uid();
end $$;

-- missions
create policy "missions lisibles" on public.missions for select using (true);
create policy "publier si vérifié" on public.missions for insert
  with check (requester = auth.uid() and public.is_verified());
create policy "modifier sa mission ouverte" on public.missions for update
  using (requester = auth.uid() and status = 'open') with check (requester = auth.uid() and status in ('open','cancelled'));

create policy "adresse visible" on public.mission_private for select using (
  public.is_admin()
  or exists (select 1 from missions m where m.id = mission_id and m.requester = auth.uid())
  or exists (select 1 from jobs j where j.mission_id = mission_private.mission_id and j.worker = auth.uid()
             and j.status not in ('awaiting_payment','cancelled'))
);
create policy "adresse ajoutée par le demandeur" on public.mission_private for insert with check (
  exists (select 1 from missions m where m.id = mission_id and m.requester = auth.uid())
);

-- offres
create policy "offres visibles" on public.offers for select using (
  worker = auth.uid() or public.is_admin()
  or exists (select 1 from missions m where m.id = mission_id and m.requester = auth.uid())
);
create policy "postuler" on public.offers for insert with check (
  worker = auth.uid() and public.can_work() and status = 'pending'
  and exists (select 1 from missions m where m.id = mission_id and m.status = 'open' and m.requester <> auth.uid())
);
create policy "refuser ou retirer" on public.offers for update using (
  status = 'pending' and (worker = auth.uid()
    or exists (select 1 from missions m where m.id = mission_id and m.requester = auth.uid()))
) with check (status in ('refused','withdrawn'));

-- missions attribuées : lecture seule pour les parties, écriture par le serveur
create policy "jobs visibles" on public.jobs for select using (requester = auth.uid() or worker = auth.uid() or public.is_admin());
create policy "code visible du demandeur" on public.job_secrets for select using (
  exists (select 1 from jobs j where j.id = job_id and j.requester = auth.uid())
);
create policy "essais visibles" on public.code_attempts for select using (
  public.is_admin() or exists (select 1 from jobs j where j.id = job_id and (j.requester = auth.uid() or j.worker = auth.uid()))
);
create policy "litiges visibles" on public.disputes for select using (
  public.is_admin() or exists (select 1 from jobs j where j.id = job_id and (j.requester = auth.uid() or j.worker = auth.uid()))
);
create policy "avis lisibles" on public.reviews for select using (true);

-- ───────────── Stockage des fichiers ─────────────
insert into storage.buckets (id, name, public) values
  ('mission-photos', 'mission-photos', true),
  ('proofs', 'proofs', false),
  ('address-docs', 'address-docs', false)
on conflict do nothing;

-- photos des annonces : publiques, chacun écrit dans son dossier
create policy "photos annonces écriture" on storage.objects for insert to authenticated
  with check (bucket_id = 'mission-photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- justificatifs de domicile : le titulaire dépose, seul l'admin et lui lisent
create policy "justificatif dépôt" on storage.objects for insert to authenticated
  with check (bucket_id = 'address-docs' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "justificatif lecture" on storage.objects for select to authenticated
  using (bucket_id = 'address-docs' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));

-- preuves avant/après : dossier jobs/<id>/ ; l'intervenant dépose, les parties et l'admin lisent
create policy "preuves dépôt" on storage.objects for insert to authenticated
  with check (bucket_id = 'proofs' and exists (
    select 1 from public.jobs j where j.id::text = (storage.foldername(name))[1]
      and j.worker = auth.uid() and j.status = 'paid'));
create policy "preuves lecture" on storage.objects for select to authenticated
  using (bucket_id = 'proofs' and (public.is_admin() or exists (
    select 1 from public.jobs j where j.id::text = (storage.foldername(name))[1]
      and (j.worker = auth.uid() or j.requester = auth.uid()))));
