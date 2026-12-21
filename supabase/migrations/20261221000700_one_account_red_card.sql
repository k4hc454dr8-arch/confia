-- Carton rouge : exclusion définitive
alter table public.profiles add column excluded boolean not null default false, add column excluded_at timestamptz;
-- Un compte par personne (identité vérifiée) et par numéro
alter table public.profiles_private add column identity_hash text;
create unique index one_account_per_identity on public.profiles_private(identity_hash) where identity_hash is not null;
create unique index one_account_per_phone on public.profiles_private(phone) where phone is not null;
create or replace function public.is_verified(uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from auth.users u
    join profiles p on p.id = u.id
    join profiles_private pp on pp.id = u.id
    where u.id = uid
      and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)
      and coalesce(pp.phone, '') ~ '^\+33[67][0-9]{8}$'
      and p.id_verified
      and not p.excluded
      and pp.address_status in ('pending','ok')
  )
$$;
revoke execute on function public.is_verified(uuid) from public, anon;
grant execute on function public.is_verified(uuid) to authenticated;
