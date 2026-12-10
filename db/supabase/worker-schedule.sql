-- Growth Intelligence: schedule the background worker from Supabase.
--
-- Run in the Supabase SQL editor AFTER the app is deployed and GI_WORKER_SECRET
-- is set in the hosting platform. Not a migration: it calls the deployed app.
--
-- 1. Store the same worker secret in Supabase Vault (type the value in the SQL
--    editor or the Vault UI; never commit it):
--      select vault.create_secret('<the GI_WORKER_SECRET value>', 'gi_worker_secret');
-- 2. Replace https://YOUR-APP-ORIGIN below with GI_APP_URL, then run this file.
--
-- Every minute, pg_net fires one POST to /api/worker/tick?mode=async. The app
-- answers 202 immediately and runs due jobs for up to GI_TICK_BUDGET_MS after
-- responding. Jobs are leased in the database, so overlapping ticks are safe.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule('gi-worker-tick')
where exists (select 1 from cron.job where jobname = 'gi-worker-tick');

select cron.schedule(
  'gi-worker-tick',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://YOUR-APP-ORIGIN/api/worker/tick?mode=async',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'gi_worker_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  );
  $$
);

-- Check recent calls:   select id, status_code, created from net._http_response order by created desc limit 10;
-- Pause the worker:     select cron.unschedule('gi-worker-tick');
