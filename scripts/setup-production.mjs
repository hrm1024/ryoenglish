import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";

const { LOCALAPPDATA, POSTGRES_PRISMA_URL, POSTGRES_URL, SUPABASE_URL } = process.env;
const SUPABASE_SECRET_KEY = process.env.RYO_SUPABASE_SECRET_KEY || process.env.SUPABASE_SECRET_KEY;
if (!LOCALAPPDATA || !(POSTGRES_PRISMA_URL || POSTGRES_URL) || !SUPABASE_URL || !SUPABASE_SECRET_KEY) {
  throw new Error("無料プロジェクトと確認済みのDB接続・Supabaseキーを環境変数に設定してください。");
}
if (process.env.RYO_CONFIRM_FREE_PROJECT !== new URL(SUPABASE_URL).hostname) {
  throw new Error("Ryo English専用のFreeプロジェクトであることを確認してから実行してください。");
}

const accountDirectory = join(LOCALAPPDATA, "RyoEnglish", "accounts");
await mkdir(accountDirectory, { recursive: true });
const accountsPath = join(accountDirectory, `${new URL(SUPABASE_URL).hostname}.json`);
let accounts;
try { accounts = JSON.parse(await readFile(accountsPath, "utf8")); }
catch (error) {
  if (error.code !== "ENOENT") throw error;
  accounts = ["admin", "learner"].map((role) => ({
    role, email: `${role}@ryoenglish.example`, password: randomBytes(24).toString("base64url"),
  }));
  await writeFile(accountsPath, JSON.stringify(accounts, null, 2), { mode: 0o600, flag: "wx" });
}

const sql = postgres(POSTGRES_URL || POSTGRES_PRISMA_URL, { ssl: "verify-full", max: 1, prepare: false });
const client = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
try {
  await sql.begin(async (tx) => {
    await tx.unsafe(await readFile("db/schema.sql", "utf8")).simple();
    await tx.unsafe(await readFile("db/login-guard.sql", "utf8")).simple();
    await tx.unsafe(await readFile("db/schedule.sql", "utf8")).simple();
  });
  for (const account of accounts) {
    if (!["admin", "learner"].includes(account.role)) throw new Error("利用者の役割を確認してください。");
    const [existing] = await sql`select id from auth.users where email = ${account.email}`;
    const id = existing?.id ?? await (async () => {
      const { data, error } = await client.auth.admin.createUser({
        email: account.email, password: account.password, email_confirm: true,
      });
      if (error || !data.user) throw new Error(`${account.role}のアカウントを作成できませんでした。`);
      return data.user.id;
    })();
    await sql`insert into public.app_users (id, role) values (${id}, ${account.role}) on conflict (id) do nothing`;
  }
  await sql.unsafe(await readFile("db/close-signup.sql", "utf8")).simple();
  if (process.env.RYO_LOAD_SAMPLE === "1") {
    const sample = JSON.parse(await readFile("private/sample-150.json", "utf8"));
    await sql.begin(async (tx) => {
      for (const entry of sample) {
        await tx`insert into public.entries
          (number, word, kana, answers, aliases, example, target, explanation, source)
          values (${entry.number}, ${entry.word}, ${entry.kana}, ${entry.answers}::text[], ${entry.aliases}::text[],
            ${entry.example}, ${entry.target}, ${entry.explanation}, 'sample')
          on conflict (number) do nothing`;
      }
      await tx`insert into public.assignments (date, numbers)
        values ('2026-12-12', ${sample.map((entry) => entry.number)}::integer[])
        on conflict (date) do nothing`;
    });
  }
  console.log("DBと2つのアカウントを用意しました。100語と50語のサンプルは指定した場合のみ追加済みです。");
  console.log(`認証情報のローカル保存先: ${accountsPath}`);
} finally { await sql.end(); }
