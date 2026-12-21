-- Nouvelle inscription : formulaire complet + pièce d'identité/selfie AVANT la création du compte,
-- puis email de connexion. Compte actif à 50 % ; adresse, justificatif et questionnaire = les 50 % restants.

alter table public.profiles_private add column if not exists birth_city text, add column if not exists birth_country text;

-- Inscriptions en cours (avant que le compte existe). Accès réservé au serveur.
create table if not exists public.signups (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null,
  email text not null,
  phone text not null,
  first_name text not null,
  last_name text not null,
  birthdate date not null,
  birth_city text not null,
  birth_country text not null,
  avatar_url text not null,
  identity_session_id text,
  status text not null default 'identity' check (status in ('identity','duplicate','done')),
  user_id uuid,
  created_at timestamptz not null default now()
);
alter table public.signups enable row level security;
revoke all on public.signups from anon, authenticated;

-- L'email existe-t-il déjà ? (appelé seulement par le serveur)
create or replace function public.email_taken(p_email text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from auth.users where lower(email) = lower(p_email))
$$;
revoke execute on function public.email_taken(text) from public, anon, authenticated;

-- Compte utilisable : email confirmé + mobile + majeur + identité vérifiée + non exclu.
-- (L'adresse postale et le justificatif font désormais partie des 50 % « informations supplémentaires ».)
create or replace function public.is_verified(uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from auth.users u
    join profiles p on p.id = u.id
    join profiles_private pp on pp.id = u.id
    where u.id = uid
      and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)
      and coalesce(pp.phone, '') ~ '^\+33[67][0-9]{8}$'
      and pp.birthdate is not null and pp.birthdate <= current_date - interval '18 years'
      and p.id_verified
      and not p.excluded
  )
$$;

create or replace function public.admin_user_info(p_user uuid) returns json
language plpgsql stable security definer set search_path = public as $$
declare r json;
begin
  if not public.is_admin() then raise exception 'Admin uniquement'; end if;
  select json_build_object(
    'id', u.id, 'email', u.email, 'created_at', u.created_at, 'last_sign_in_at', u.last_sign_in_at,
    'first_name', p.first_name, 'avatar_url', p.avatar_url, 'last_name', pp.last_name, 'phone', pp.phone, 'birthdate', pp.birthdate,
    'birth_city', pp.birth_city, 'birth_country', pp.birth_country, 'postal_address', pp.postal_address,
    'id_verified', p.id_verified, 'identity_status', pp.identity_status, 'identity_session_id', pp.identity_session_id,
    'address_status', pp.address_status, 'address_doc_path', pp.address_doc_path,
    'stripe_account_id', pp.stripe_account_id, 'payouts_enabled', pp.payouts_enabled,
    'yellow_cards', p.yellow_cards, 'excluded', p.excluded, 'rating', p.rating, 'missions_done', p.missions_done,
    'missions_requested', (select count(*) from jobs where requester = u.id),
    'missions_worked', (select count(*) from jobs where worker = u.id),
    'disputes', (select count(*) from disputes d join jobs j on j.id = d.job_id where j.requester = u.id or j.worker = u.id)
  ) into r
  from auth.users u join profiles p on p.id = u.id join profiles_private pp on pp.id = u.id
  where u.id = p_user;
  return r;
end $$;

-- (mise à jour) Étape adresse + justificatif juste après Stripe, avant l'email : de nouveau obligatoires
alter table public.signups add column if not exists identity_hash text;
alter table public.signups drop constraint if exists signups_status_check;
alter table public.signups add constraint signups_status_check check (status in ('identity','identity_ok','duplicate','done'));
create or replace function public.is_verified(uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from auth.users u
    join profiles p on p.id = u.id
    join profiles_private pp on pp.id = u.id
    where u.id = uid
      and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)
      and coalesce(pp.phone, '') ~ '^\+33[67][0-9]{8}$'
      and pp.birthdate is not null and pp.birthdate <= current_date - interval '18 years'
      and coalesce(pp.postal_address, '') <> ''
      and pp.address_status in ('pending','ok')
      and p.id_verified
      and not p.excluded
  )
$$;
