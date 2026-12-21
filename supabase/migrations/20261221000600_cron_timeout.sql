-- Laisse 60 s au serveur pour répondre (démarrage à froid)
select cron.unschedule('confia-release-due');
select cron.schedule('confia-release-due', '*/15 * * * *', $job$
  select net.http_post(
    url := 'https://bsdmkjthbebklbwfgbph.supabase.co/functions/v1/release-due',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select value from public.app_config where key = 'cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$job$);
