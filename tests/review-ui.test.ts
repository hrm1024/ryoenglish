import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("合格後の誤答・不安語復習は正誤にかかわらず次へボタンに統一する", () => {
  const source = readFileSync("app/workspace.tsx", "utf8");
  const start = source.indexOf('{attempt.phase === "remedial" && item.remedialMark === "wrong"');
  const end = source.indexOf('{attempt.phase === "exam" && <>', start);
  assert.ok(start >= 0 && end > start, "復習フィードバックの表示部分が見つからない");
  const reviewFeedback = source.slice(start, end);
  assert.doesNotMatch(reviewFeedback, /復習を完了する/);
  assert.equal([...reviewFeedback.matchAll(/>次へ<\/button>/g)].length, 2);
  assert.equal([...reviewFeedback.matchAll(/action: "remedial-next"/g)].length, 2);
});
