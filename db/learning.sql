alter table public.entries add column if not exists ipa text not null default '';
alter table public.entries add column if not exists part_of_speech text not null default '';
alter table public.entries add column if not exists example_translation text not null default '';
alter table public.entries add column if not exists study_explanation text not null default '';
alter table public.entries add column if not exists memory_hint text not null default '';

create table if not exists public.learning_sessions (
  id uuid primary key default gen_random_uuid(),
  learner uuid not null references public.app_users(id),
  mode text not null check (mode in ('memorize', 'weak')),
  source text not null check (source in ('today', 'range', 'weak', 'unlearned')),
  scope_numbers integer[] not null check (cardinality(scope_numbers) > 0),
  batch_size integer not null check (batch_size in (5, 10, 15, 20)),
  status text not null default 'active' check (status in ('active', 'complete')),
  state jsonb not null,
  covered_numbers integer[] not null default '{}',
  miss_counts jsonb not null default '{}',
  revision integer not null default 0,
  started_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz
);
create index if not exists learning_sessions_learner_updated on public.learning_sessions(learner, updated_at desc);
alter table public.learning_sessions enable row level security;
revoke all on public.learning_sessions from anon, authenticated;
grant select, insert, update, delete on public.learning_sessions to service_role;

create or replace function public.save_learning_session(
  p_id uuid, p_learner uuid, p_revision integer, p_state jsonb,
  p_covered integer[], p_misses jsonb, p_complete boolean
) returns setof public.learning_sessions language sql set search_path = '' as $$
  update public.learning_sessions as s set
    state = p_state,
    covered_numbers = p_covered,
    miss_counts = p_misses,
    status = case when p_complete then 'complete' else 'active' end,
    completed_at = case when p_complete then coalesce(s.completed_at, clock_timestamp()) else null end,
    updated_at = clock_timestamp(),
    revision = s.revision + 1
  where s.id = p_id and s.learner = p_learner and s.revision = p_revision and s.status = 'active'
  returning s.*;
$$;
revoke all on function public.save_learning_session(uuid,uuid,integer,jsonb,integer[],jsonb,boolean) from public, anon, authenticated;
grant execute on function public.save_learning_session(uuid,uuid,integer,jsonb,integer[],jsonb,boolean) to service_role;
