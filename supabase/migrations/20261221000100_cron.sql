-- Paiements automatiques : toutes les 15 minutes, Supabase appelle la fonction release-due
-- qui paie les missions dont le délai de 6 h est passé sans signalement.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- Réglages internes : aucune règle d'accès = illisible depuis l'appli, lisible seulement par le serveur
create table public.app_config (key text primary key, value text not null);
alter table public.app_config enable row level security;
revoke all on public.app_config from anon, authenticated;
insert into public.app_config values ('cron_secret', encode(extensions.gen_random_bytes(24), 'hex'));

select cron.schedule('confia-release-due', '*/15 * * * *', $job$
  select net.http_post(
    url := 'https://bsdmkjthbebklbwfgbph.supabase.co/functions/v1/release-due',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select value from public.app_config where key = 'cron_secret')),
    body := '{}'::jsonb
  );
$job$);
