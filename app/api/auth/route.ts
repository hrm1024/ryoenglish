import type { NextRequest } from "next/server";
import { auth, failure, identity, json, limitLogin, RequestError, sameOrigin } from "../../../lib/supabase";

export async function GET() {
  try {
    const { role } = await identity();
    return json({ role });
  } catch (error) { return failure(error); }
}

export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    const client = await auth();
    const input = await request.json().catch(() => null);
    if (input?.action === "logout") {
      await client.auth.signOut({ scope: "local" });
      return json({ ok: true });
    }
    if (typeof input?.password !== "string" || !input.password || input.password.length > 512) {
      throw new RequestError("パスワードを入力してください。");
    }
    await limitLogin(request);
    const accounts = [
      process.env.RYO_LEARNER_EMAIL || "learner@ryoenglish.example",
      process.env.RYO_ADMIN_EMAIL || "admin@ryoenglish.example",
    ];
    for (const email of accounts) {
      const { error } = await client.auth.signInWithPassword({ email, password: input.password });
      if (!error) return json({ ok: true });
      if (error.status === 429) throw new RequestError("ログインの試行が多すぎます。時間を置いてお試しください。", 429);
      if (error.code !== "invalid_credentials") throw new RequestError("ログイン処理に接続できませんでした。", 503);
    }
    throw new RequestError("パスワードを確認してください。", 401);
  } catch (error) { return failure(error); }
}
