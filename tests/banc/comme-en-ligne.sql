-- Donne aux tables de Supabase la même forme qu'en ligne (relevée le 26/12/2026), pour essayer la copie de secours pour de vrai.
alter table auth.users add aud varchar(255), add role varchar(255), add encrypted_password varchar(255), add raw_app_meta_data jsonb, add raw_user_meta_data jsonb,
  add phone_change text default '', add is_sso_user boolean not null default false, add confirmed_at timestamptz generated always as (least(email_confirmed_at, phone_confirmed_at)) stored;
create table auth.identities (provider_id text not null, user_id uuid not null references auth.users on delete cascade, identity_data jsonb not null, provider text not null,
  created_at timestamptz, email text generated always as (lower(identity_data ->> 'email')) stored, id uuid primary key default gen_random_uuid());
alter table storage.objects add owner_id text, add metadata jsonb, add path_tokens text[] generated always as (string_to_array(name, '/')) stored;
