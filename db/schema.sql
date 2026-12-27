create table if not exists public.app_users (
  id uuid primary key references auth.users on delete cascade,
  role text not null check (role in ('admin', 'learner'))
);

create table if not exists public.entries (
  number integer primary key check (number between 1 and 2020),
  page integer check (page between 1 and 1000),
  word text not null,
  kana text not null default '',
  ipa text not null default '',
  part_of_speech text not null default '',
  answers text[] not null check (cardinality(answers) > 0),
  aliases text[] not null default '{}',
  example text not null default '',
  target text not null default '',
  explanation text not null default '',
  example_translation text not null default '',
  example_translation_targets text[] not null default '{}',
  contextual_meaning text not null default '',
  study_explanation text not null default '',
  memory_hint text not null default '',
  source text not null check (source in ('sample', 'permitted'))
);

alter table public.entries add column if not exists page integer check (page between 1 and 1000);
alter table public.entries add column if not exists ipa text not null default '';
alter table public.entries add column if not exists part_of_speech text not null default '';
alter table public.entries add column if not exists example_translation text not null default '';
alter table public.entries add column if not exists example_translation_targets text[] not null default '{}';
alter table public.entries add column if not exists contextual_meaning text not null default '';
alter table public.entries add column if not exists study_explanation text not null default '';
alter table public.entries add column if not exists memory_hint text not null default '';

create table if not exists public.weak_word_seeds (
  learner uuid not null references public.app_users(id) on delete cascade,
  number integer not null references public.entries(number) on delete cascade,
  source text not null default 'spreadsheet',
  added_at timestamptz not null default clock_timestamp(),
  primary key (learner, number)
);
alter table public.weak_word_seeds enable row level security;
revoke all on public.weak_word_seeds from anon, authenticated;
grant select, insert, delete on public.weak_word_seeds to service_role;

create table if not exists public.paper_weak_events (
  id bigint generated always as identity primary key,
  learner uuid not null references public.app_users(id) on delete cascade,
  source_sheet text not null,
  source_order integer not null,
  number integer not null references public.entries(number),
  recorded_date date,
  result_label text not null,
  test_type text,
  test_id text not null,
  test_range text,
  record_source text,
  note text,
  imported_at timestamptz not null default clock_timestamp(),
  unique (learner, source_sheet, source_order)
);
create index if not exists paper_weak_events_learner_number on public.paper_weak_events(learner, number);
alter table public.paper_weak_events enable row level security;
revoke all on public.paper_weak_events from anon, authenticated;
grant select, insert, update, delete on public.paper_weak_events to service_role;

create table if not exists public.assignments (
  id uuid primary key default gen_random_uuid(),
  date date not null unique,
  numbers integer[] not null check (cardinality(numbers) > 0),
  withdrawn boolean not null default false
);

create table if not exists public.attempts (
  id uuid primary key default gen_random_uuid(),
  learner uuid not null references public.app_users(id),
  assignment uuid not null references public.assignments(id),
  practice boolean not null,
  attempt_number integer not null check (attempt_number > 0),
  status text not null check (status in ('active', 'review', 'final', 'invalid')),
  questions jsonb not null,
  answers jsonb not null default '{}',
  marks jsonb not null default '{}',
  answer_times_ms jsonb not null default '{}',
  remedial_state jsonb,
  events jsonb not null default '[]',
  started_at timestamptz not null default clock_timestamp(),
  deadline timestamptz,
  submitted_at timestamptz,
  position integer not null default 0,
  revision integer not null default 0,
  device uuid,
  paused_at timestamptz,
  pause_remaining integer not null default 120000,
  pause_reason text,
  invalid_reason text,
  grade_history jsonb not null default '[]',
  unique (learner, assignment, practice, attempt_number)
);
alter table public.attempts add column if not exists grade_history jsonb not null default '[]';
alter table public.attempts add column if not exists answer_times_ms jsonb not null default '{}';
alter table public.attempts add column if not exists remedial_state jsonb;

create table if not exists public.attempt_time_segments (
  id uuid primary key,
  attempt_id uuid not null references public.attempts(id) on delete cascade,
  learner uuid not null references public.app_users(id) on delete cascade,
  number integer not null references public.entries(number),
  elapsed_ms integer not null check (elapsed_ms between 1 and 12000),
  captured_at timestamptz not null,
  recorded_at timestamptz not null default clock_timestamp()
);
create index if not exists attempt_time_segments_attempt on public.attempt_time_segments(attempt_id, number);
alter table public.attempt_time_segments enable row level security;
revoke all on public.attempt_time_segments from anon, authenticated;
grant select, insert, delete on public.attempt_time_segments to service_role;

create unique index if not exists one_live_exam on public.attempts(learner)
  where status = 'active' and not practice;
create unique index if not exists one_live_practice on public.attempts(learner, assignment)
  where status = 'active' and practice;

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

alter table public.app_users enable row level security;
alter table public.entries enable row level security;
alter table public.assignments enable row level security;
alter table public.attempts enable row level security;
revoke all on public.app_users, public.entries, public.assignments, public.attempts from anon, authenticated;
grant select, insert, update, delete on public.app_users, public.entries, public.assignments, public.attempts to service_role;

-- Compare-and-swap every update. Database time controls the answer cutoff.
create or replace function public.update_attempt(
  p_id uuid, p_revision integer, p_patch jsonb, p_before_deadline boolean default false
) returns setof public.attempts language sql set search_path = '' as $$
  update public.attempts as a set
    answers = case when p_patch ? 'answers' then p_patch->'answers' else a.answers end,
    marks = case when p_patch ? 'marks' then p_patch->'marks' else a.marks end,
    remedial_state = case when p_patch ? 'remedial_state' then p_patch->'remedial_state' else a.remedial_state end,
    events = case when p_patch ? 'events' then p_patch->'events' else a.events end,
    position = case when p_patch ? 'position' then (p_patch->>'position')::integer else a.position end,
    status = coalesce(p_patch->>'status', a.status),
    submitted_at = case when p_patch ? 'submitted_at' then (p_patch->>'submitted_at')::timestamptz else a.submitted_at end,
    paused_at = case when p_patch ? 'paused_at' then (p_patch->>'paused_at')::timestamptz else a.paused_at end,
    pause_remaining = case when p_patch ? 'pause_remaining' then (p_patch->>'pause_remaining')::integer else a.pause_remaining end,
    pause_reason = case when p_patch ? 'pause_reason' then p_patch->>'pause_reason' else a.pause_reason end,
    device = case when p_patch ? 'device' then (p_patch->>'device')::uuid else a.device end,
    deadline = case when p_patch ? 'deadline' then (p_patch->>'deadline')::timestamptz else a.deadline end,
    invalid_reason = case when p_patch ? 'invalid_reason' then p_patch->>'invalid_reason' else a.invalid_reason end,
    grade_history = case when p_patch ? 'grade_history' then p_patch->'grade_history' else a.grade_history end,
    revision = a.revision + 1
  where a.id = p_id and a.revision = p_revision
    and (not p_before_deadline or (
      a.status = 'active' and a.paused_at is null
      and (a.deadline is null or a.deadline > clock_timestamp())
    ))
  returning a.*;
$$;
revoke all on function public.update_attempt(uuid,integer,jsonb,boolean) from public, anon, authenticated;
grant execute on function public.update_attempt(uuid,integer,jsonb,boolean) to service_role;

create or replace function public.record_attempt_time_segment(
  p_id uuid, p_learner uuid, p_device uuid, p_revision integer, p_segment_id uuid,
  p_number integer, p_elapsed_ms integer, p_captured_at timestamptz
) returns setof public.attempts language plpgsql set search_path = '' as $$
declare
  v_attempt public.attempts;
  v_inserted integer;
begin
  select * into v_attempt from public.attempts where id = p_id for update;
  if not found then return; end if;
  if exists (select 1 from public.attempt_time_segments where id = p_segment_id) then
    return query select * from public.attempts where id = p_id;
    return;
  end if;
  if v_attempt.learner <> p_learner or v_attempt.device is distinct from p_device
    or v_attempt.status <> 'active' or v_attempt.submitted_at is not null or v_attempt.practice
    or v_attempt.revision <> p_revision or p_elapsed_ms < 1 or p_elapsed_ms > 12000
    or p_captured_at is null or p_captured_at < v_attempt.started_at or p_captured_at > clock_timestamp()
    or v_attempt.deadline is null or p_captured_at > v_attempt.deadline
    or (v_attempt.paused_at is not null and p_captured_at > v_attempt.paused_at)
    or not (v_attempt.events @> '[{"kind":"six-choice-exam"}]'::jsonb)
    or not exists (select 1 from jsonb_array_elements(v_attempt.questions) q where (q->>'number')::integer = p_number)
  then return; end if;

  insert into public.attempt_time_segments(id, attempt_id, learner, number, elapsed_ms, captured_at)
    values (p_segment_id, p_id, p_learner, p_number, p_elapsed_ms, p_captured_at)
    on conflict (id) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return query select * from public.attempts where id = p_id;
    return;
  end if;

  return query update public.attempts a set
    answer_times_ms = coalesce(a.answer_times_ms, '{}'::jsonb) || jsonb_build_object(
      p_number::text, coalesce((a.answer_times_ms->>p_number::text)::bigint, 0) + p_elapsed_ms
    ),
    revision = a.revision + 1
  where a.id = p_id returning a.*;
end;
$$;
revoke all on function public.record_attempt_time_segment(uuid,uuid,uuid,integer,uuid,integer,integer,timestamptz) from public, anon, authenticated;
grant execute on function public.record_attempt_time_segment(uuid,uuid,uuid,integer,uuid,integer,integer,timestamptz) to service_role;

-- The browser and API also finalize expired attempts. This covers closed browsers.
create or replace function public.finalize_expired_exams()
returns void language sql set search_path = '' as $$
  update public.attempts as a
  set status = case when a.events @> '[{"kind":"six-choice-exam"}]'::jsonb then
      case when (
        select count(*) filter (where a.answers->>(q->>'number') = q->'answers'->>0)
        from jsonb_array_elements(a.questions) as q
      ) >= ceil(jsonb_array_length(a.questions) * case
        when a.events @> '[{"kind":"six-choice-exam","pass_percent":85}]'::jsonb then 0.85 else 0.8 end)
      then case when exists (
        select from jsonb_array_elements(a.questions) as q
        where a.answers->>(q->>'number') is distinct from q->'answers'->>0
          or (a.answers->>(q->>'number') = q->'answers'->>0
            and coalesce((a.answer_times_ms->>(q->>'number'))::bigint, 0) >= coalesce((
              select (event->>'threshold_ms')::integer from jsonb_array_elements(a.events) event
              where event->>'kind' = 'six-choice-exam' limit 1
            ), 12000))
      ) then 'active' else 'final' end
      else 'final' end
    when exists (
      select from jsonb_array_elements(a.questions) as q
      where coalesce(nullif(a.answers->>(q->>'number'),''),'') <> ''
        and not (a.marks ? (q->>'number'))
    ) then 'review' else 'final' end,
    marks = case when a.events @> '[{"kind":"six-choice-exam"}]'::jsonb then coalesce((
      select jsonb_object_agg(q->>'number', case when a.answers->>(q->>'number') = q->'answers'->>0 then 'correct'::text else 'wrong'::text end)
      from jsonb_array_elements(a.questions) as q
    ), '{}'::jsonb) else a.marks || coalesce((
      select jsonb_object_agg(q->>'number', 'wrong'::text)
      from jsonb_array_elements(a.questions) as q
      where coalesce(nullif(a.answers->>(q->>'number'),''),'') = ''
    ), '{}'::jsonb) end,
    events = case when a.events @> '[{"kind":"six-choice-exam"}]'::jsonb
      and (select count(*) filter (where a.answers->>(q->>'number') = q->'answers'->>0) from jsonb_array_elements(a.questions) as q) >= ceil(jsonb_array_length(a.questions) * case
        when a.events @> '[{"kind":"six-choice-exam","pass_percent":85}]'::jsonb then 0.85 else 0.8 end)
      and exists (select from jsonb_array_elements(a.questions) as q
        where a.answers->>(q->>'number') is distinct from q->'answers'->>0
          or (a.answers->>(q->>'number') = q->'answers'->>0
            and coalesce((a.answer_times_ms->>(q->>'number'))::bigint, 0) >= coalesce((
              select (event->>'threshold_ms')::integer from jsonb_array_elements(a.events) event
              where event->>'kind' = 'six-choice-exam' limit 1
            ), 12000)))
      then a.events || jsonb_build_array(jsonb_build_object('kind','remedial-start','at',clock_timestamp())) else a.events end,
    deadline = case when a.events @> '[{"kind":"six-choice-exam"}]'::jsonb then null else a.deadline end,
    submitted_at = a.deadline + coalesce(
      least(a.pause_remaining * interval '1 millisecond', greatest(interval '0', clock_timestamp() - a.paused_at)),
      interval '0'
    ),
    revision = a.revision + 1
  where a.status = 'active' and not a.practice
    and a.deadline + case when a.paused_at is null then interval '0'
      else a.pause_remaining * interval '1 millisecond' end <= clock_timestamp();
$$;
revoke all on function public.finalize_expired_exams() from public, anon, authenticated;
grant execute on function public.finalize_expired_exams() to service_role;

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
