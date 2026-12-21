-- Suivi en direct : accord obligatoire de l'intervenant, dernière position seulement, effacée en fin de mission
alter table public.profiles_private add column location_consent_at timestamptz;
grant update (location_consent_at) on public.profiles_private to authenticated;
create table public.job_locations (
  job_id bigint primary key references public.jobs(id) on delete cascade,
  lat double precision not null, lng double precision not null, accuracy real,
  updated_at timestamptz not null default now()
);
alter table public.job_locations enable row level security;
create policy "position visible du demandeur" on public.job_locations for select using (
  public.is_admin() or exists (select 1 from public.jobs j where j.id = job_id and j.requester = auth.uid()));
-- push_location() : de 10 min avant le début jusqu'à la fin ; clear_location() : effacement ; can_work() exige l'accord
-- (corps des fonctions : voir la base)
