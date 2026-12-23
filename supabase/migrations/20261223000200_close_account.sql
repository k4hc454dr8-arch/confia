-- Fermeture de compte : droit à l'effacement promis dans la page Confidentialité.
-- (Appliqué en base le 23/12/2026 ; voir aussi la fonction close-account.)
alter table public.profiles add column if not exists closed_at timestamptz;

create table if not exists public.closed_identities (
  identity_hash text primary key,
  excluded boolean not null default false,
  closed_at timestamptz not null default now()
);
alter table public.closed_identities enable row level security;
revoke all on public.closed_identities from public, anon, authenticated;

create or replace function public.close_blockers(uid uuid default auth.uid())
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'demandes', (select count(*) from missions where requester = uid and status in ('open','assigned')),
    'candidatures', (select count(*) from offers where worker = uid and status = 'pending'),
    'missions', (select count(*) from jobs where (requester = uid or worker = uid)
                   and status in ('awaiting_payment','paid','in_review','disputed')),
    'admin', (select coalesce(is_admin, false) from profiles where id = uid)
  )
$$;
revoke execute on function public.close_blockers(uuid) from public, anon;
grant execute on function public.close_blockers(uuid) to authenticated;

create or replace function public.close_account_do(uid uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare enc jsonb; p profiles%rowtype; pp profiles_private%rowtype; fichiers jsonb;
begin
  select * into p from profiles where id = uid;
  if not found then raise exception 'compte introuvable'; end if;
  if p.closed_at is not null then raise exception 'compte déjà fermé'; end if;
  if coalesce(p.is_admin, false) then raise exception 'un compte administrateur ne peut pas être fermé ici'; end if;

  enc := close_blockers(uid);
  if (enc->>'demandes')::int > 0 or (enc->>'candidatures')::int > 0 or (enc->>'missions')::int > 0 then
    raise exception 'en cours: %', enc;
  end if;

  select * into pp from profiles_private where id = uid;
  fichiers := jsonb_build_object('avatar', p.avatar_url, 'justificatif', pp.address_doc_path);

  if pp.identity_hash is not null and (p.excluded or coalesce(p.yellow_cards, 0) > 0) then
    insert into public.closed_identities(identity_hash, excluded)
    values (pp.identity_hash, p.excluded) on conflict (identity_hash) do nothing;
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
  -- Les proches n'ont jamais eu de compte : leurs coordonnées partent avec celui qui les a saisies.
  delete from proches where owner = uid;

  return fichiers;
end $$;
revoke execute on function public.close_account_do(uuid) from public, anon, authenticated;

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
      and p.closed_at is null
      and pp.address_status in ('pending','ok')
  )
$$;
revoke execute on function public.is_verified(uuid) from public, anon;
grant execute on function public.is_verified(uuid) to authenticated;
