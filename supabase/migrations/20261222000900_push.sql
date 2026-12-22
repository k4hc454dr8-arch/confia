-- Notifications sur le téléphone (Web Push)
create table public.push_subs (
  endpoint text primary key check (char_length(endpoint) < 1000),
  user_id uuid not null references public.profiles(id) on delete cascade,
  p256dh text not null, auth text not null,
  created_at timestamptz not null default now(), last_at timestamptz, last_status int, tested_at timestamptz
);
create index on public.push_subs (user_id);
alter table public.push_subs enable row level security;
revoke all on public.push_subs from anon, authenticated;

create function public.push_key() returns text language sql stable security definer set search_path = public as $$
  select value from app_config where key = 'vapid_public' $$;
create function public.push_save(p_endpoint text, p_p256dh text, p_auth text) returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Veuillez vous connecter.'; end if;
  -- seulement les services officiels d'Apple, Google, Mozilla et Microsoft
  if p_endpoint !~ '^https://([a-z0-9-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)/[^\s]+$'
    or p_p256dh !~ '^[A-Za-z0-9_-]{87}$' or p_auth !~ '^[A-Za-z0-9_-]{22}$' then raise exception 'Ce téléphone ne peut pas recevoir de notifications.'; end if;
  insert into push_subs(endpoint, user_id, p256dh, auth) values (p_endpoint, auth.uid(), p_p256dh, p_auth)
    on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
  delete from push_subs where user_id = auth.uid() and endpoint not in (select endpoint from push_subs where user_id = auth.uid() order by created_at desc limit 8);
end $$;
create function public.push_drop(p_endpoint text) returns void language sql security definer set search_path = public as $$
  delete from push_subs where endpoint = p_endpoint and user_id = auth.uid() $$;

create function public.notify_call(b jsonb) returns void language sql security definer set search_path = public as $$
  select net.http_post(url := 'https://bsdmkjthbebklbwfgbph.supabase.co/functions/v1/notify',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select value from app_config where key = 'cron_secret')),
    body := b, timeout_milliseconds := 60000) $$;
create function public.push_test() returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from push_subs where user_id = auth.uid()) then raise exception 'Activez d''abord les notifications.'; end if;
  if exists (select 1 from push_subs where user_id = auth.uid() and tested_at > now() - interval '10 seconds') then raise exception 'Attendez quelques secondes.'; end if;
  update push_subs set tested_at = now() where user_id = auth.uid();
  perform notify_call(jsonb_build_object('type', 'push_test', 'id', auth.uid()));
end $$;

create function public.notify_friend() returns trigger language plpgsql security definer set search_path = public as $$
declare o uuid := case when new.a = new.asked_by then new.b else new.a end;
begin
  if tg_op = 'INSERT' and not new.accepted then perform notify_call(jsonb_build_object('type', 'friend_ask', 'by', new.asked_by, 'to', o));
  elsif tg_op = 'UPDATE' and new.accepted and not old.accepted then perform notify_call(jsonb_build_object('type', 'friend_ok', 'by', new.asked_by, 'to', o)); end if;
  return new;
end $$;
create trigger notify_friend after insert or update on public.friendships for each row execute function public.notify_friend();
create trigger notify_dm after insert on public.dms for each row execute function public.notify_ping('dm');
create trigger notify_job_started after update of started_at on public.jobs for each row when (old.started_at is null and new.started_at is not null) execute function public.notify_ping('job_started');
create trigger notify_offer_refused after update of status on public.offers for each row when (new.status = 'refused' and old.status = 'pending') execute function public.notify_ping('offer_refused');
create trigger notify_address after update of address_status on public.profiles_private for each row
  when (new.address_status is distinct from old.address_status and new.address_status in ('ok', 'rejected')) execute function public.notify_ping('address');
-- Mon Confia : une notification à chaque message (l'email reste limité à un par échange)
drop trigger notify_team_new on public.team_msgs;
drop trigger notify_team_reply on public.team_msgs;
create trigger notify_team_new after insert on public.team_msgs for each row when (new.kind = 'membre') execute function public.notify_ping('team_new');
create trigger notify_team_reply after insert on public.team_msgs for each row when (new.kind = 'equipe') execute function public.notify_ping('team_reply');

revoke execute on function public.notify_call(jsonb), public.notify_friend() from public, anon, authenticated;
revoke execute on function public.push_key(), public.push_save(text, text, text), public.push_drop(text), public.push_test() from public, anon;
grant execute on function public.push_key(), public.push_save(text, text, text), public.push_drop(text), public.push_test() to authenticated;
