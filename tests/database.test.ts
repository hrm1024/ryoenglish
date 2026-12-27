import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("実DBスキーマでRLS、締切、停止枠、競合時の保存を確認する", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create table auth.users (id uuid primary key);
      insert into auth.users values ('00000000-0000-4000-8000-000000000001');
    `);
    await db.exec(await readFile("db/schema.sql", "utf8"));
    const examMigration = await readFile("db/exam-time-remedial.sql", "utf8");
    await db.exec(examMigration);
    await db.exec(examMigration);
    await db.exec(await readFile("db/close-signup.sql", "utf8"));
    await db.exec(await readFile("db/login-guard.sql", "utf8"));
    await assert.rejects(db.query("insert into auth.users values ('00000000-0000-4000-8000-000000000010')"), /registration is disabled/);
    await db.exec(`
      insert into public.app_users values ('00000000-0000-4000-8000-000000000001', 'learner');
      insert into public.assignments (id, date, numbers)
        values ('00000000-0000-4000-8000-000000000002', '2026-12-12', array[101,102,103]);
      insert into public.attempts (id, learner, assignment, practice, attempt_number, status, questions, deadline)
        values ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001',
          '00000000-0000-4000-8000-000000000002', false, 1, 'active',
          '[{"number":101},{"number":102},{"number":103}]', now() + interval '1 minute');
    `);
    await db.exec("set role authenticated");
    await assert.rejects(db.query("select questions from public.attempts"), /permission denied/);
    await assert.rejects(db.query("select public.finalize_expired_exams()"), /permission denied/);
    await assert.rejects(db.query("select public.allow_login_attempt('blocked')"), /permission denied/);
    await db.exec("set role service_role");
    for (let count = 0; count < 10; count++) {
      assert.deepEqual((await db.query("select public.allow_login_attempt('same') as allowed")).rows, [{ allowed: true }]);
    }
    assert.deepEqual((await db.query("select public.allow_login_attempt('same') as allowed")).rows, [{ allowed: false }]);
    assert.deepEqual((await db.query("select public.allow_login_attempt('other') as allowed")).rows, [{ allowed: true }]);
    await db.exec("update public.login_attempts set window_start = statement_timestamp() - interval '5 minutes' where fingerprint = 'same'");
    assert.deepEqual((await db.query("select public.allow_login_attempt('same') as allowed")).rows, [{ allowed: true }]);
    const id = "00000000-0000-4000-8000-000000000003";
    const remedialState = { initialNumbers: [101], masteredNumbers: [], roundNumbers: [101], round: 1, cursor: 0, waitingForNext: false };
    const result = await db.query("select revision from public.update_attempt($1, 0, $2, true)", [
      id, JSON.stringify({ answers: { 101: "意味", 102: "保留になる回答" }, marks: { 101: "correct" }, remedial_state: remedialState }),
    ]);
    assert.deepEqual(result.rows, [{ revision: 1 }]);
    assert.deepEqual((await db.query("select remedial_state from public.attempts where id = $1", [id])).rows,
      [{ remedial_state: remedialState }]);
    assert.deepEqual((await db.query("select revision from public.update_attempt($1, 0, '{}', true)", [id])).rows, []);
    await db.exec("update public.attempts set deadline = now() - interval '1 minute', paused_at = now(), pause_remaining = 120000");
    await db.exec("select public.finalize_expired_exams()");
    assert.deepEqual((await db.query("select status from public.attempts")).rows, [{ status: "active" }]);
    await db.exec("update public.attempts set pause_remaining = 0");
    await db.exec("select public.finalize_expired_exams()");
    assert.deepEqual((await db.query("select status, marks from public.attempts")).rows, [
      { status: "review", marks: { 101: "correct", 103: "wrong" } },
    ]);
    assert.deepEqual((await db.query("select revision from public.update_attempt($1, 2, '{}', true)", [id])).rows, []);
    await db.exec("select public.finalize_expired_exams()");
    assert.deepEqual((await db.query("select revision from public.attempts")).rows, [{ revision: 2 }]);
    await db.exec(`
      insert into public.attempts (id, learner, assignment, practice, attempt_number, status, questions, answers, events, deadline, started_at)
      values ('00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000002', false, 2, 'active',
        '[{"number":201,"answers":["right-201"]},{"number":202,"answers":["right-202"]},{"number":203,"answers":["right-203"]},{"number":204,"answers":["right-204"]},{"number":205,"answers":["right-205"]}]',
        '{"201":"right-201","202":"right-202","203":"right-203","204":"right-204","205":"wrong"}',
        '[{"kind":"six-choice-exam","at":"2026-12-12T00:00:00Z"}]', now() - interval '1 minute', now() - interval '30 minutes');
      select public.finalize_expired_exams();
    `);
    const timedOutExam = (await db.query("select status, deadline, marks, events from public.attempts where id = '00000000-0000-4000-8000-000000000004'")).rows as {
      status: string; deadline: string | null; marks: Record<string, string>; events: { kind: string }[];
    }[];
    assert.equal(timedOutExam[0].status, "active");
    assert.equal(timedOutExam[0].deadline, null);
    assert.deepEqual(timedOutExam[0].marks, { 201: "correct", 202: "correct", 203: "correct", 204: "correct", 205: "wrong" });
    assert.equal(timedOutExam[0].events.at(-1)?.kind, "remedial-start");
    await db.exec(`insert into public.entries (number, word, answers, source)
      select n, 'fixture-' || n, array['right-' || n], 'permitted' from generate_series(201,205) n`);
    await db.exec(`update public.attempts set status = 'final' where id = '00000000-0000-4000-8000-000000000004';
      insert into public.attempts (id, learner, assignment, practice, attempt_number, status, questions, events, deadline)
      values ('00000000-0000-4000-8000-000000000007', '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000002', false, 5, 'active',
        '[{"number":201,"answers":["right-201"]},{"number":202,"answers":["right-202"]},{"number":203,"answers":["right-203"]},{"number":204,"answers":["right-204"]},{"number":205,"answers":["right-205"]}]',
        '[{"kind":"six-choice-exam","threshold_ms":12000}]', now() + interval '30 minutes')`);
    const segmentId = "00000000-0000-4000-8000-000000000100";
    const savedTime = await db.query("select revision, answer_times_ms from public.record_attempt_time_segment($1,$2,null,0,$3,201,12000,$4)",
      ["00000000-0000-4000-8000-000000000007", "00000000-0000-4000-8000-000000000001", segmentId, new Date().toISOString()]);
    assert.deepEqual(savedTime.rows, [{ revision: 1, answer_times_ms: { 201: 12000 } }]);
    const duplicateTime = await db.query("select revision, answer_times_ms from public.record_attempt_time_segment($1,$2,null,1,$3,201,12000,$4)",
      ["00000000-0000-4000-8000-000000000007", "00000000-0000-4000-8000-000000000001", segmentId, new Date().toISOString()]);
    assert.deepEqual(duplicateTime.rows, [{ revision: 1, answer_times_ms: { 201: 12000 } }]);
    await db.exec(`update public.attempts set status = 'final' where id = '00000000-0000-4000-8000-000000000007';
      insert into public.attempts (id, learner, assignment, practice, attempt_number, status, questions, answers, answer_times_ms, events, deadline)
      values ('00000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', false, 3, 'active',
        '[{"number":201,"answers":["right-201"]},{"number":202,"answers":["right-202"]},{"number":203,"answers":["right-203"]},{"number":204,"answers":["right-204"]},{"number":205,"answers":["right-205"]}]',
        '{"201":"right-201","202":"right-202","203":"right-203","204":"right-204","205":"right-205"}', '{"205":11999}',
        '[{"kind":"six-choice-exam","threshold_ms":12000}]', now() - interval '1 minute');
      select public.finalize_expired_exams();`);
    assert.deepEqual((await db.query("select status from public.attempts where id = '00000000-0000-4000-8000-000000000005'")).rows,
      [{ status: "final" }]);
    await db.exec(`insert into public.attempts (id, learner, assignment, practice, attempt_number, status, questions, answers, answer_times_ms, events, deadline)
      values ('00000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', false, 4, 'active',
        '[{"number":201,"answers":["right-201"]},{"number":202,"answers":["right-202"]},{"number":203,"answers":["right-203"]},{"number":204,"answers":["right-204"]},{"number":205,"answers":["right-205"]}]',
        '{"201":"right-201","202":"right-202","203":"right-203","204":"right-204","205":"right-205"}', '{"205":12000}',
        '[{"kind":"six-choice-exam","threshold_ms":12000}]', now() - interval '1 minute');
      select public.finalize_expired_exams();`);
    const boundary = (await db.query("select status, events from public.attempts where id = '00000000-0000-4000-8000-000000000006'")).rows as {
      status: string; events: { kind: string }[];
    }[];
    assert.equal(boundary[0].status, "active");
    assert.equal(boundary[0].events.at(-1)?.kind, "remedial-start");
  } finally { await db.close(); }
});

test("新規85点基準は時間切れでも一致し、旧80点基準を維持する", async () => {
  const db = new PGlite();
  try {
    const learner = "00000000-0000-4000-8000-000000000001";
    const assignment = "00000000-0000-4000-8000-000000000002";
    await db.exec("create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key)");
    await db.exec(await readFile("db/schema.sql", "utf8"));
    await db.exec(await readFile("db/exam-pass-policy.sql", "utf8"));
    await db.exec(await readFile("db/exam-pass-policy.sql", "utf8"));
    await db.query("insert into auth.users values ($1)", [learner]);
    await db.query("insert into public.app_users values ($1, 'learner')", [learner]);
    await db.query("insert into public.assignments (id,date,numbers) values ($1,'2026-12-27',array[1,2,3])", [assignment]);
    const questions = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, answers: [`right-${i+1}`] }));
    for (const [i, score, modern, expected] of [[1, 84, true, "final"], [2, 85, true, "active"], [3, 80, false, "active"]] as const) {
      const id = `00000000-0000-4000-8000-${String(i+10).padStart(12,"0")}`;
      const answers = Object.fromEntries(questions.map((q, j) => [q.number, j < score ? q.answers[0] : "wrong"]));
      const events = [{ kind: "six-choice-exam", threshold_ms: 12000, ...(modern ? { pass_percent: 85, sequential_feedback: true } : {}) }];
      await db.query("insert into public.attempts (id,learner,assignment,practice,attempt_number,status,questions,answers,events,deadline) values ($1,$2,$3,false,$4,'active',$5::jsonb,$6::jsonb,$7::jsonb,now()-interval '1 minute')", [id, learner, assignment, i, JSON.stringify(questions), JSON.stringify(answers), JSON.stringify(events)]);
      await db.exec("select public.finalize_expired_exams()");
      const [row] = (await db.query("select status, marks, events, deadline from public.attempts where id=$1",[id])).rows as { status: string; marks: Record<string,string>; events: {kind:string}[]; deadline: string | null }[];
      assert.equal(row.status, expected);
      assert.equal(row.deadline, null);
      assert.equal(Object.values(row.marks).filter(m => m === "correct").length, score);
      assert.equal(row.events.some(e => e.kind === "remedial-start"), expected === "active");
      await db.query("update public.attempts set status='final' where id=$1",[id]);
    }
  } finally { await db.close(); }
});
