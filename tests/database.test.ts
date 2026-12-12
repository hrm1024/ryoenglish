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
    const result = await db.query("select revision from public.update_attempt($1, 0, $2, true)", [
      id, JSON.stringify({ answers: { 101: "意味", 102: "保留になる回答" }, marks: { 101: "correct" } }),
    ]);
    assert.deepEqual(result.rows, [{ revision: 1 }]);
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
  } finally { await db.close(); }
});
