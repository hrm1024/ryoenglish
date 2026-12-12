import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

// This checks the desktop UI against controlled API replies. SQL behavior is covered by npm test.
const browser = await chromium.launch({
  channel: process.env.RYO_BROWSER_CHANNEL ?? "msedge",
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
try {
  const page = await browser.newPage({ permissions: ["camera"] });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const assignment = { id: "test-assignment", date: "2026-12-12", numbers: [101], withdrawn: false };
  const question = {
    index: 0, word: "red bag", kana: "レッド バッグ", example: "I chose a red bag.",
    target: "red bag", options: ["赤いかばん", "緑のかばん", "赤い箱", "古いかばん"], answer: "",
  };
  let loggedIn = false;
  let current;
  await page.route("**/api/auth", async (route) => {
    if (route.request().method() === "POST") {
      assert.deepEqual(route.request().postDataJSON(), { password: "sample-password" });
      loggedIn = true;
      await route.fulfill({ json: { ok: true } });
    } else if (loggedIn) await route.fulfill({ json: { role: "learner" } });
    else await route.fulfill({ status: 401, json: { error: "ログインしてください。" } });
  });
  await page.route("**/api/quiz**", async (route) => {
    const req = route.request();
    if (req.method() === "GET") {
      if (new URL(req.url()).searchParams.has("id")) return route.fulfill({ json: current });
      return route.fulfill({ json: { assignments: [assignment], attempts: [] } });
    }
    const body = req.postDataJSON();
    if (body.action === "start") {
      if (!body.practice) assert.equal(body.camera, true);
      current = {
        id: body.practice ? "practice" : "written", assignment: assignment.id, practice: body.practice,
        attempt_number: 1, status: "active", score: 0, total: 1, pending: 1, correct: 0, partial: 0, wrong: 0,
        passed: false, invalid_reason: null, started_at: new Date().toISOString(), now: Date.now(),
        deadline: body.practice ? null : Date.now() + 60_000, cameraPaused: false, paused: false,
        pauseRemaining: 120_000, pausedUntil: 0, position: 0, questions: [question], events: [], answeredCount: 0, sample: true,
      };
    }
    if (body.action === "answer") {
      assert.equal(body.value, "赤いかばん");
      current = { ...current, answeredCount: 1, questions: [{ ...question, answer: body.value }] };
    }
    if (body.action === "submit" || (body.action === "answer" && current.practice)) {
      current = { ...current, status: "final", score: 1, correct: 1, pending: 0, passed: true,
        questions: [{ ...current.questions[0], number: 101, expected: ["赤いかばん"], mark: "correct" }] };
    }
    return route.fulfill({ json: current });
  });
  await page.goto(process.env.RYO_CHECK_URL ?? "http://127.0.0.1:3012");
  assert.equal(await page.getByLabel("メールアドレス").count(), 0);
  await page.getByLabel("パスワード").fill("sample-password");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await page.getByRole("button", { name: "4択確認テスト", exact: true }).click();
  await page.getByRole("button", { name: "赤いかばん", exact: true }).click();
  await page.getByText("#101　red bag").waitFor();
  await page.getByRole("button", { name: "ホームへ" }).click();
  await page.getByRole("button", { name: "記述式テスト" }).click();
  await page.getByRole("button", { name: "同意してカメラを起動" }).click();
  await page.getByText("カメラ動作中").waitFor();
  await page.getByLabel("日本語の意味").fill("赤いかばん");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "提出する" }).click();
  await page.getByText("合格", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log("ブラウザ確認成功：ログイン画面、4択、模擬カメラ付き記述、提出、合格表示");
} finally { await browser.close(); }
