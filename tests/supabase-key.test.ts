import { test } from "node:test";
import assert from "node:assert/strict";
import { configuredSupabaseSecret } from "../lib/supabase";

test("別名のサーバーキーを優先し、未設定時は従来のIntegration変数へフォールバックする", () => {
  assert.equal(configuredSupabaseSecret({ RYO_SUPABASE_SECRET_KEY: "new", SUPABASE_SECRET_KEY: "old" }), "new");
  assert.equal(configuredSupabaseSecret({ SUPABASE_SECRET_KEY: "old" }), "old");
  assert.equal(configuredSupabaseSecret({}), undefined);
});
