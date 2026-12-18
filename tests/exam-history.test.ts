import { test } from "node:test";
import assert from "node:assert/strict";
import { collectExamStats, isCurrentConcern, selectExamEntries, type HistoryAttempt } from "../lib/exam-history";
import type { Entry, Question } from "../lib/quiz";

function question(number: number, planned_round?: number): Question {
  return { number, word: `word-${number}`, page: 1, kana: "", answers: [`meaning-${number}`], aliases: [],
    example: "", target: "", explanation: "", source: "permitted", planned_round };
}
function entry(number: number): Entry { return question(number); }
function exam(id: string, assignment: string, started_at: string,
  answers: Array<{ number: number; mark: "correct" | "wrong"; time?: number; round?: number }>): HistoryAttempt {
  return { id, assignment, status: "final", practice: false, started_at, submitted_at: started_at,
    questions: answers.map(({ number, round }) => question(number, round)),
    answers: Object.fromEntries(answers.map(({ number, mark }) => [number, mark === "correct" ? `meaning-${number}` : "wrong"])),
    marks: Object.fromEntries(answers.map(({ number, mark }) => [number, mark])),
    answer_times_ms: Object.fromEntries(answers.flatMap(({ number, time }) => time === undefined ? [] : [[number, time]])),
    events: [{ kind: "six-choice-exam", at: started_at, threshold_ms: 12_000 }] };
}

test("12秒境界、誤答、未回答の回答時間を区別する", () => {
  const stats = collectExamStats([exam("a", "d1", "2026-12-10T00:00:00Z", [
    { number: 1, mark: "correct", time: 11_999 }, { number: 2, mark: "correct", time: 12_000 },
    { number: 3, mark: "wrong", time: 20_000 }, { number: 4, mark: "wrong" },
  ])]);
  assert.equal(isCurrentConcern(stats.get(1)), false);
  assert.equal(isCurrentConcern(stats.get(2)), true);
  assert.equal(stats.get(3)?.latest_concern, false);
  assert.equal(stats.get(4)?.latest_answer_time_ms, null);
});

test("最新の高速正解で不安優先を解除しても過去の履歴は維持する", () => {
  const stats = collectExamStats([
    exam("a", "d1", "2026-12-10T00:00:00Z", [{ number: 7, mark: "correct", time: 12_000 }]),
    exam("b", "d2", "2026-12-11T00:00:00Z", [{ number: 7, mark: "correct", time: 11_999 }]),
    exam("c", "d3", "2026-12-12T00:00:00Z", [{ number: 7, mark: "wrong", time: 20_000 }]),
  ]);
  const word = stats.get(7)!;
  assert.deepEqual([word.appearances, word.correct, word.wrong, word.concern_count], [3, 2, 1, 1]);
  assert.equal(word.latest_mark, "wrong");
  assert.equal(isCurrentConcern(word), false);
  assert.deepEqual(word.answer_times_ms, [12_000, 11_999, 20_000]);
});

test("無効・練習・旧記述式を統計から除外する", () => {
  const base = exam("a", "d1", "2026-12-10T00:00:00Z", [{ number: 9, mark: "wrong" }]);
  assert.equal(collectExamStats([
    { ...base, status: "invalid" }, { ...base, practice: true }, { ...base, events: [] },
  ] as HistoryAttempt[]).size, 0);
});

function randomFrom(seed: number) {
  let state = seed;
  return () => { state = (state * 48271) % 2147483647; return state / 2147483647; };
}

test("本番は指定範囲全体から履歴に依存せず重複なしで100語をランダム抽選する", () => {
  const scope = Array.from({ length: 250 }, (_, i) => entry(901 + i));
  const prior = [exam("a", "first", "2026-12-10T00:00:00Z", scope.slice(0, 150).map((item) => ({
    number: item.number, mark: "wrong" as const,
  })))];
  const paper = [{ number: 901, test_id: "paper", recorded_date: "2026-12-01" }];
  const first = selectExamEntries(scope, 100, randomFrom(1));
  const second = selectExamEntries(scope, 100, randomFrom(2));
  const withHistory = selectExamEntries(scope, 100, randomFrom(1));
  assert.equal(first.length, 100);
  assert.equal(new Set(first.map(({ number }) => number)).size, 100);
  assert.ok(first.every(({ number }) => number >= 901 && number <= 1150));
  assert.deepEqual(first.map(({ number }) => number), withHistory.map(({ number }) => number));
  assert.notDeepEqual(first.map(({ number }) => number), second.map(({ number }) => number));
  assert.equal(prior.length, 1); assert.equal(paper.length, 1); // historical inputs do not participate in the sampler
});

test("本番範囲は重複番号を一語として数え、100語未満なら拒否する", () => {
  const scope = [...Array.from({ length: 99 }, (_, i) => entry(i + 1)), entry(1)];
  assert.throws(() => selectExamEntries(scope, 100), /重複を除いて100語以上/u);
  const enough = [...scope, entry(100)];
  const selected = selectExamEntries(enough, 100, () => 0.5);
  assert.equal(new Set(selected.map(({ number }) => number)).size, 100);
});

test("submitted answers are authoritative when historical marks are absent or inconsistent", () => {
  const base = exam("answers-source", "d1", "2026-12-10T00:00:00Z", [
    { number: 31, mark: "wrong" }, { number: 32, mark: "wrong" },
  ]);
  const inconsistent = { ...base, answers: { 31: "meaning-31", 32: "wrong" }, marks: { 31: "wrong", 32: "correct" } as const };
  const stats = collectExamStats([inconsistent]);
  assert.equal(stats.get(31)?.latest_mark, "correct");
  assert.equal(stats.get(32)?.latest_mark, "wrong");
});
