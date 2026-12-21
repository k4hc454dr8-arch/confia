-- Pendant les tests : connexion par email (confirmé) + mobile obligatoire (confirmation SMS au lancement)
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
      and pp.address_status in ('pending','ok')
  )
$$;
revoke execute on function public.is_verified(uuid) from public, anon;
grant execute on function public.is_verified(uuid) to authenticated;
grant update (phone) on public.profiles_private to authenticated;
alter table public.profiles_private add constraint phone_format check (phone is null or phone ~ '^\+33[67][0-9]{8}$');
