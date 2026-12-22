-- « Mon Confia » : conversation privée entre un membre et l'équipe Confia (des personnes, pas une IA).
-- Aucune table n'est lisible directement : l'équipe voit le pseudo, jamais le nom ni l'identifiant.
create table public.team_helpers (user_id uuid primary key references public.profiles(id) on delete cascade, added_at timestamptz not null default now());
create table public.team_threads (
  member uuid primary key references public.profiles(id) on delete cascade,
  h uuid not null unique default gen_random_uuid(),
  topic text, waiting boolean not null default true, urgent boolean not null default false,
  last_at timestamptz not null default now()
);
create table public.team_msgs (
  id bigint generated always as identity primary key,
  member uuid not null references public.team_threads(member) on delete cascade,
  kind text not null check (kind in ('membre', 'equipe', 'auto')),
  by_user uuid references public.profiles(id) on delete set null,
  body text not null check (char_length(body) between 1 and 3000),
  mail boolean not null default false, -- vrai : un email prévient l'autre côté
  created_at timestamptz not null default now(), read_at timestamptz
);
create index on public.team_msgs (member, id);
alter table public.team_helpers enable row level security;
alter table public.team_threads enable row level security;
alter table public.team_msgs enable row level security;
revoke all on public.team_helpers, public.team_threads, public.team_msgs from anon, authenticated;

create function public.is_team() returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (is_admin() or exists (select 1 from team_helpers t join profiles p on p.id = t.user_id where t.user_id = auth.uid() and not coalesce(p.excluded, false))) $$;
create function public.t_need_team() returns void language plpgsql stable security definer set search_path = public as $$
begin if not is_team() then raise exception 'Réservé à l''équipe Confia.'; end if; end $$;
create function public.t_who(u uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select jsonb_build_object('p', pseudo, 'a', avatar) from community_profiles where user_id = u), jsonb_build_object('p', 'Membre sans pseudo', 'a', null)) $$;

-- ── Côté membre ──
create function public.team_read() returns json language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Veuillez vous connecter.'; end if;
  update team_msgs set read_at = now() where member = auth.uid() and kind <> 'membre' and read_at is null;
  return (select coalesce(json_agg(x order by x.id), '[]') from (
    select id, kind, body, created_at as at, read_at is not null as seen from team_msgs where member = auth.uid() order by id desc limit 200) x);
end $$;
create function public.team_send(p_body text, p_topic text default null) returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); t text := trim(p_body); s text; danger boolean; viol boolean; ring boolean;
begin
  if me is null then raise exception 'Veuillez vous connecter.'; end if;
  if not exists (select 1 from profiles where id = me and not coalesce(excluded, false)) then raise exception 'Votre compte ne permet pas d''écrire.'; end if;
  if char_length(t) not between 1 and 3000 then raise exception 'Message vide ou trop long.'; end if;
  -- pas de limite de messages, seulement une protection contre les robots
  if (select count(*) from team_msgs where member = me and kind = 'membre' and created_at > now() - interval '1 minute') >= 30 then raise exception 'Doucement : attendez un peu avant d''écrire.'; end if;
  s := replace(lower(t), '’', '''');
  danger := s ~ '(suicid|me tuer|me pendre|en finir|(envie|veux|voudrais|préfère|prefere) (de )?(mourir|crever)|(plus|pas) (envie|la force|le courage) de vivre|veux plus vivre|me faire du mal|me fais du mal|fin à mes jours|fin a mes jours|mieux sans moi|scarifi)';
  viol := s ~ '((il|elle|mari|femme|conjoint|copain|copine|père|pere|mère|mere|ex) (me|m''a|nous) ?(frappe|bat|tape|étrangle|etrangle|viole|menace|frappé)|m''a (frappé|violé|battu|étranglé)|violée?\M|violences? conjugale)';
  -- un seul email à l'équipe par heure et par conversation, sauf urgence
  ring := danger or viol or not exists (select 1 from team_threads where member = me and waiting and last_at > now() - interval '1 hour');
  insert into team_threads(member, topic, urgent) values (me, left(p_topic, 40), danger or viol)
    on conflict (member) do update set topic = coalesce(excluded.topic, team_threads.topic), waiting = true, last_at = now(), urgent = team_threads.urgent or excluded.urgent;
  insert into team_msgs(member, kind, by_user, body, mail) values (me, 'membre', me, t, ring);
  if danger and not exists (select 1 from team_msgs where member = me and kind = 'auto' and body like '%3114%' and created_at > now() - interval '30 minutes') then
    insert into team_msgs(member, kind, body) values (me, 'auto', 'Ce que vous vivez compte, et vous n''êtes pas seul. Pour parler à quelqu''un tout de suite : appelez le 3114, gratuit, jour et nuit. Si vous êtes en danger maintenant : le 15 ou le 112. Si vous le pouvez, prévenez aussi un proche. L''équipe Confia va lire votre message, mais elle ne remplace pas ces secours et peut mettre du temps à répondre.');
  end if;
  if viol and not exists (select 1 from team_msgs where member = me and kind = 'auto' and body like '%3919%' and created_at > now() - interval '30 minutes') then
    insert into team_msgs(member, kind, body) values (me, 'auto', 'Vous n''y êtes pour rien, et de l''aide existe. En danger maintenant : appelez le 17, ou envoyez un SMS au 114 si vous ne pouvez pas parler. Pour être écouté et conseillé : le 3919, gratuit, jour et nuit. L''équipe Confia va lire votre message, mais elle ne remplace pas ces secours.');
  end if;
end $$;
create function public.team_badge() returns json language sql stable security definer set search_path = public as $$
  select json_build_object('mine', (select count(*) from team_msgs where member = auth.uid() and kind = 'equipe' and read_at is null),
    'team', is_team(), 'waiting', case when is_team() then (select count(*) from team_threads where waiting) else 0 end) $$;

-- ── Côté équipe ──
create function public.team_inbox() returns json language plpgsql stable security definer set search_path = public as $$
begin
  perform t_need_team();
  return (select coalesce(json_agg(x.j order by x.waiting desc, x.u desc, x.last_at desc), '[]') from (
    select t.waiting, (t.urgent and t.waiting) as u, t.last_at, t_who(t.member) || jsonb_build_object('h', replace(t.h::text, '-', ''), 'topic', t.topic, 'waiting', t.waiting, 'urgent', t.urgent and t.waiting, 'at', t.last_at,
      'last', (select left(body, 120) from team_msgs m where m.member = t.member and kind <> 'auto' order by id desc limit 1)) as j
    from team_threads t order by t.waiting desc, t.last_at desc limit 200) x);
end $$;
create function public.t_member(p_h text) returns uuid language plpgsql stable security definer set search_path = public as $$
declare r uuid; begin
  perform t_need_team();
  select member into r from team_threads where h = p_h::uuid;
  if r is null then raise exception 'Conversation introuvable.'; end if; return r;
exception when invalid_text_representation then raise exception 'Conversation introuvable.'; end $$;
create function public.team_thread(p_h text) returns json language plpgsql security definer set search_path = public as $$
declare o uuid := t_member(p_h);
begin
  update team_msgs set read_at = now() where member = o and kind = 'membre' and read_at is null;
  return (select t_who(o) || jsonb_build_object('topic', topic, 'waiting', waiting, 'urgent', urgent and waiting, 'list', (select coalesce(json_agg(x order by x.id), '[]') from (
    select id, kind, body, created_at as at, read_at is not null as seen, case when kind = 'equipe' then t_who(by_user) ->> 'p' end as by from team_msgs where member = o order by id desc limit 200) x)) from team_threads where member = o);
end $$;
create function public.team_reply(p_h text, p_body text) returns void language plpgsql security definer set search_path = public as $$
declare o uuid := t_member(p_h); t text := trim(p_body);
begin
  if char_length(t) not between 1 and 3000 then raise exception 'Message vide ou trop long.'; end if;
  -- un seul email tant que le membre n'a pas lu
  insert into team_msgs(member, kind, by_user, body, mail) values (o, 'equipe', auth.uid(), t,
    not exists (select 1 from team_msgs where member = o and kind = 'equipe' and read_at is null));
  update team_threads set waiting = false, urgent = false, last_at = now() where member = o;
end $$;
create function public.team_done(p_h text) returns void language plpgsql security definer set search_path = public as $$
declare o uuid := t_member(p_h);
begin update team_threads set waiting = false, urgent = false where member = o; end $$;

-- ── Aidants : seul l'administrateur en ajoute ou en retire ──
create function public.helpers_list() returns json language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  return (select coalesce(json_agg(t_who(user_id) order by added_at), '[]') from team_helpers);
end $$;
create function public.helper_set(p_pseudo text, p_on boolean) returns void language plpgsql security definer set search_path = public as $$
declare o uuid;
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  select user_id into o from community_profiles where lower(pseudo) = lower(trim(p_pseudo));
  if o is null then raise exception 'Aucun membre avec ce pseudo.'; end if;
  if p_on then
    if not exists (select 1 from profiles where id = o and id_verified and not coalesce(excluded, false)) then raise exception 'Cette personne doit d''abord faire vérifier son identité.'; end if;
    insert into team_helpers(user_id) values (o) on conflict do nothing;
  else delete from team_helpers where user_id = o; end if;
end $$;

create trigger notify_team_new after insert on public.team_msgs for each row when (new.mail and new.kind = 'membre') execute function public.notify_ping('team_new');
create trigger notify_team_reply after insert on public.team_msgs for each row when (new.mail and new.kind = 'equipe') execute function public.notify_ping('team_reply');

revoke execute on function public.is_team(), public.t_need_team(), public.t_who(uuid), public.t_member(text) from public, anon, authenticated;
revoke execute on function public.team_read(), public.team_send(text, text), public.team_badge(), public.team_inbox(), public.team_thread(text), public.team_reply(text, text), public.team_done(text), public.helpers_list(), public.helper_set(text, boolean) from public, anon;
grant execute on function public.team_read(), public.team_send(text, text), public.team_badge(), public.team_inbox(), public.team_thread(text), public.team_reply(text, text), public.team_done(text), public.helpers_list(), public.helper_set(text, boolean) to authenticated;
