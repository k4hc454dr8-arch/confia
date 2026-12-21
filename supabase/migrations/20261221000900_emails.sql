-- Emails automatiques : déclencheurs qui appellent la fonction « notify » (Resend)
alter table public.jobs add column reminded_at timestamptz;
create or replace function public.notify_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare body jsonb;
begin
  if tg_table_name = 'offers' and tg_op = 'INSERT' then body := jsonb_build_object('type', 'offer', 'id', new.id);
  elsif tg_table_name = 'disputes' and tg_op = 'INSERT' then body := jsonb_build_object('type', 'dispute', 'id', new.id);
  elsif tg_table_name = 'jobs' and tg_op = 'INSERT' then body := jsonb_build_object('type', 'job', 'id', new.id);
  elsif tg_table_name = 'jobs' and new.status is distinct from old.status then body := jsonb_build_object('type', 'job', 'id', new.id);
  elsif tg_table_name = 'jobs' and new.reminded_at is distinct from old.reminded_at then body := jsonb_build_object('type', 'reminder', 'id', new.id);
  end if;
  if body is not null then
    perform net.http_post(
      url := 'https://bsdmkjthbebklbwfgbph.supabase.co/functions/v1/notify',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'x-cron-secret', (select value from public.app_config where key = 'cron_secret')),
      body := body, timeout_milliseconds := 60000);
  end if;
  return new;
end $$;
revoke execute on function public.notify_event() from public, anon, authenticated;
create trigger notify_offers after insert on public.offers for each row execute function public.notify_event();
create trigger notify_disputes after insert on public.disputes for each row execute function public.notify_event();
create trigger notify_jobs after insert or update on public.jobs for each row execute function public.notify_event();
