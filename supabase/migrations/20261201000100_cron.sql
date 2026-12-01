-- Supabase Cron: drive the workflow engine every minute, independent of any browser or developer machine.
-- Requires the pg_cron and pg_net extensions (enable them in Supabase: Database -> Extensions).
-- Before running, store two secrets in Supabase Vault (SQL editor):
--   select vault.create_secret('https://YOUR-APP.vercel.app', 'app_url');
--   select vault.create_secret('YOUR_CRON_SECRET', 'cron_secret');
-- This migration is skipped automatically on plain Postgres (local tests).

do $outer$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron')
     or not exists (select 1 from pg_available_extensions where name = 'pg_net') then
    raise notice 'pg_cron/pg_net not available - skipping cron schedule (local Postgres).';
    return;
  end if;

  create extension if not exists pg_cron;
  create extension if not exists pg_net;

  perform cron.unschedule(jobid) from cron.job where jobname = 'glowleaf-engine-tick';

  perform cron.schedule(
    'glowleaf-engine-tick',
    '* * * * *',
    $cron$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'app_url') || '/api/cron/tick',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
        body := '{"source":"supabase-cron"}'::jsonb,
        timeout_milliseconds := 55000
      );
    $cron$
  );
end
$outer$;
