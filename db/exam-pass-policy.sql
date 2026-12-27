-- Apply before deploying the sequential 85% exam. Replaces only the expiry function; no existing rows are modified.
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
