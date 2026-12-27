export type Role = "admin" | "learner";
export type Mark = "correct" | "partial" | "wrong";
export type Entry = {
  number: number; page?: number | null; word: string; kana: string; answers: string[]; aliases: string[];
  ipa?: string; part_of_speech?: string; example_translation?: string; example_translation_targets?: string[]; contextual_meaning?: string;
  study_explanation?: string; memory_hint?: string;
  example: string; target: string; explanation: string; source: "sample" | "permitted";
};
export type Question = Entry & { options?: string[]; planned_round?: number; planned_rounds?: number };
export type Assignment = { id: string; date: string; numbers: number[]; withdrawn: boolean };
export const CONFIDENCE_THRESHOLD_MS = 12_000;
export const EXAM_PASS_PERCENT = 85;
export const LEGACY_PASS_PERCENT = 80;
export type Attempt = {
  id: string; learner: string; assignment: string; practice: boolean; attempt_number: number;
  status: "active" | "review" | "final" | "invalid"; questions: Question[];
  answers: Record<string, string>; marks: Record<string, Mark>; revision: number;
  events: { kind: string; at: string; number?: number; value?: string; correct?: boolean; range?: number[]; threshold_ms?: number; pass_percent?: number; sequential_feedback?: boolean }[]; deadline: string | null; started_at: string;
  submitted_at: string | null; position: number; device: string | null; paused_at: string | null;
  answer_times_ms: Record<string, number>; remedial_state: RemedialState | null;
  pause_remaining: number; pause_reason: string | null; invalid_reason: string | null;
  grade_history: { at: string; admin: string; previous: Record<string, Mark>; marks: Record<string, Mark> }[];
};

export type RemedialState = {
  initialNumbers: number[];
  masteredNumbers: number[];
  roundNumbers: number[];
  round: number;
  cursor: number;
  waitingForNext: boolean;
};

export function normalize(value: string) {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, "")
    .replace(/[ァ-ヶ]/gu, (character) => String.fromCharCode(character.charCodeAt(0) - 96))
    .replace(/[。．.]$/u, "");
}

export function exactMark(entry: Entry, value: string): Mark | undefined {
  const answer = normalize(value);
  if (!answer) return "wrong";
  return [...entry.answers, ...entry.aliases, entry.contextual_meaning ?? ""].some((candidate) => normalize(candidate) === answer)
    ? "correct" : undefined;
}

export function parseRanges(input: string) {
  const parts = input.normalize("NFKC").trim().split(/[\s,、&+]+/u).filter(Boolean);
  const numbers = new Set<number>();
  for (const part of parts) {
    const match = /^(\d{1,4})(?:[-〜～–](\d{1,4}))?$/u.exec(part);
    if (!match) throw new Error("範囲は 101-200, 451-500 の形式で入力してください。");
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (first < 1 || last > 2020 || first > last) throw new Error("番号は1〜2020の範囲を指定してください。");
    for (let number = first; number <= last; number++) numbers.add(number);
  }
  if (!numbers.size) throw new Error("出題範囲を入力してください。");
  return [...numbers].sort((left, right) => left - right);
}

function shuffle<T>(values: readonly T[]) {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

export function makeQuestions(entries: Entry[], pool: Entry[], practice: boolean, choiceCount = 4): Question[] {
  return shuffle(entries).map((entry) => {
    if (!practice && choiceCount === 4) return entry;
    const meanings = new Set([...entry.answers, ...entry.aliases, ...(entry.contextual_meaning ? [entry.contextual_meaning] : [])].map(normalize));
    const distractors = new Map<string, string>();
    for (const other of shuffle(pool)) {
      if (other.number === entry.number) continue;
      if ([...other.answers, ...other.aliases, ...(other.contextual_meaning ? [other.contextual_meaning] : [])].some((answer) => meanings.has(normalize(answer)))) continue;
      const candidate = other.answers[0];
      distractors.set(normalize(candidate), candidate);
      if (distractors.size === choiceCount - 1) break;
    }
    if (distractors.size < choiceCount - 1) throw new Error(`番号 ${entry.number} の${choiceCount}択に異なる選択肢を${choiceCount - 1}つ用意できません。`);
    const correct = entry.answers.find((answer) => !distractors.has(normalize(answer))) ?? entry.answers[0];
    return { ...entry, options: shuffle([correct, ...distractors.values()]) };
  });
}

export const secondsFor = (_count: number) => 20 * 60;
export const minutesFor = (_count: number) => 20;

/** Keep the rules attached to the attempt, not today's rules, when reading old results. */
export function examPolicy(attempt: Pick<Attempt, "practice" | "events">) {
  const event = !attempt.practice ? attempt.events.find((item) => item.kind === "six-choice-exam") : undefined;
  return {
    sequentialFeedback: event?.sequential_feedback === true,
    passPercent: event?.pass_percent === EXAM_PASS_PERCENT ? EXAM_PASS_PERCENT : LEGACY_PASS_PERCENT,
  };
}

export function examAnswerLocked(attempt: Pick<Attempt, "questions" | "answers">, position: number) {
  const question = attempt.questions[position];
  return !!question && Object.hasOwn(attempt.answers, String(question.number));
}

export function sequentialAnswerPatch(attempt: Attempt, position: number, value: string) {
  const question = attempt.questions[position];
  if (attempt.status !== "active" || attempt.submitted_at || !question || position !== attempt.position
    || examAnswerLocked(attempt, position) || !question.options?.includes(value)) return null;
  const mark: Mark = value === question.answers[0] ? "correct" : "wrong";
  return { answers: { ...attempt.answers, [question.number]: value }, marks: { ...attempt.marks, [question.number]: mark } };
}

export function sequentialNextAllowed(attempt: Attempt, next: number) {
  return attempt.status === "active" && !attempt.submitted_at && next === attempt.position + 1
    && next < attempt.questions.length && examAnswerLocked(attempt, attempt.position);
}

export function sequentialSubmitAllowed(attempt: Attempt) {
  return attempt.position === attempt.questions.length - 1
    && attempt.questions.every((_, position) => examAnswerLocked(attempt, position));
}

export function tally(questions: Question[], marks: Record<string, Mark>, passPercent = LEGACY_PASS_PERCENT) {
  const pending = questions.filter(({ number }) => !marks[number]).length;
  const correct = questions.filter(({ number }) => marks[number] === "correct").length;
  const partial = questions.filter(({ number }) => marks[number] === "partial").length;
  const total = questions.length;
  return {
    total, pending, correct, partial, wrong: total - correct - partial - pending,
    score: correct + partial, passed: pending === 0 && (correct + partial) * 100 >= total * passPercent,
  };
}

/** A submitted six-choice exam is scored only from its recorded answer and answer key.
 * Missing answers or missing legacy marks are wrong, never pending. */
export function settledExamMarks(attempt: Attempt): Record<string, Mark> {
  return Object.fromEntries(attempt.questions.map((question) => [
    String(question.number), attempt.answers[String(question.number)] === question.answers[0] ? "correct" : "wrong",
  ])) as Record<string, Mark>;
}

export function report(attempt: Attempt) {
  const { id, assignment, practice, attempt_number, status, started_at, submitted_at, invalid_reason } = attempt;
  const examMode = !practice && attempt.events.some((event) => event.kind === "six-choice-exam");
  const policy = examPolicy(attempt);
  const remediation = examMode && attempt.events.some((event) => event.kind === "remedial-start");
  const remedialStarted = attempt.events.some((event) => event.kind === "remedial-begin");
  const threshold = attempt.events.find((event) => event.kind === "six-choice-exam")?.threshold_ms ?? CONFIDENCE_THRESHOLD_MS;
  const finalMarks = examMode && submitted_at ? settledExamMarks(attempt) : attempt.marks;
  const derivedReviewNumbers = remediation
    ? attempt.questions.filter((question) => finalMarks[String(question.number)] === "wrong"
      || (finalMarks[String(question.number)] === "correct" && attempt.answer_times_ms?.[String(question.number)] != null
        && attempt.answer_times_ms[String(question.number)] >= threshold)).map(({ number }) => number)
    : [];
  const initialReviewNumbers = remediation
    ? [...new Set([...derivedReviewNumbers, ...(attempt.remedial_state?.initialNumbers ?? [])])] : [];
  const remedialNumbers = remediation ? attempt.remedial_state
    ? initialReviewNumbers.filter((number) => !attempt.remedial_state!.masteredNumbers.includes(number))
    : initialReviewNumbers.filter((number) => !attempt.events.some((event) => event.kind === "remedial-answer" && event.number === number && event.correct))
    : [];
  return {
    id, assignment, practice, attempt_number, status, started_at, submitted_at, invalid_reason,
    examMode, ...policy, phase: remediation ? remedialNumbers.length ? remedialStarted ? "remedial" : "remedial-ready"
      : attempt.remedial_state?.waitingForNext ? "remedial" : "complete" : status === "active" ? "exam" : "complete",
    remedialNumbers, initialReviewNumbers,
    reviewTotal: remediation ? initialReviewNumbers.length : attempt.remedial_state?.initialNumbers.length ?? 0,
    reviewMastered: attempt.remedial_state?.masteredNumbers.length ?? 0,
    reviewCanFinish: remediation && remedialStarted && !!attempt.remedial_state?.waitingForNext && remedialNumbers.length === 0,
    ...tally(attempt.questions, status === "active" && !practice && !submitted_at ? {} : finalMarks, policy.passPercent),
  };
}

export function todayJst(date = new Date()) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(date);
}
