-- Virement automatique avant la limite de 90 jours de Stripe
alter table public.profiles_private add column if not exists payout_warned_at timestamptz;
select cron.schedule('confia-payout-due', '17 5 * * *', $job$
  select net.http_post(
    url := 'https://bsdmkjthbebklbwfgbph.supabase.co/functions/v1/payout-due',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select value from public.app_config where key = 'cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
$job$);
