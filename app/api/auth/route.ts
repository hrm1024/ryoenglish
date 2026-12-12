import type { NextRequest } from "next/server";
import { auth, failure, identity, json, RequestError, sameOrigin } from "../../../lib/supabase";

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
    const input = await request.json();
    if (input.action === "logout") {
      await client.auth.signOut({ scope: "local" });
      return json({ ok: true });
    }
    if (typeof input.email !== "string" || typeof input.password !== "string"
      || input.email.length > 320 || input.password.length > 512) {
      throw new RequestError("メールアドレスとパスワードを入力してください。");
    }
    const { error } = await client.auth.signInWithPassword({ email: input.email.trim(), password: input.password });
    if (error) throw new RequestError("ログインできませんでした。入力内容を確認してください。", 401);
    return json({ ok: true });
  } catch (error) { return failure(error); }
}
