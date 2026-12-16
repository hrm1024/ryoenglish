import { test } from "node:test";
import assert from "node:assert/strict";
import { collectExamStats, isCurrentConcern, plannedRounds, selectExamEntries, type HistoryAttempt } from "../lib/exam-history";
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

test("予定周回数の範囲境界", () => {
  assert.deepEqual([900, 901, 1260, 1261, 1750, 1751, 2020].map(plannedRounds), [3, 2, 2, 3, 3, 2, 2]);
});

test("2周予定は苦手10%、3周予定は苦手30%を優先し100語を重複なく選ぶ", () => {
  const twoScope = Array.from({ length: 120 }, (_, i) => entry(901 + i));
  const threeScope = Array.from({ length: 120 }, (_, i) => entry(101 + i));
  const prior = (scope: Entry[], count: number, id: string) => [exam(id, "first", "2026-12-10T00:00:00Z",
    scope.map((item, i) => ({ number: item.number, mark: (i < count ? "wrong" : "correct") as "wrong" | "correct" })))];
  const two = selectExamEntries(twoScope, prior(twoScope, 20, "two"), [], "second");
  const three = selectExamEntries(threeScope, prior(threeScope, 40, "three"), [], "second");
  assert.equal(two.length, 100); assert.equal(new Set(two.map((item) => item.number)).size, 100);
  assert.equal(two.filter((item) => item.number < 921).length, 10);
  assert.equal(three.length, 100); assert.equal(new Set(three.map((item) => item.number)).size, 100);
  assert.equal(three.filter((item) => item.number < 141).length, 30);
  assert.ok(two.every((item) => item.planned_round === 2 && item.planned_rounds === 2));
  assert.ok(three.every((item) => item.planned_round === 2 && item.planned_rounds === 3));
});

test("101〜2020番帯の範囲でも範囲外・重複なしで100語を選ぶ", () => {
  const scope = Array.from({ length: 110 }, (_, i) => entry(1001 + i));
  const prior = [
    exam("a", "first", "2026-12-10T00:00:00Z", scope.map((item) => ({ number: item.number, mark: "correct" as const }))),
    exam("b", "second", "2026-12-11T00:00:00Z", scope.map((item) => ({ number: item.number, mark: "correct" as const }))),
  ];
  const picked = selectExamEntries(scope, prior, [], "third");
  assert.equal(picked.length, 100);
  assert.equal(new Set(picked.map((item) => item.number)).size, 100);
  assert.ok(picked.every((item) => item.number >= 1001 && item.number <= 1110 && item.planned_round === 2));
});
