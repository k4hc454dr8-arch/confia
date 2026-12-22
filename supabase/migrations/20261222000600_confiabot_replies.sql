-- ConfiaBot répond quand un membre l'appelle dans le chat public (« @ConfiaBot … »)
create table public.bot_replies (
  message_id bigint primary key references public.chat_messages(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index on public.bot_replies (created_at);
alter table public.bot_replies enable row level security;
revoke all on public.bot_replies from anon, authenticated;

create or replace function public.call_confiabot() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
    url := 'https://bsdmkjthbebklbwfgbph.supabase.co/functions/v1/confiabot',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select value from public.app_config where key = 'cron_secret')),
    body := jsonb_build_object('id', new.id), timeout_milliseconds := 60000);
  return new;
end $$;
revoke execute on function public.call_confiabot() from public, anon, authenticated;
create trigger confiabot_called after insert on public.chat_messages for each row
  when (new.author is not null and new.body ~* '@\s*confia\s*bot') execute function public.call_confiabot();
