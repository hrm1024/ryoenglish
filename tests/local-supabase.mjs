import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

// Loopback-only fixture to check the Next.js handlers against the application SQL.
// It implements the Auth and Data API endpoints exercised by the integration check.
const db = new PGlite();
const rows = {
  admin: { id: "00000000-0000-4000-8000-000000000021", email: "admin@ryoenglish.example" },
  learner: { id: "00000000-0000-4000-8000-000000000022", email: "learner@ryoenglish.example" },
};
await db.exec("create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key)");
await db.exec(await readFile("db/schema.sql", "utf8"));
await db.exec(await readFile("db/login-guard.sql", "utf8"));
for (const [role, { id }] of Object.entries(rows)) {
  await db.query("insert into auth.users values ($1)", [id]);
  await db.query("insert into public.app_users values ($1, $2)", [id, role]);
}

function reply(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function apiRows(name, records) {
  return name === "assignments"
    ? records.map((record) => ({ ...record, date: String(record.date.toISOString?.() ?? record.date).slice(0, 10) }))
    : records;
}

async function body(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString() || "{}");
}

const expiration = Math.floor(Date.now() / 1000) + 3600;
function token(user) {
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: user.id, exp: expiration })}.localfixture`;
}

const tables = new Set(["app_users", "entries", "assignments", "attempts", "learning_sessions", "paper_weak_events"]);
const keys = new Set(["id", "role", "number", "date", "learner", "status", "practice", "assignment", "withdrawn", "started_at", "attempt_number", "mode", "source", "batch_size", "updated_at", "source_order"]);
const fields = {
  entries: ["number", "word", "page", "kana", "ipa", "part_of_speech", "answers", "aliases", "example", "target", "explanation", "example_translation", "study_explanation", "memory_hint", "source"],
  assignments: ["date", "numbers", "withdrawn"],
  attempts: ["learner", "assignment", "practice", "status", "attempt_number", "questions", "answers", "marks", "answer_times_ms", "remedial_state", "deadline", "device", "events"],
  learning_sessions: ["learner", "mode", "source", "scope_numbers", "batch_size", "status", "state", "covered_numbers", "miss_counts"],
  paper_weak_events: ["learner", "source_sheet", "source_order", "number", "recorded_date", "result_label", "test_type", "test_id", "test_range", "record_source", "note"],
};

const api = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:3013");
  const method = req.method;
  try {
    if (url.pathname === "/auth/v1/token") {
      const input = await body(req);
      const match = Object.entries(rows).find(([role, candidate]) => input.email === candidate.email && input.password === `${role}-sample-password`);
      if (!match) return reply(res, 400, { error_code: "invalid_credentials", message: "Invalid credentials" });
      const [, user] = match;
      return reply(res, 200, { user, access_token: token(user), token_type: "bearer", refresh_token: "local", expires_in: 3600 });
    }
    if (url.pathname === "/auth/v1/user") {
      const user = Object.values(rows).find((candidate) => req.headers.authorization === `Bearer ${token(candidate)}`);
      return user ? reply(res, 200, user) : reply(res, 401, { message: "Unauthorized" });
    }
    if (url.pathname === "/auth/v1/logout") return reply(res, 200, {});
    const name = url.pathname.split("/").at(-1);
    const object = req.headers.accept?.includes("vnd.pgrst.object");
    if (name === "allow_login_attempt") {
      const { p_fingerprint } = await body(req);
      const result = await db.query("select public.allow_login_attempt($1) as allowed", [p_fingerprint]);
      return reply(res, 200, result.rows[0].allowed);
    }
    if (name === "finalize_expired_exams") {
      await db.query("select public.finalize_expired_exams()");
      return reply(res, 200, null);
    }
    if (name === "update_attempt") {
      const input = await body(req);
      const result = await db.query("select * from public.update_attempt($1,$2,$3,$4)",
        [input.p_id, input.p_revision, input.p_patch, input.p_before_deadline]);
      return reply(res, 200, object ? result.rows[0] ?? null : result.rows);
    }
    if (name === "record_attempt_time_segment") {
      const input = await body(req);
      const result = await db.query("select * from public.record_attempt_time_segment($1,$2,$3,$4,$5,$6,$7,$8)", [
        input.p_id, input.p_learner, input.p_device, input.p_revision, input.p_segment_id, input.p_number, input.p_elapsed_ms, input.p_captured_at,
      ]);
      return reply(res, 200, object ? result.rows[0] ?? null : result.rows);
    }
    if (name === "save_learning_session") {
      const input = await body(req);
      const result = await db.query("select * from public.save_learning_session($1,$2,$3,$4,$5,$6,$7)", [
        input.p_id, input.p_learner, input.p_revision, input.p_state,
        input.p_covered, input.p_misses, input.p_complete,
      ]);
      return reply(res, 200, object ? result.rows[0] ?? null : result.rows);
    }
    if (!tables.has(name)) return reply(res, 404, {});
    if (method === "POST") {
      const input = await body(req);
      const records = Array.isArray(input) ? input : [input];
      const conflicts = { entries: "number", assignments: "date" };
      const conflict = conflicts[name];
      const returning = [];
      await db.transaction(async (tx) => {
        for (const record of records) {
          const columns = fields[name].filter((column) => Object.hasOwn(record, column));
          const values = columns.map((column) => record[column]);
          const placeholders = columns.map((_, index) => `$${index + 1}`).join(",");
          const set = columns.filter((column) => column !== conflict).map((column) => `${column}=excluded.${column}`).join(",");
          const { rows: inserted } = await tx.query(`insert into public.${name} (${columns.join(",")}) values (${placeholders})
            ${conflict ? `on conflict (${conflict}) do update set ${set}` : ""} returning *`, values);
          returning.push(...inserted);
        }
      });
      const output = apiRows(name, returning);
      return reply(res, 200, object ? output[0] : output);
    }
    const filters = [];
    const values = [];
    for (const [key, value] of url.searchParams) {
      if (keys.has(key) && value.startsWith("eq.")) filters.push(`${key}=$${values.push(value.slice(3))}`);
    }
    const where = filters.length ? "where " + filters.join(" and ") : "";
    const [sort, direction] = (url.searchParams.get("order") ?? "").split(".");
    const order = keys.has(sort) ? `order by ${sort} ${direction === "desc" ? "desc" : "asc"}` : "";
    const limit = Math.max(0, parseInt(url.searchParams.get("limit") ?? "2020", 10));
    const offset = Math.max(0, parseInt(url.searchParams.get("offset") ?? "0", 10));
    const result = await db.query(`select * from public.${name} ${where} ${order} limit ${limit} offset ${offset}`, values);
    const output = apiRows(name, result.rows);
    return reply(res, 200, object ? output[0] ?? null : output, { "Content-Range": `0-${Math.max(0, output.length - 1)}/${output.length}` });
  } catch (error) {
    console.error(error);
    reply(res, 400, { code: error.code ?? "fixture", message: error.message });
  }
});
api.listen(3013, "127.0.0.1", () => console.log("Local test fixture on port 3013"));
