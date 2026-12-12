-- Run after schema.sql in the Supabase SQL Editor.
create extension if not exists pg_cron;
select cron.schedule(
  'ryo-finalize-exams',
  '15 seconds',
  'select public.finalize_expired_exams()'
);
select cron.schedule(
  'ryo-prune-cron-history',
  '20 18 * * *',
  $$delete from cron.job_run_details
    where start_time < now() - interval '7 days'
      and jobid in (select jobid from cron.job where jobname in ('ryo-finalize-exams', 'ryo-prune-cron-history', 'ryo-prune-login-limits'))$$
);
select cron.schedule(
  'ryo-prune-login-limits',
  '10 * * * *',
  $$delete from public.login_attempts where window_start < clock_timestamp() - interval '1 hour'$$
);
