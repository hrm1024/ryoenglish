-- Additive migration for exact answer timing, round-based remedial state, and confidence grading.
-- Does not delete or rewrite existing attempts, answers, marks, or vocabulary.

alter table public.attempts add column if not exists answer_times_ms jsonb not null default '{}';
alter table public.attempts add column if not exists remedial_state jsonb;

create table if not exists public.attempt_time_segments (
  id uuid primary key,
  attempt_id uuid not null references public.attempts(id) on delete cascade,
  learner uuid not null references public.app_users(id) on delete cascade,
  number integer not null references public.entries(number),
  elapsed_ms integer not null check (elapsed_ms between 1 and 12000),
  captured_at timestamptz not null default clock_timestamp(),
  recorded_at timestamptz not null default clock_timestamp()
);
alter table public.attempt_time_segments add column if not exists captured_at timestamptz not null default clock_timestamp();
create index if not exists attempt_time_segments_attempt on public.attempt_time_segments(attempt_id, number);
alter table public.attempt_time_segments enable row level security;
revoke all on public.attempt_time_segments from anon, authenticated;
grant select, insert, delete on public.attempt_time_segments to service_role;

create or replace function public.update_attempt(
  p_id uuid, p_revision integer, p_patch jsonb, p_before_deadline boolean default false
) returns setof public.attempts language sql set search_path = '' as $$
  update public.attempts as a set
    answers = case when p_patch ? 'answers' then p_patch->'answers' else a.answers end,
    marks = case when p_patch ? 'marks' then p_patch->'marks' else a.marks end,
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
    remedial_state = case when p_patch ? 'remedial_state' then p_patch->'remedial_state' else a.remedial_state end,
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

drop function if exists public.record_attempt_time_segment(uuid,uuid,uuid,integer,uuid,integer,integer);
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
    deadline = null,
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
