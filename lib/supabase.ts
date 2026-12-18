import { createHmac } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type { Role } from "./quiz";

export class RequestError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function configuredSupabaseSecret(env: Record<string, string | undefined> = process.env) {
  return env.RYO_SUPABASE_SECRET_KEY || env.SUPABASE_SECRET_KEY;
}

function config() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  const secret = configuredSupabaseSecret();
  if (!url || !key || !secret) throw new RequestError("サーバーのDB設定が完了していません。", 503);
  return { url, key, secret };
}

export function database() {
  const { url, secret } = config();
  return createClient(url, secret, { auth: { autoRefreshToken: false, persistSession: false } });
}

export async function limitLogin(request: NextRequest) {
  const { secret } = config();
  const client = process.env.VERCEL === "1" ? request.headers.get("x-vercel-forwarded-for") : null;
  const fingerprint = createHmac("sha256", secret).update(client || "local-or-unknown").digest("hex");
  const { data: allowed, error } = await database().rpc("allow_login_attempt", { p_fingerprint: fingerprint });
  if (error) throw new RequestError("ログイン処理に接続できませんでした。", 503);
  if (!allowed) throw new RequestError("ログインの試行が多すぎます。5分ほど待ってからお試しください。", 429);
}

export async function auth() {
  const { url, key } = config();
  const jar = await cookies();
  return createServerClient(url, key, {
    cookies: {
      getAll: () => jar.getAll(),
      setAll: (values) => {
        for (const { name, value, options } of values) {
          jar.set(name, value, { ...options, httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" });
        }
      },
    },
  });
}

export async function identity() {
  const client = await auth();
  const { data } = await client.auth.getUser();
  if (!data.user) throw new RequestError("ログインしてください。", 401);
  const db = database();
  const { data: profile, error } = await db.from("app_users").select("role").eq("id", data.user.id).maybeSingle();
  if (error) throw new RequestError("権限を確認できませんでした。", 503);
  if (!profile) throw new RequestError("このアカウントの利用権限がありません。", 403);
  return { id: data.user.id, role: profile.role as Role, db };
}

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export function sameOrigin(request: NextRequest) {
  const host = request.headers.get("host");
  const expected = process.env.APP_ORIGIN
    ?? (host ? `${request.nextUrl.protocol}//${host}` : request.nextUrl.origin);
  if (request.headers.get("origin") !== expected) throw new RequestError("このアクセス元は許可されていません。", 403);
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    throw new RequestError("入力形式が正しくありません。", 415);
  }
}

export function failure(error: unknown) {
  if (error instanceof RequestError) return json({ error: error.message }, error.status);
  return json({ error: "処理に失敗しました。時間を置いて再試行してください。" }, 500);
}
