import { test } from "node:test";
import assert from "node:assert/strict";
import { createQuiz, createStudyState, previewTraining, splitIntoBatches, type StudyWord } from "../lib/study";

test("5/10/15/20語の小テスト総数と端数セットを正しく計算する", () => {
  assert.deepEqual(splitIntoBatches(Array.from({ length: 11 }, (_, index) => index + 201), 5), [
    [201, 202, 203, 204, 205], [206, 207, 208, 209, 210], [211],
  ]);
  assert.deepEqual(previewTraining(11, 5), { batchCount: 3, quizQuestions: 21, finalReviewQuestions: 11 });
  assert.deepEqual(previewTraining(21, 10), { batchCount: 3, quizQuestions: 41, finalReviewQuestions: 21 });
  assert.deepEqual(previewTraining(31, 15), { batchCount: 3, quizQuestions: 61, finalReviewQuestions: 31 });
  assert.deepEqual(previewTraining(41, 20), { batchCount: 3, quizQuestions: 81, finalReviewQuestions: 41 });
});

test("小テストは直近対象のみを重複なく1問ずつランダム化し4択を作る", () => {
  const words: StudyWord[] = Array.from({ length: 10 }, (_, index) => ({
    number: index + 201, word: `word-${index}`, page: 1, kana: "", ipa: "", part_of_speech: "",
    answers: [`meaning-${index}`], aliases: [], example: "", target: "", explanation: "",
    example_translation: "", study_explanation: "", memory_hint: "",
  } as StudyWord));
  const distractors = Object.fromEntries(words.map((word) => [String(word.number), words.filter((other) => other.number !== word.number).map((other) => other.answers[0])]));
  const state = createStudyState({ mode: "memorize", source: "range", sourceLabel: "201-210", batchSize: 5, words, distractors });
  assert.deepEqual(state.batches, [[201, 202, 203, 204, 205], [206, 207, 208, 209, 210]]);
  const first = createQuiz(state, "mini", state.batches[0]);
  assert.equal(first.questions.length, 5);
  assert.equal(new Set(first.questions.map((question) => question.number)).size, 5);
  assert.ok(first.questions.every((question) => question.choices.length === 4 && new Set(question.choices).size === 4));
  const recentTwo = createQuiz(state, "mini", [...state.batches[0], ...state.batches[1]]);
  assert.equal(recentTwo.questions.length, 10);
});

test("4択のみトレーニングは指定した問題数で範囲をランダム分割し全語を一度ずつ含める", () => {
  const words: StudyWord[] = Array.from({ length: 51 }, (_, index) => ({
    number: index + 101, word: `word-${index}`, page: 1, kana: "", ipa: "", part_of_speech: "",
    answers: [`meaning-${index}`], aliases: [], example: "", target: "", explanation: "",
    example_translation: "", study_explanation: "", memory_hint: "",
  } as StudyWord));
  const distractors = Object.fromEntries(words.map((word) => [String(word.number), words.filter((other) => other.number !== word.number).map((other) => other.answers[0])]));
  for (const size of [5, 10, 20, 30, 50, 100] as const) {
    const state = createStudyState({ mode: "quiz-only", source: "range", sourceLabel: "101-151", batchSize: size, words, distractors });
    const flattened = state.batches.flat();
    assert.equal(state.stage, "quiz-only-ready");
    assert.deepEqual([...flattened].sort((a, b) => a - b), words.map((word) => word.number));
    assert.equal(state.batches[0].length, Math.min(size, words.length));
    assert.ok(state.batches.every((batch, index) => index < state.batches.length - 1 || batch.length <= size));
    const quiz = createQuiz(state, "quiz-only", state.batches[0]);
    assert.equal(quiz.questions.length, Math.min(size, words.length));
    assert.ok(quiz.questions.every((question) => question.choices.length === 4));
  }
});

test("苦手復習は5語または10語ずつに分け、最初のセットから順に開始する", () => {
  const words: StudyWord[] = Array.from({ length: 12 }, (_, index) => ({
    number: index + 1, word: `word-${index}`, page: 1, kana: "", ipa: "", part_of_speech: "",
    answers: [`meaning-${index}`], aliases: [], example: "", target: "", explanation: "",
    example_translation: "", study_explanation: "", memory_hint: "",
  } as StudyWord));
  const distractors = Object.fromEntries(words.map((word) => [String(word.number), words.filter((other) => other.number !== word.number).map((other) => other.answers[0])]));
  const fiveAtATime = createStudyState({ mode: "weak", source: "weak", sourceLabel: "苦手単語", batchSize: 5, words, distractors });
  assert.deepEqual(fiveAtATime.batches.map((batch) => batch.length), [5, 5, 2]);
  assert.deepEqual(fiveAtATime.weakQueue, [1, 2, 3, 4, 5]);
  const tenAtATime = createStudyState({ mode: "weak", source: "weak", sourceLabel: "苦手単語", batchSize: 10, words, distractors });
  assert.deepEqual(tenAtATime.batches.map((batch) => batch.length), [10, 2]);
  assert.deepEqual(tenAtATime.weakQueue, Array.from({ length: 10 }, (_, index) => index + 1));
});
