import { test } from "node:test";
import assert from "node:assert/strict";
import { exactMark, makeQuestions, minutesFor, parseRanges, tally, todayJst, type Entry } from "../lib/quiz";
import { collectWeakNumbers, collectWeakWordHistory, type PaperWeakEvent, type WeakAttempt } from "../lib/weak-words";

const word = (number: number, answers: string[], aliases: string[] = []): Entry => ({
  number, answers, aliases, word: `word${number}`, kana: "", example: "", target: "",
  explanation: "", source: "sample",
});

test("複数範囲を展開して重複を除く", () => {
  const numbers = parseRanges("101-200 ＋ 451〜500、150");
  assert.equal(numbers.length, 150);
  assert.equal(numbers[0], 101);
  assert.equal(numbers[99], 200);
  assert.equal(numbers[100], 451);
  assert.equal(numbers.at(-1), 500);
  assert.throws(() => parseRanges("2021"));
  assert.throws(() => parseRanges("150-101"));
});

test("候補の表記を正規化し、否定や反対語の解答を自動で加点しない", () => {
  assert.equal(exactMark(word(1, ["購入する"], ["買う"]), " 買う。"), "correct");
  assert.equal(exactMark(word(2, ["証拠"], ["しょうこ"]), "ショウコ"), "correct");
  assert.equal(exactMark(word(3, ["許可する"]), "許可しない"), undefined);
  assert.equal(exactMark(word(4, ["減少する"]), "増える"), undefined);
  assert.equal(exactMark(word(5, ["許可する"]), "  "), "wrong");
  assert.equal(exactMark({ ...word(6, ["購入する"]), contextual_meaning: "買い求める" }, "買い求める"), "correct");
});

test("4択で登録済みの意味が重複しない", () => {
  const target = word(1, ["買う"], ["購入する"]);
  const all = [target, word(2, ["購入する"]), word(3, ["売る"]), word(4, ["貸す"]), word(5, ["読む"])];
  const [question] = makeQuestions([target], all, true);
  assert.deepEqual(new Set(question.options), new Set(["買う", "売る", "貸す", "読む"]));
  assert.throws(() => makeQuestions([target], all.slice(0, 3), true));
});

test("苦手単語は紙と有効な6択本番の誤答だけを重複なく集計し、未回答誤答も含める", () => {
  const attempts: WeakAttempt[] = [
    { id: "exam-1", status: "final", submitted_at: "2026-12-10T12:00:00Z", events: [{ kind: "six-choice-exam" }], questions: [{ number: 1 }, { number: 2 }, { number: 3 }], marks: { 1: "wrong", 2: "wrong", 3: "correct" } },
    { id: "invalid", status: "invalid", submitted_at: "2026-12-10T13:00:00Z", events: [{ kind: "six-choice-exam" }], questions: [{ number: 4 }], marks: { 4: "wrong" } },
    { id: "training", status: "final", submitted_at: "2026-12-10T14:00:00Z", events: [], questions: [{ number: 5 }], marks: { 5: "wrong" } },
  ];
  const paperEvents: PaperWeakEvent[] = [
    { number: 7, recorded_date: "2026-12-06", test_id: "paper-1" },
    { number: 7, recorded_date: "2026-12-12", test_id: "paper-2" },
  ];
  const numbers = collectWeakNumbers(attempts, paperEvents);
  assert.deepEqual(numbers, [1, 2, 7]);
  assert.deepEqual(collectWeakWordHistory(attempts, paperEvents), [
    { number: 1, error_count: 1, paper_count: 0, six_choice_count: 1, last_error_date: "2026-12-10T12:00:00Z" },
    { number: 2, error_count: 1, paper_count: 0, six_choice_count: 1, last_error_date: "2026-12-10T12:00:00Z" },
    { number: 7, error_count: 2, paper_count: 2, six_choice_count: 0, last_error_date: "2026-12-12" },
  ]);
});

test("80%以上が合格、△は加点、保留があれば合否確定前", () => {
  const questions = Array.from({ length: 150 }, (_, i) => word(i + 1, ["意味"]));
  const marks = Object.fromEntries(questions.map((question) => [
    question.number, question.number <= 119 ? "correct" : question.number === 120 ? "partial" : "wrong",
  ] as const));
  assert.equal(tally(questions, marks).score, 120);
  assert.equal(tally(questions, marks).passed, true);
  assert.equal(tally(questions, { ...marks, 120: "wrong" }).passed, false);
  delete marks[150];
  assert.equal(tally(questions, marks).pending, 1);
  assert.equal(tally(questions, marks).passed, false);
  assert.deepEqual([50, 75, 100, 150, 200].map(minutesFor), [20, 20, 20, 20, 20]);
});

test("100問の合格判定は80問以上を必要とし、6択を生成する", () => {
  const entries = Array.from({ length: 100 }, (_, index) => word(index + 1, [`meaning-${index + 1}`]));
  const pool = Array.from({ length: 110 }, (_, index) => word(index + 1, [`meaning-${index + 1}`]));
  const questions = makeQuestions(entries, pool, false);
  assert.equal(questions.length, 100);
  const sixChoice = makeQuestions(entries.slice(0, 1), pool, false, 6);
  assert.equal(sixChoice[0].options?.length, 6);
  const marks80 = Object.fromEntries(questions.map((question, index) => [question.number, index < 80 ? "correct" : "wrong"] as const));
  const marks79 = Object.fromEntries(questions.map((question, index) => [question.number, index < 79 ? "correct" : "wrong"] as const));
  assert.equal(tally(questions, marks80).passed, true);
  assert.equal(tally(questions, marks79).passed, false);
});

test("予定日の境界は日本時間を使う", () => {
  assert.equal(todayJst(new Date("2026-12-11T15:00:00.000Z")), "2026-12-12");
});
