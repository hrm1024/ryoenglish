import { test } from "node:test";
import assert from "node:assert/strict";
import { examPolicy, sequentialAnswerPatch, sequentialNextAllowed, sequentialSubmitAllowed, exactMark, makeQuestions, minutesFor, parseRanges, report, settledExamMarks, tally, todayJst, type Attempt, type Entry, type Mark } from "../lib/quiz";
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

test("提出済み6択は回答記録から100問を再採点し、欠落したmarkを未回答不合格にしない", () => {
  const questions = Array.from({ length: 100 }, (_, index) => ({
    ...word(index + 1, [`meaning-${index + 1}`]), options: [`meaning-${index + 1}`, "other"],
  }));
  const answers = Object.fromEntries(questions.slice(0, 90).map((question, index) => [
    question.number, index < 85 ? question.answers[0] : "other",
  ]));
  const marks = Object.fromEntries(questions.slice(0, 85).map((question) => [question.number, "correct"] as const)) as Record<number, Mark>;
  for (const question of questions.slice(85, 99)) marks[question.number] = "wrong";
  const attempt = {
    id: "submitted", learner: "learner", assignment: "assignment", practice: false, attempt_number: 1,
    status: "active", questions, answers, marks, revision: 14,
    events: [
      { kind: "six-choice-exam", at: "2026-12-18T08:00:00Z", threshold_ms: 12_000 },
      { kind: "remedial-start", at: "2026-12-18T08:20:00Z" },
    ], deadline: null, started_at: "2026-12-18T08:00:00Z", submitted_at: "2026-12-18T08:20:00Z",
    position: 89, device: "device", paused_at: null, answer_times_ms: Object.fromEntries(questions.slice(0, 12).map((question) => [question.number, 12_000])),
    remedial_state: null, pause_remaining: 0, pause_reason: null, invalid_reason: null, grade_history: [],
  } as Attempt;

  const canonical = settledExamMarks(attempt);
  assert.equal(Object.keys(canonical).length, 100);
  assert.equal(canonical[100], "wrong");
  const summary = report(attempt);
  assert.equal(summary.correct, 85);
  assert.equal(summary.wrong, 15);
  assert.equal(summary.pending, 0);
  assert.equal(summary.score, 85);
  assert.equal(summary.passed, true);
  assert.equal(summary.initialReviewNumbers.length, 27);
});

test("合格後の復習は誤答と12秒以上の正解だけを対象にし、正解済みを除外する", () => {
  const questions = [1, 2, 3].map((number) => ({ ...word(number, [`meaning-${number}`]), options: [`meaning-${number}`, "other"] }));
  const attempt = {
    id: "attempt", learner: "learner", assignment: "assignment", practice: false, attempt_number: 1,
    status: "active", questions, answers: { 1: "wrong", 2: "meaning-2", 3: "meaning-3" },
    marks: { 1: "wrong", 2: "correct", 3: "correct" }, revision: 1,
    events: [
      { kind: "six-choice-exam", at: "2026-12-17T00:00:00Z", threshold_ms: 12_000 },
      { kind: "remedial-start", at: "2026-12-17T00:20:00Z" },
    ], deadline: null, started_at: "2026-12-17T00:00:00Z", submitted_at: "2026-12-17T00:20:00Z",
    position: 0, device: null, paused_at: null, answer_times_ms: { 1: 15_000, 2: 12_000, 3: 11_999 },
    remedial_state: null, pause_remaining: 0, pause_reason: null, invalid_reason: null, grade_history: [],
  } as Attempt;
  assert.deepEqual(report(attempt).initialReviewNumbers, [1, 2]);
  assert.deepEqual(report(attempt).remedialNumbers, [1, 2]);
  attempt.events.push({ kind: "remedial-begin", at: "2026-12-17T00:21:00Z" });
  attempt.events.push({ kind: "remedial-answer", at: "2026-12-17T00:22:00Z", number: 1, value: "meaning-1", correct: true });
  assert.deepEqual(report(attempt).remedialNumbers, [2]);
  attempt.events.push({ kind: "remedial-answer", at: "2026-12-17T00:23:00Z", number: 2, value: "meaning-2", correct: true });
  assert.equal(report(attempt).phase, "complete");
});

test("予定日の境界は日本時間を使う", () => {
  assert.equal(todayJst(new Date("2026-12-11T15:00:00.000Z")), "2026-12-12");
});

test("remedial finish is available only after every target is mastered", () => {
  for (const targetCount of [1, 2, 5]) {
    const targets = Array.from({ length: targetCount }, (_, index) => index + 1);
    const questions = targets.map((number) => ({ ...word(number, [`meaning-${number}`]), options: [`meaning-${number}`, "other"] }));
    const attempt = {
      id: `review-${targetCount}`, learner: "learner", assignment: "assignment", practice: false, attempt_number: 1,
      status: "active", questions,
      answers: Object.fromEntries(targets.map((number) => [number, "other"])),
      marks: Object.fromEntries(targets.map((number) => [number, "wrong"])), revision: 1,
      events: [
        { kind: "six-choice-exam", at: "2026-12-18T08:00:00Z", threshold_ms: 12_000 },
        { kind: "remedial-start", at: "2026-12-18T08:20:00Z" },
        { kind: "remedial-begin", at: "2026-12-18T08:21:00Z" },
      ], deadline: null, started_at: "2026-12-18T08:00:00Z", submitted_at: "2026-12-18T08:20:00Z",
      position: 0, device: null, paused_at: null, answer_times_ms: {},
      remedial_state: { initialNumbers: targets, masteredNumbers: [], roundNumbers: targets, round: 1, cursor: 0, waitingForNext: false },
      pause_remaining: 0, pause_reason: null, invalid_reason: null, grade_history: [],
    } as Attempt;

    for (let cursor = 0; cursor < targets.length; cursor++) {
      const number = targets[cursor];
      attempt.remedial_state = { ...attempt.remedial_state!, cursor, masteredNumbers: [...attempt.remedial_state!.masteredNumbers, number], waitingForNext: true };
      attempt.events.push({ kind: "remedial-answer", at: new Date().toISOString(), number, value: `meaning-${number}`, correct: true });
      assert.equal(report(attempt).reviewCanFinish, cursor === targets.length - 1,
        `${targetCount} targets, position ${cursor + 1}`);
      if (cursor < targets.length - 1) {
        attempt.remedial_state = { ...attempt.remedial_state!, cursor: cursor + 1, waitingForNext: false };
      }
    }

    const last = targets.at(-1)!;
    attempt.remedial_state = { ...attempt.remedial_state!, masteredNumbers: targets.slice(0, -1), roundNumbers: [last], round: 2, cursor: 0, waitingForNext: true };
    attempt.events.push({ kind: "remedial-answer", at: new Date().toISOString(), number: last, value: "other", correct: false });
    assert.equal(report(attempt).reviewCanFinish, false, "a wrong final answer must not allow finishing");
    attempt.remedial_state = { ...attempt.remedial_state!, masteredNumbers: targets, waitingForNext: true };
    attempt.events.push({ kind: "remedial-answer", at: new Date().toISOString(), number: last, value: `meaning-${last}`, correct: true });
    assert.equal(report(attempt).reviewCanFinish, true, "finishing is enabled after the retry is correct");
  }
});

test("苦手語集計は送信回答を基準にし、古いmarksとの不一致を補正する", () => {
  const attempts: WeakAttempt[] = [{
    id: "legacy", status: "final", submitted_at: "2026-12-18T12:00:00Z",
    events: [{ kind: "six-choice-exam" }],
    questions: [{ number: 701, answers: ["right-701"] }, { number: 702, answers: ["right-702"] }],
    answers: { 701: "right-701", 702: "wrong-702" },
    marks: { 701: "wrong", 702: "correct" },
  }];
  assert.deepEqual(collectWeakNumbers(attempts, []), [702]);
});


function sequentialFixture(count = 100): Attempt {
  const questions = Array.from({ length: count }, (_, i) => ({
    ...word(i + 1, [`meaning-${i + 1}`]), options: [`meaning-${i + 1}`, "other"],
  }));
  return {
    id: "new-exam", learner: "learner", assignment: "assignment", practice: false, attempt_number: 1,
    status: "active", questions, answers: {}, marks: {}, revision: 0, position: 0,
    events: [{ kind: "six-choice-exam", at: "2026-12-27T00:00:00Z", pass_percent: 85, sequential_feedback: true }],
    deadline: "2026-12-27T00:20:00Z", started_at: "2026-12-27T00:00:00Z",
    submitted_at: null, device: "device", paused_at: null, answer_times_ms: {},
    remedial_state: null, pause_remaining: 0, pause_reason: null, invalid_reason: null, grade_history: [],
  };
}

test("新規6択だけ85点基準、過去の80〜84点の合格は維持", () => {
  const attempt = sequentialFixture();
  for (const score of [80, 84, 85, 100]) {
    attempt.answers = Object.fromEntries(attempt.questions.map((q, i) => [q.number, i < score ? q.answers[0] : "other"]));
    attempt.submitted_at = "2026-12-27T00:15:00Z";
    attempt.status = "final";
    assert.equal(report(attempt).score, score);
    assert.equal(report(attempt).passPercent, 85);
    assert.equal(report(attempt).passed, score >= 85);
    const legacy = { ...attempt, events: [{ kind: "six-choice-exam", at: "2026-12-20T00:00:00Z" }] };
    assert.deepEqual(examPolicy(legacy), { sequentialFeedback: false, passPercent: 80 });
    assert.equal(report(legacy).passed, true);
    assert.equal(report(legacy).score, score);
  }
});

test("新規6択は初回回答を即時採点・固定し、回答済みの次の1問へだけ進める", () => {
  const a = sequentialFixture(2);
  assert.equal(sequentialAnswerPatch(a, 1, "meaning-2"), null);
  assert.equal(sequentialAnswerPatch(a, 0, "not-an-option"), null);
  assert.equal(sequentialNextAllowed(a, 1), false);
  assert.equal(sequentialSubmitAllowed(a), false);
  const first = sequentialAnswerPatch(a, 0, "other");
  assert.ok(first);
  Object.assign(a, first);
  assert.equal(a.marks[1], "wrong");
  assert.equal(sequentialAnswerPatch(a, 0, "meaning-1"), null);
  assert.equal(sequentialAnswerPatch(a, 0, "other"), null);
  assert.equal(sequentialNextAllowed(a, 0), false);
  assert.equal(sequentialNextAllowed(a, 2), false);
  assert.equal(sequentialNextAllowed(a, 1), true);
  assert.equal(sequentialAnswerPatch(a, 1, "meaning-2"), null);
  a.position = 1;
  assert.equal(sequentialNextAllowed(a, 1), false);
  assert.equal(sequentialNextAllowed(a, 0), false);
  const last = sequentialAnswerPatch(a, 1, "meaning-2");
  assert.ok(last);
  Object.assign(a, last);
  assert.equal(a.marks[2], "correct");
  assert.equal(sequentialSubmitAllowed(a), true);
  assert.deepEqual(settledExamMarks(a), { 1: "wrong", 2: "correct" });
  a.submitted_at = "2026-12-27T00:10:00Z";
  assert.equal(sequentialAnswerPatch(a, 1, "other"), null);
});
