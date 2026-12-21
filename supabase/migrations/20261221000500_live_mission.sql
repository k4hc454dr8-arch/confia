-- Début / fin de mission avec position, annulations, cartons jaunes
alter table public.jobs
  add column started_at timestamptz, add column start_lat double precision, add column start_lng double precision,
  add column ended_at timestamptz, add column end_lat double precision, add column end_lng double precision,
  add column cancelled_by uuid references public.profiles(id), add column cancel_reason text,
  add column cancel_fee_cents int;
alter table public.mission_private add column lat double precision, add column lng double precision;
alter table public.profiles add column yellow_cards int not null default 0, add column banned_until timestamptz;
create or replace function public.can_work(uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_verified(uid)
    and coalesce((select payouts_enabled from profiles_private where id = uid), false)
    and coalesce((select banned_until from profiles where id = uid), now() - interval '1 second') < now()
$$;
revoke execute on function public.can_work(uuid) from public, anon;
grant execute on function public.can_work(uuid) to authenticated;
