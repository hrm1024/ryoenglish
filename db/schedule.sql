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
      and jobid in (select jobid from cron.job where jobname in ('ryo-finalize-exams', 'ryo-prune-cron-history'))$$
);
