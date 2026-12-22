-- Communauté : chat public, amis, messages privés, blocage, signalements, ConfiaBot.
-- Aucune table n'est lisible directement : tout passe par des fonctions qui ne montrent que le pseudo (jamais l'identifiant ni le vrai nom).
alter table public.community_profiles add column if not exists muted_until timestamptz;

create table public.chat_messages (
  id bigint generated always as identity primary key,
  author uuid references public.profiles(id) on delete cascade, -- null = ConfiaBot
  body text not null check (char_length(body) between 1 and 500),
  mission_id bigint references public.missions(id) on delete set null,
  created_at timestamptz not null default now(),
  hidden boolean not null default false
);
create index on public.chat_messages (created_at desc);
create table public.friendships (
  a uuid not null references public.profiles(id) on delete cascade,
  b uuid not null references public.profiles(id) on delete cascade,
  asked_by uuid not null, accepted boolean not null default false, created_at timestamptz not null default now(),
  primary key (a, b), check (a < b)
);
create index on public.friendships (b);
create table public.dms (
  id bigint generated always as identity primary key,
  sender uuid not null references public.profiles(id) on delete cascade,
  receiver uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  mission_id bigint references public.missions(id) on delete set null,
  created_at timestamptz not null default now(), read_at timestamptz
);
create index on public.dms (receiver, sender, id);
create index on public.dms (sender, receiver, id);
create table public.blocks (
  blocker uuid not null references public.profiles(id) on delete cascade,
  blocked uuid not null references public.profiles(id) on delete cascade,
  primary key (blocker, blocked)
);
create table public.reports (
  id bigint generated always as identity primary key,
  reporter uuid not null references public.profiles(id) on delete cascade,
  target uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('chat','dm','membre')), ref text not null,
  excerpt text, reason text not null check (char_length(reason) between 3 and 300),
  closed boolean not null default false, created_at timestamptz not null default now(),
  unique (reporter, kind, ref)
);
create table public.bot_lines (id int generated always as identity primary key, body text not null, used_at timestamptz);
alter table public.chat_messages enable row level security;
alter table public.friendships enable row level security;
alter table public.dms enable row level security;
alter table public.blocks enable row level security;
alter table public.reports enable row level security;
alter table public.bot_lines enable row level security;
revoke all on public.chat_messages, public.friendships, public.dms, public.blocks, public.reports, public.bot_lines from anon, authenticated;

-- ── Outils internes ──
create or replace function public.c_member(u uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from community_profiles c join profiles p on p.id = c.user_id
    where c.user_id = u and c.joined and not coalesce(p.excluded, false) and (c.muted_until is null or c.muted_until < now())) $$;
create or replace function public.c_uid(h text) returns uuid language plpgsql stable security definer set search_path = public as $$
declare r uuid; begin
  select user_id into r from community_profiles where handle = h::uuid;
  if r is null then raise exception 'Membre introuvable.'; end if; return r;
exception when invalid_text_representation then raise exception 'Membre introuvable.'; end $$;
create or replace function public.c_blocked(x uuid, y uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from blocks where (blocker = x and blocked = y) or (blocker = y and blocked = x)) $$;
create or replace function public.c_friends(x uuid, y uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from friendships where a = least(x, y) and b = greatest(x, y) and accepted) $$;
-- Le niveau remplace le score exact, qui permettrait de retrouver le vrai profil
create or replace function public.c_card(u uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('h', replace(c.handle::text, '-', ''), 'p', c.pseudo, 'a', c.avatar, 'city', c.city, 'likes', to_jsonb(c.interests), 'lvl', 1 + p.score / 500000)
  from community_profiles c join profiles p on p.id = c.user_id where c.user_id = u $$;
create or replace function public.c_mission(m bigint) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', id, 'title', title, 'price', price_cents, 'city', city, 'open', status = 'open' and slot_end > now()) from missions where id = m $$;
create or replace function public.c_need_member() returns uuid language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Veuillez vous connecter.'; end if;
  if not c_member(auth.uid()) then
    if exists (select 1 from community_profiles where user_id = auth.uid() and muted_until > now()) then raise exception 'Votre accès à la communauté est suspendu.'; end if;
    raise exception 'Rejoignez d''abord la communauté.';
  end if;
  return auth.uid();
end $$;

-- ── Chat public ──
create or replace function public.chat_read() returns json language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(x order by x.id), '[]') from (
    select m.id, m.body, m.created_at as at, m.author is null as bot, m.author = auth.uid() as mine, c_mission(m.mission_id) as mission,
      case when m.author is null then null when auth.uid() is null then c_card(m.author) - 'h' - 'city' - 'likes' else c_card(m.author) end as who
    from chat_messages m
    where not m.hidden and (m.author is null or exists (select 1 from community_profiles c where c.user_id = m.author and c.joined))
      and (auth.uid() is null or m.author is null or not c_blocked(auth.uid(), m.author))
    order by m.id desc limit 60) x $$;
create or replace function public.chat_send(p_body text, p_mission bigint default null) returns void language plpgsql security definer set search_path = public as $$
declare me uuid := c_need_member(); t text := trim(p_body);
begin
  if char_length(t) not between 1 and 500 then raise exception 'Message vide ou trop long (500 caractères maximum).'; end if;
  if t ~* '(https?://|www\.|[[:alnum:]-]+\.(com|fr|net|org|io|me|gg|ru|xyz)\M|[[:alnum:]._-]+@[[:alnum:]-]+)' or t ~ '(\+?\d[\s./-]*){9,}' then
    raise exception 'Pas de lien, d''email ni de numéro de téléphone dans le chat public.'; end if;
  if t ~* '\m(connard|connasse|salope|pute|putes|encul[ée]s?|nique|n[eè]gres?|bougnoules?|youpins?|p[ée]dale|escorte?s?|plan cul|nudes?|prostitu[ée]?e?s?)\M' then
    raise exception 'Ce message contient un mot interdit. Restez respectueux.'; end if;
  if (select count(*) from chat_messages where author = me and created_at > now() - interval '1 minute') >= 10
    or exists (select 1 from chat_messages where author = me and created_at > now() - interval '1 second') then raise exception 'Doucement : attendez un peu avant d''écrire.'; end if;
  insert into chat_messages(author, body, mission_id) values (me, t, p_mission);
end $$;
create or replace function public.chat_delete(p_id bigint) returns void language plpgsql security definer set search_path = public as $$
begin update chat_messages set hidden = true where id = p_id and (author = auth.uid() or is_admin()); end $$;

-- ── Membres et amis ──
create or replace function public.c_link(x uuid, y uuid) returns text language sql stable security definer set search_path = public as $$
  select coalesce((select case when accepted then 'ami' when asked_by = x then 'envoyee' else 'recue' end from friendships where a = least(x, y) and b = greatest(x, y)), 'aucun') $$;
create or replace function public.members_find(p_city text, p_like text) returns json language plpgsql stable security definer set search_path = public as $$
declare me uuid := c_need_member();
begin
  return (select coalesce(json_agg(x.j), '[]') from (
    select c_card(c.user_id) || jsonb_build_object('link', c_link(me, c.user_id)) as j
    from community_profiles c join profiles p on p.id = c.user_id
    where c.user_id <> me and c_member(c.user_id) and not c_blocked(me, c.user_id)
      and (coalesce(trim(p_city), '') = '' or position(lower(trim(p_city)) in lower(coalesce(c.city, ''))) > 0)
      and (coalesce(p_like, '') = '' or p_like = any (c.interests))
    order by p.score desc, c.created_at desc limit 50) x);
end $$;
create or replace function public.friend_request(p_h text) returns text language plpgsql security definer set search_path = public as $$
declare me uuid := c_need_member(); o uuid := c_uid(p_h); l text;
begin
  if o = me or not c_member(o) or c_blocked(me, o) then raise exception 'Demande impossible.'; end if;
  l := c_link(me, o);
  if l = 'recue' then update friendships set accepted = true where a = least(me, o) and b = greatest(me, o); return 'ami'; end if;
  if l <> 'aucun' then return l; end if;
  if (select count(*) from friendships where asked_by = me and created_at > now() - interval '1 day') >= 30 then raise exception 'Trop de demandes aujourd''hui. Réessayez demain.'; end if;
  insert into friendships(a, b, asked_by) values (least(me, o), greatest(me, o), me) on conflict do nothing;
  return 'envoyee';
end $$;
create or replace function public.friend_answer(p_h text, p_ok boolean) returns void language plpgsql security definer set search_path = public as $$
declare me uuid := c_need_member(); o uuid := c_uid(p_h);
begin
  if p_ok then update friendships set accepted = true where a = least(me, o) and b = greatest(me, o) and asked_by = o;
  else delete from friendships where a = least(me, o) and b = greatest(me, o) and asked_by = o and not accepted; end if;
end $$;
-- Retirer un ami efface aussi la conversation, des deux côtés
create or replace function public.friend_remove(p_h text) returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); o uuid := c_uid(p_h);
begin
  delete from friendships where a = least(me, o) and b = greatest(me, o);
  if found then delete from dms where (sender = me and receiver = o) or (sender = o and receiver = me); end if;
end $$;
create or replace function public.friends_list() returns json language plpgsql stable security definer set search_path = public as $$
declare me uuid := c_need_member();
begin
  return (select coalesce(json_agg(x.j order by x.at desc nulls last), '[]') from (
    select c_card(f.o) || jsonb_build_object('link', c_link(me, f.o), 'last', d.body, 'at', d.created_at,
      'unread', (select count(*) from dms where sender = f.o and receiver = me and read_at is null)) as j, coalesce(d.created_at, f.created_at) as at
    from (select case when a = me then b else a end as o, created_at from friendships where a = me or b = me) f
    left join lateral (select body, created_at from dms where (sender = me and receiver = f.o) or (sender = f.o and receiver = me) order by id desc limit 1) d on true
    where not c_blocked(me, f.o) and exists (select 1 from community_profiles c where c.user_id = f.o and c.joined)) x);
end $$;
create or replace function public.community_badge() returns int language sql stable security definer set search_path = public as $$
  select (select count(*) from dms where receiver = auth.uid() and read_at is null and not c_blocked(sender, receiver))::int
    + (select count(*) from friendships where (a = auth.uid() or b = auth.uid()) and asked_by <> auth.uid() and not accepted and not c_blocked(a, b))::int $$;

-- ── Messages privés (entre amis seulement) ──
create or replace function public.dm_read(p_h text) returns json language plpgsql security definer set search_path = public as $$
declare me uuid := c_need_member(); o uuid := c_uid(p_h);
begin
  if not c_friends(me, o) or c_blocked(me, o) then raise exception 'Vous devez être amis pour discuter en privé.'; end if;
  update dms set read_at = now() where sender = o and receiver = me and read_at is null;
  return json_build_object('who', c_card(o), 'list', (select coalesce(json_agg(x order by x.id), '[]') from (
    select id, body, created_at as at, sender = me as mine, read_at is not null as seen, c_mission(mission_id) as mission from dms
    where (sender = me and receiver = o) or (sender = o and receiver = me) order by id desc limit 100) x));
end $$;
create or replace function public.dm_send(p_h text, p_body text, p_mission bigint default null) returns void language plpgsql security definer set search_path = public as $$
declare me uuid := c_need_member(); o uuid := c_uid(p_h); t text := trim(p_body);
begin
  if not c_friends(me, o) or c_blocked(me, o) then raise exception 'Vous devez être amis pour discuter en privé.'; end if;
  if char_length(t) not between 1 and 1000 then raise exception 'Message vide ou trop long.'; end if;
  if (select count(*) from dms where sender = me and created_at > now() - interval '1 minute') >= 30 then raise exception 'Doucement : attendez un peu avant d''écrire.'; end if;
  insert into dms(sender, receiver, body, mission_id) values (me, o, t, p_mission);
end $$;

-- ── Bloquer, signaler, modérer ──
create or replace function public.member_block(p_h text) returns void language plpgsql security definer set search_path = public as $$
declare o uuid := c_uid(p_h);
begin
  if auth.uid() is null or o = auth.uid() then raise exception 'Action impossible.'; end if;
  insert into blocks values (auth.uid(), o) on conflict do nothing;
  delete from friendships where a = least(auth.uid(), o) and b = greatest(auth.uid(), o);
end $$;
create or replace function public.member_unblock(p_h text) returns void language sql security definer set search_path = public as $$
  delete from blocks where blocker = auth.uid() and blocked = c_uid(p_h) $$;
create or replace function public.my_blocks() returns json language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(c_card(blocked)), '[]') from blocks where blocker = auth.uid() $$;
create or replace function public.member_report(p_kind text, p_ref text, p_reason text) returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); o uuid; x text;
begin
  if me is null then raise exception 'Veuillez vous connecter.'; end if;
  if p_kind = 'chat' then select author, body into o, x from chat_messages where id = p_ref::bigint;
  elsif p_kind = 'dm' then select sender, body into o, x from dms where id = p_ref::bigint and receiver = me;
  else o := c_uid(p_ref); end if;
  if o is null or o = me then raise exception 'Signalement impossible.'; end if;
  insert into reports(reporter, target, kind, ref, excerpt, reason) values (me, o, p_kind, p_ref, x, left(trim(p_reason), 300)) on conflict do nothing;
  -- trois personnes différentes : le message est caché en attendant la modération
  if p_kind = 'chat' and (select count(*) from reports where kind = 'chat' and ref = p_ref) >= 3 then update chat_messages set hidden = true where id = p_ref::bigint; end if;
end $$;
create or replace function public.reports_list() returns json language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  return (select coalesce(json_agg(json_build_object('id', r.id, 'kind', r.kind, 'excerpt', r.excerpt, 'reason', r.reason, 'at', r.created_at,
    'who', c_card(r.target), 'user', r.target, 'total', (select count(*) from reports z where z.target = r.target)) order by r.id), '[]') from reports r where not closed);
end $$;
create or replace function public.report_close(p_id bigint, p_action text) returns void language plpgsql security definer set search_path = public as $$
declare r reports;
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  select * into r from reports where id = p_id;
  if p_action in ('supprimer', 'suspendre', 'exclure') and r.kind = 'chat' then update chat_messages set hidden = true where id = r.ref::bigint; end if;
  if p_action = 'suspendre' then update community_profiles set muted_until = now() + interval '7 days' where user_id = r.target; end if;
  if p_action = 'exclure' then update community_profiles set muted_until = 'infinity' where user_id = r.target; end if;
  if p_action = 'rien' and r.kind = 'chat' then update chat_messages set hidden = false where id = r.ref::bigint; end if;
  update reports set closed = true where id = p_id or (kind = r.kind and ref = r.ref);
end $$;
create trigger notify_report after insert on public.reports for each row execute function public.notify_ping('report');

-- ── ConfiaBot : relance le chat quand il est calme (2 h sans message, de 8 h à 22 h, jamais plus de 3 fois de suite) ──
create or replace function public.chat_bot() returns void language plpgsql security definer set search_path = public as $$
declare l bot_lines;
begin
  if extract(hour from now() at time zone 'Europe/Paris') not between 8 and 21 then return; end if;
  if exists (select 1 from chat_messages where created_at > now() - interval '2 hours') then return; end if;
  if (select count(*) from (select author from chat_messages order by id desc limit 3) z where author is null) = 3 then return; end if;
  select * into l from bot_lines order by used_at nulls first, random() limit 1;
  if l.id is null then return; end if;
  insert into chat_messages(body) values (l.body);
  update bot_lines set used_at = now() where id = l.id;
end $$;
insert into public.bot_lines(body) values
('Quel petit service a changé votre journée récemment ?'),('Quelle est la meilleure recette pour un soir de flemme ?'),('Quel coin de votre ville mérite d''être plus connu ?'),
('Qu''est-ce qui vous a fait sourire aujourd''hui ?'),('Si vous aviez une heure de plus par jour, vous en feriez quoi ?'),('Quelle chanson vous met de bonne humeur à tous les coups ?'),
('Quelle compétence aimeriez-vous apprendre cette année ?'),('Plutôt lever tôt ou coucher tard ?'),('Quel est votre plat d''enfance préféré ?'),('Quel film pouvez-vous revoir sans vous lasser ?'),
('Une bonne nouvelle à partager, même toute petite ?'),('Quelle est la tâche de la maison que vous repoussez toujours ?'),('Quel conseil donneriez-vous à quelqu''un qui vient d''emménager ?'),('Montagne, mer ou campagne ?'),
('Quel est votre truc pour vous motiver à ranger ?'),('Quelle sortie gratuite conseillez-vous près de chez vous ?'),('Qui vous a aidé cette année et mérite un merci ?'),('Quel jeu de société met tout le monde d''accord ?'),
('Café, thé ou chocolat chaud ?'),('Quelle odeur vous rappelle votre enfance ?'),('Quel métier rêviez-vous de faire petit ?'),('Quelle est votre astuce pour faire des économies au quotidien ?'),
('Si vous pouviez dîner avec n''importe qui, ce serait qui ?'),('Quel livre vous a marqué ?'),('Quel est le plus beau compliment qu''on vous ait fait ?'),('Quelle plante survit chez vous, même oubliée ?'),
('Quelle est votre balade préférée du dimanche ?'),('Une chose que vous savez réparer vous-même ?'),('Qu''est-ce qui rend un voisin formidable ?'),('Quel plat ne ratez-vous jamais ?'),
('Quel est votre meilleur souvenir de vacances ?'),('Chien, chat, ou autre chose ?'),('Quelle habitude vous fait du bien ?'),('Quel objet ne quitte jamais votre sac ?'),
('Quelle est la dernière chose que vous avez apprise ?'),('Quel marché ou petit commerce recommandez-vous ?'),('Quel sport essayeriez-vous si vous osiez ?'),('Votre dessert préféré, sans hésiter ?'),
('Qu''aimez-vous le plus dans votre quartier ?'),('Quelle série conseillez-vous en ce moment ?'),('Quel service aimeriez-vous pouvoir demander plus facilement ?'),('Une astuce de ménage qui marche vraiment ?'),
('Quel instrument aimeriez-vous savoir jouer ?'),('Quel est votre endroit pour vous détendre ?'),('Quel talent caché avez-vous ?'),('Quel petit plaisir vous offrez-vous le week-end ?'),
('Quelle tradition de famille gardez-vous ?'),('Si votre journée était une météo, ce serait laquelle ?'),('Quel projet aimeriez-vous commencer bientôt ?'),('Quel bon geste faites-vous pour la planète ?'),
('Quelle appli utilisez-vous le plus, à part Confia ?'),('Quel cadeau vous a le plus touché ?'),('Plutôt playlist ou silence pour travailler ?'),('Quel est le meilleur conseil que vous ayez reçu ?'),
('Quelle saison vous ressemble ?'),('Quelqu''un cherche un partenaire de marche ou de sport ?'),('Que cuisinez-vous quand le frigo est presque vide ?'),('Quel mot vous fait rire ?'),
('Qu''est-ce qui vous a rendu fier dernièrement ?'),('Bienvenue aux nouveaux ! Une passion pour vous présenter ?');
insert into public.chat_messages(body) values ('Bienvenue dans la communauté Confia ! Je suis ConfiaBot, un robot. Présentez-vous en une passion : qui commence ?');

-- ── Qui peut appeler quoi ──
revoke execute on function public.c_member(uuid), public.c_uid(text), public.c_blocked(uuid, uuid), public.c_friends(uuid, uuid), public.c_card(uuid), public.c_mission(bigint),
  public.c_need_member(), public.c_link(uuid, uuid), public.chat_bot() from public, anon, authenticated;
revoke execute on function public.chat_send(text, bigint), public.chat_delete(bigint), public.members_find(text, text), public.friend_request(text), public.friend_answer(text, boolean),
  public.friend_remove(text), public.friends_list(), public.community_badge(), public.dm_read(text), public.dm_send(text, text, bigint), public.member_block(text), public.member_unblock(text),
  public.my_blocks(), public.member_report(text, text, text), public.reports_list(), public.report_close(bigint, text) from public, anon;
grant execute on function public.chat_send(text, bigint), public.chat_delete(bigint), public.members_find(text, text), public.friend_request(text), public.friend_answer(text, boolean),
  public.friend_remove(text), public.friends_list(), public.community_badge(), public.dm_read(text), public.dm_send(text, text, bigint), public.member_block(text), public.member_unblock(text),
  public.my_blocks(), public.member_report(text, text, text), public.reports_list(), public.report_close(bigint, text) to authenticated;
revoke execute on function public.chat_read() from public;
grant execute on function public.chat_read() to anon, authenticated;

-- Le chat public est gardé sans limite de durée (choix du 22/12/2026) ; chacun peut supprimer ses messages
select cron.schedule('confia-bot', '7 * * * *', 'select public.chat_bot()');
