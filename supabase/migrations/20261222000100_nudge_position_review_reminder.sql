-- Relance d'une candidature, contrôle de position des photos, rappel au demandeur avant la fin du délai
alter table public.offers add column if not exists nudged_at timestamptz;
alter table public.jobs add column if not exists position_flag text;
alter table public.jobs add column if not exists review_reminded_at timestamptz;

create or replace function public.nudge_offer(p_offer bigint) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare o offers; m missions; ready timestamptz;
begin
  select * into o from offers where id = p_offer for update;
  if not found or o.worker is distinct from auth.uid() then raise exception 'Candidature introuvable.'; end if;
  select * into m from missions where id = o.mission_id;
  if o.status <> 'pending' or m.status <> 'open' or m.slot_end < now() then raise exception 'Cette candidature n''est plus en attente.'; end if;
  ready := case when o.nudged_at is null then o.created_at + interval '2 hours' else o.nudged_at + interval '24 hours' end;
  if now() < ready then raise exception 'Trop tôt pour relancer : laissez au demandeur le temps de répondre.'; end if;
  update offers set nudged_at = now() where id = o.id;
  return now();
end $$;
revoke execute on function public.nudge_offer(bigint) from public, anon;
grant execute on function public.nudge_offer(bigint) to authenticated;

-- Prévient la fonction d'emails ; le type d'événement est donné par le déclencheur
create or replace function public.notify_ping() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
    url := 'https://bsdmkjthbebklbwfgbph.supabase.co/functions/v1/notify',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select value from public.app_config where key = 'cron_secret')),
    body := jsonb_build_object('type', tg_argv[0], 'id', new.id), timeout_milliseconds := 60000);
  return new;
end $$;
revoke execute on function public.notify_ping() from public, anon, authenticated;
drop trigger if exists notify_offer_nudge on public.offers;
create trigger notify_offer_nudge after update of nudged_at on public.offers
  for each row when (new.nudged_at is distinct from old.nudged_at) execute function public.notify_ping('offer_nudge');
drop trigger if exists notify_review_reminder on public.jobs;
create trigger notify_review_reminder after update of review_reminded_at on public.jobs
  for each row when (new.review_reminded_at is distinct from old.review_reminded_at) execute function public.notify_ping('review_reminder');
