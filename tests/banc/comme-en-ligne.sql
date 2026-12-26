-- Donne aux tables de Supabase exactement la forme qu'elles ont en ligne (relevée le 26/12/2026), pour essayer la copie de secours pour de vrai.
do $$ begin if not exists (select 1 from pg_type where typname = 'buckettype') then create type storage.buckettype as enum ('STANDARD', 'ANALYTICS', 'VECTOR'); end if; end $$;
alter table auth.users add instance_id uuid, add aud varchar(255), add role varchar(255), add encrypted_password varchar(255), add invited_at timestamptz, add confirmation_token varchar(255), add confirmation_sent_at timestamptz,
  add recovery_token varchar(255), add recovery_sent_at timestamptz, add email_change_token_new varchar(255), add email_change varchar(255), add email_change_sent_at timestamptz, add raw_app_meta_data jsonb, add raw_user_meta_data jsonb,
  add is_super_admin boolean, add updated_at timestamptz, add phone_change text default '', add phone_change_token varchar(255) default '', add phone_change_sent_at timestamptz,
  add confirmed_at timestamptz generated always as (least(email_confirmed_at, phone_confirmed_at)) stored, add email_change_token_current varchar(255) default '', add email_change_confirm_status smallint default 0,
  add reauthentication_token varchar(255) default '', add reauthentication_sent_at timestamptz, add is_sso_user boolean not null default false, add deleted_at timestamptz, add is_anonymous boolean not null default false;
create table auth.identities (provider_id text not null, user_id uuid not null references auth.users on delete cascade, identity_data jsonb not null, provider text not null,
  last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz, email text generated always as (lower(identity_data ->> 'email')) stored, id uuid primary key default gen_random_uuid());
alter table storage.objects add owner uuid, add updated_at timestamptz default now(), add last_accessed_at timestamptz default now(), add metadata jsonb, add path_tokens text[] generated always as (string_to_array(name, '/')) stored,
  add version text, add owner_id text, add user_metadata jsonb, add archived_at timestamptz, add is_delete_marker boolean not null default false, add is_versioned boolean not null default false;
alter table storage.buckets add owner uuid, add created_at timestamptz default now(), add updated_at timestamptz default now(), add avif_autodetection boolean default false, add owner_id text,
  add type storage.buckettype not null default 'STANDARD', add versioning_status text not null default 'DISABLED', add lifecycle_configuration jsonb, add lifecycle_configuration_generation uuid;
