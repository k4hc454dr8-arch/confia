-- Compte accompagné : organiser une mission chez un proche qui n'utilise pas l'application.
create table if not exists public.proches (
  id bigint generated always as identity primary key,
  owner uuid not null references public.profiles(id) on delete cascade,
  first_name text not null check (char_length(first_name) between 2 and 40),
  last_name text not null check (char_length(last_name) between 1 and 40),
  relation text not null check (relation in ('parent','grand_parent','enfant','conjoint','frere_soeur','ami','voisin','autre')),
  phone text check (phone is null or phone ~ '^\+33[1-9][0-9]{8}$'),
  address text not null check (char_length(address) between 8 and 200),
  city text not null check (char_length(city) between 2 and 60),
  lat double precision, lng double precision,
  notes text check (notes is null or char_length(notes) <= 500),
  consent_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists proches_owner_idx on public.proches(owner);
alter table public.proches enable row level security;

-- Compter les proches dans la règle qui protège la table ferait s'appeler la règle elle-même.
create or replace function public.nb_proches(uid uuid default auth.uid())
returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from proches where owner = uid
$$;
revoke execute on function public.nb_proches(uuid) from public, anon;
grant execute on function public.nb_proches(uuid) to authenticated;

create policy "ses proches" on public.proches for select using (owner = (select auth.uid()));
create policy "ajouter un proche" on public.proches for insert
  with check (owner = (select auth.uid()) and public.is_verified() and public.nb_proches() < 5);
create policy "modifier son proche" on public.proches for update
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
create policy "retirer son proche" on public.proches for delete using (owner = (select auth.uid()));
grant select, insert, update, delete on public.proches to authenticated;

alter table public.missions add column if not exists proche_id bigint references public.proches(id);

create or replace function public.check_proche() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.proche_id is not null and not exists (
    select 1 from proches p where p.id = new.proche_id and p.owner = new.requester
  ) then raise exception 'Ce proche ne vous appartient pas'; end if;
  return new;
end $$;
revoke execute on function public.check_proche() from public, anon, authenticated;

create trigger check_proche_on_mission before insert or update of proche_id on public.missions
  for each row execute function public.check_proche();

-- Nom complet et téléphone : seulement une fois la mission payée, comme l'adresse.
create or replace function public.proche_of_job(p_job bigint)
returns table (first_name text, last_name text, relation text, phone text, notes text, demandeur text)
language sql stable security definer set search_path = public as $$
  select p.first_name, p.last_name, p.relation, p.phone, p.notes, d.first_name
  from jobs j join missions m on m.id = j.mission_id
  join proches p on p.id = m.proche_id join profiles d on d.id = j.requester
  where j.id = p_job and j.status in ('paid','in_review','disputed','released')
    and (j.worker = auth.uid() or j.requester = auth.uid() or is_admin())
$$;
revoke execute on function public.proche_of_job(bigint) from public, anon;
grant execute on function public.proche_of_job(bigint) to authenticated;

-- Avant paiement : prénom, lien de parenté et consignes seulement.
create or replace function public.proche_apercu(p_mission bigint)
returns table (first_name text, relation text, notes text, demandeur text)
language sql stable security definer set search_path = public as $$
  select p.first_name, p.relation, p.notes, d.first_name
  from missions m join proches p on p.id = m.proche_id join profiles d on d.id = m.requester
  where m.id = p_mission
$$;
revoke execute on function public.proche_apercu(bigint) from public, anon;
grant execute on function public.proche_apercu(bigint) to authenticated;
