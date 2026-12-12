create table if not exists public.login_attempts (
  fingerprint text primary key,
  window_start timestamptz not null,
  requests integer not null check (requests > 0)
);

alter table public.login_attempts enable row level security;
revoke all on public.login_attempts from anon, authenticated;
grant select, insert, update, delete on public.login_attempts to service_role;

create or replace function public.allow_login_attempt(p_fingerprint text)
returns boolean language sql set search_path = '' as $$
  with accepted as (
    insert into public.login_attempts as attempts (fingerprint, window_start, requests)
    values (p_fingerprint, statement_timestamp(), 1)
    on conflict (fingerprint) do update
      set requests = case when attempts.window_start <= statement_timestamp() - interval '5 minutes'
                          then 1 else attempts.requests + 1 end,
          window_start = case when attempts.window_start <= statement_timestamp() - interval '5 minutes'
                              then statement_timestamp() else attempts.window_start end
      where attempts.requests < 10 or attempts.window_start <= statement_timestamp() - interval '5 minutes'
    returning 1
  )
  select exists(select 1 from accepted);
$$;
revoke all on function public.allow_login_attempt(text) from public, anon, authenticated;
grant execute on function public.allow_login_attempt(text) to service_role;
