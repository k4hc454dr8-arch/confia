-- Score (calculé uniquement par la base), pseudo de communauté et invitations
alter table public.profiles add column if not exists score bigint not null default 0;

create table public.score_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null, ref text not null, points int not null,
  created_at timestamptz not null default now(),
  unique (user_id, kind, ref)
);
alter table public.score_events enable row level security;
revoke all on public.score_events from anon, authenticated;
grant select on public.score_events to authenticated;
create policy "voir ses points" on public.score_events for select using (user_id = auth.uid());

-- Un même événement ne compte qu'une fois ; le score ne descend jamais sous 0
create or replace function public.add_score(p_user uuid, p_kind text, p_ref text, p_points int) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into score_events(user_id, kind, ref, points) values (p_user, p_kind, p_ref, p_points) on conflict do nothing;
  if found then update profiles set score = greatest(0, score + p_points) where id = p_user; end if;
end $$;
revoke execute on function public.add_score(uuid, text, text, int) from public, anon, authenticated;

create or replace function public.score_on_job() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform add_score(new.worker, 'mission', new.id::text, 100000);
  perform add_score(new.requester, 'mission', new.id::text, 100000);
  return new;
end $$;
create trigger score_job after update of status on public.jobs for each row
  when (new.status = 'released' and old.status is distinct from new.status) execute function public.score_on_job();

create or replace function public.stars_points(s int) returns int language sql immutable set search_path = public as $$
  select case when s = 5 then 100000 when s = 4 then 50000 when s = 3 then 0 else -100000 end $$;
create or replace function public.score_on_review() returns trigger
language plpgsql security definer set search_path = public as $$
begin perform add_score(new.target, 'note', new.job_id::text, stars_points(new.stars)); return new; end $$;
create trigger score_review after insert on public.reviews for each row execute function public.score_on_review();

create or replace function public.score_on_card() returns trigger
language plpgsql security definer set search_path = public as $$
begin perform add_score(new.id, 'carton', new.yellow_cards::text, -300000); return new; end $$;
create trigger score_card after update of yellow_cards on public.profiles for each row
  when (new.yellow_cards > old.yellow_cards) execute function public.score_on_card();
revoke execute on function public.score_on_job(), public.score_on_review(), public.score_on_card(), public.stars_points(int) from public, anon, authenticated;

-- Pseudo : jamais relié publiquement au vrai nom (lecture réservée à la personne pour l'instant)
create table public.community_profiles (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  handle uuid not null unique default gen_random_uuid(),
  pseudo text not null check (pseudo ~ '^[[:alnum:]_.-]{3,20}$'),
  city text check (char_length(city) <= 60),
  interests text[] not null default '{}' check (cardinality(interests) <= 12),
  avatar jsonb,
  joined boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index community_pseudo_unique on public.community_profiles (lower(pseudo));
alter table public.community_profiles enable row level security;
revoke all on public.community_profiles from anon, authenticated;
grant select on public.community_profiles to authenticated;
create policy "voir son profil communauté" on public.community_profiles for select using (user_id = auth.uid());

create or replace function public.pseudo_free(p text) returns boolean
language sql stable security definer set search_path = public as $$
  select p ~ '^[[:alnum:]_.-]{3,20}$' and lower(p) !~ '(confia|admin|moderat|support|officiel)'
    and not exists (select 1 from community_profiles where lower(pseudo) = lower(p) and user_id <> auth.uid()) $$;
revoke execute on function public.pseudo_free(text) from public, anon;
grant execute on function public.pseudo_free(text) to authenticated;

create or replace function public.save_community(p_pseudo text, p_city text, p_interests text[], p_avatar jsonb, p_joined boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_verified(auth.uid()) then raise exception 'Terminez d''abord votre inscription.'; end if;
  if not coalesce(public.pseudo_free(p_pseudo), false) then raise exception 'Ce pseudo n''est pas disponible.'; end if;
  if pg_column_size(p_avatar) > 3000 then raise exception 'Avatar invalide.'; end if;
  insert into community_profiles(user_id, pseudo, city, interests, avatar, joined)
  values (auth.uid(), p_pseudo, nullif(trim(p_city), ''), coalesce(p_interests, '{}'), p_avatar, coalesce(p_joined, false))
  on conflict (user_id) do update set pseudo = excluded.pseudo, city = excluded.city, interests = excluded.interests,
    avatar = excluded.avatar, joined = excluded.joined;
exception when unique_violation then raise exception 'Ce pseudo n''est pas disponible.';
end $$;
revoke execute on function public.save_community(text, text, text[], jsonb, boolean) from public, anon;
grant execute on function public.save_community(text, text, text[], jsonb, boolean) to authenticated;

-- Invitations : les points ne tombent qu'une fois l'invité vérifié, 10 par 30 jours au maximum
create table public.invite_codes (user_id uuid primary key references public.profiles(id) on delete cascade, code text not null unique);
create table public.invites (
  invitee uuid primary key references public.profiles(id) on delete cascade,
  inviter uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.invite_codes enable row level security;
alter table public.invites enable row level security;
revoke all on public.invite_codes, public.invites from anon, authenticated;

create or replace function public.my_invite() returns json
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if auth.uid() is null then raise exception 'Veuillez vous connecter.'; end if;
  insert into invite_codes(user_id, code) values (auth.uid(), substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)) on conflict (user_id) do nothing;
  select code into c from invite_codes where user_id = auth.uid();
  return json_build_object('code', c, 'count', (select count(*) from invites where inviter = auth.uid()));
end $$;
create or replace function public.claim_invite(p_code text) returns text
language plpgsql security definer set search_path = public as $$
declare inv uuid;
begin
  select user_id into inv from invite_codes where code = p_code;
  if auth.uid() is null or inv is null or inv = auth.uid() then return 'non'; end if;
  if exists (select 1 from invites where invitee = auth.uid())
    or (select created_at from profiles where id = auth.uid()) < now() - interval '30 days' then return 'non'; end if;
  if not public.is_verified(auth.uid()) then return 'attente'; end if;
  insert into invites(invitee, inviter) values (auth.uid(), inv);
  if (select count(*) from score_events where user_id = inv and kind = 'invitation' and created_at > now() - interval '30 days') < 10 then
    perform add_score(inv, 'invitation', auth.uid()::text, 50000);
  end if;
  return 'ok';
end $$;
revoke execute on function public.my_invite(), public.claim_invite(text) from public, anon;
grant execute on function public.my_invite(), public.claim_invite(text) to authenticated;

-- Rattrapage de ce qui a déjà été fait
select add_score(worker, 'mission', id::text, 100000), add_score(requester, 'mission', id::text, 100000) from jobs where status = 'released';
select add_score(target, 'note', job_id::text, stars_points(stars)) from reviews;
select add_score(id, 'carton', n::text, -300000) from profiles, generate_series(1, yellow_cards) n;
