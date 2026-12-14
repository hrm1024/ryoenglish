import type { Entry } from "./quiz";

export type StudyMode = "memorize" | "weak" | "quiz-only";
export type StudyBatchSize = 5 | 10 | 15 | 20 | 30 | 50 | 100;
export type StudySource = "today" | "range" | "weak" | "unlearned";
export type StudyStage = "learn" | "mini-quiz" | "mini-result" | "full-ready" | "full-quiz" | "full-segment-result" | "full-result" | "weak-review" | "weak-quiz" | "mini-review" | "mini-review-result" | "quiz-only-quiz" | "quiz-only-result" | "quiz-only-ready" | "quiz-only-review" | "quiz-only-review-result" | "complete";
export type StudyWord = Pick<Entry,
  "number" | "page" | "word" | "kana" | "ipa" | "part_of_speech" | "answers" |
  "example" | "target" | "example_translation" | "example_translation_targets" | "contextual_meaning" | "explanation" | "study_explanation" | "memory_hint"
>;
export type QuizKind = "mini" | "full" | "weak" | "mini-review" | "quiz-only" | "quiz-only-review";
export type QuizResponse = { number: number; selected: string; correct: boolean };
export type StudyQuiz = {
  kind: QuizKind;
  questions: { number: number; choices: string[] }[];
  index: number;
  responses: QuizResponse[];
};
export type MiniResult = { batch: number; correct: number; total: number; wrongNumbers: number[] };
export type StudyState = {
  version: 1;
  mode: StudyMode;
  source: StudySource;
  sourceLabel: string;
  batchSize: StudyBatchSize;
  words: StudyWord[];
  batches: number[][];
  distractors: Record<string, string[]>;
  batchIndex: number;
  stage: StudyStage;
  quiz: StudyQuiz | null;
  miniCorrect: number;
  miniTotal: number;
  miniResults: MiniResult[];
  fullOrder: number[];
  fullCorrect: number;
  fullTotal: number;
  fullWrongNumbers: number[];
  fullPosition: number;
  fullSegmentCorrect: number;
  fullSegmentTotal: number;
  fullSegmentWrong: number[];
  wrongCounts: Record<string, number>;
  wrongNumbers: number[];
  miniReviewCorrect: number;
  miniReviewTotal: number;
  miniReviewMisses: number[];
  coveredNumbers: number[];
  weakQueue: number[];
  weakRound: number;
  weakCorrect: number;
  weakTotal: number;
  weakMisses: number[];
  startedAt: number;
  completedAt: number | null;
};

export function splitIntoBatches(numbers: number[], size: number) {
  const batches: number[][] = [];
  for (let offset = 0; offset < numbers.length; offset += size) batches.push(numbers.slice(offset, offset + size));
  return batches;
}

export function previewTraining(wordCount: number, size: number) {
  const batches = splitIntoBatches(Array.from({ length: wordCount }, (_, index) => index), size);
  const quizQuestions = batches.reduce((total, batch, index) => total + batch.length + (index ? batches[index - 1].length : 0), 0);
  return { batchCount: batches.length, quizQuestions, finalReviewQuestions: wordCount };
}

export function shuffle<T>(items: T[]): T[] {
  const output = [...items];
  for (let index = output.length - 1; index > 0; index--) {
    const target = Math.floor(Math.random() * (index + 1));
    [output[index], output[target]] = [output[target], output[index]];
  }
  return output;
}

export function createQuiz(state: StudyState, kind: QuizKind, numbers: number[]): StudyQuiz {
  const wordMap = new Map(state.words.map((word) => [word.number, word]));
  const questions = shuffle(numbers).map((number) => {
    const word = wordMap.get(number);
    if (!word) throw new Error(`Missing study word: ${number}`);
    const correct = shuffle(word.answers)[0];
    const wrong = shuffle((state.distractors[String(number)] ?? []).filter((choice) => !word.answers.includes(choice)))
      .filter((choice, index, all) => all.indexOf(choice) === index).slice(0, 3);
    if (wrong.length < 3) throw new Error(`Not enough distinct answer choices for ${number}`);
    return { number, choices: shuffle([correct, ...wrong]) };
  });
  return { kind, questions, index: 0, responses: [] };
}

export function createStudyState(input: {
  mode: StudyMode; source: StudySource; sourceLabel: string; batchSize: StudyBatchSize;
  words: StudyWord[]; distractors: Record<string, string[]>;
}): StudyState {
  const numbers = input.words.map((word) => word.number).sort((left, right) => left - right);
  const orderedNumbers = input.mode === "quiz-only" ? shuffle(numbers) : numbers;
  const batches = splitIntoBatches(orderedNumbers, input.batchSize);
  return {
    version: 1, mode: input.mode, source: input.source, sourceLabel: input.sourceLabel,
    batchSize: input.batchSize, words: [...input.words].sort((a, b) => a.number - b.number),
    batches, distractors: input.distractors, batchIndex: 0,
    stage: input.mode === "weak" ? "weak-review" : input.mode === "quiz-only" ? "quiz-only-ready" : "learn", quiz: null,
    miniCorrect: 0, miniTotal: 0, miniResults: [], fullOrder: [], fullCorrect: 0, fullTotal: 0,
    fullWrongNumbers: [], fullPosition: 0, fullSegmentCorrect: 0, fullSegmentTotal: 0,
    fullSegmentWrong: [], wrongCounts: {}, wrongNumbers: [], miniReviewCorrect: 0,
    miniReviewTotal: 0, miniReviewMisses: [], coveredNumbers: [],
    weakQueue: input.mode === "weak" ? batches[0] ?? [] : [], weakRound: 0, weakCorrect: 0,
    weakTotal: 0, weakMisses: [], startedAt: Date.now(), completedAt: null,
  };
}
