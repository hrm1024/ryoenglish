import { CONFIDENCE_THRESHOLD_MS, type Attempt, type Entry } from "./quiz";

export type HistoryAttempt = Pick<Attempt,
  "id" | "assignment" | "status" | "practice" | "started_at" | "submitted_at" | "questions" | "answers" | "marks" | "events" | "answer_times_ms"
>;

export type WordExamStats = {
  number: number;
  appearances: number;
  correct: number;
  wrong: number;
  last_appearance: string | null;
  last_wrong: string | null;
  answer_times_ms: number[];
  concern_count: number;
  latest_concern: boolean;
  latest_answer_time_ms: number | null;
  latest_mark: "correct" | "wrong" | null;
};

export function collectExamStats(attempts: HistoryAttempt[]) {
  const stats = new Map<number, WordExamStats>();
  const eligible = attempts.filter((attempt) => attempt.status !== "invalid" && !attempt.practice
    && !!attempt.submitted_at && attempt.events?.some((event) => event.kind === "six-choice-exam"))
    .sort((a, b) => Date.parse(a.submitted_at!) - Date.parse(b.submitted_at!));
  for (const attempt of eligible) {
    for (const question of attempt.questions ?? []) {
      const number = Number(question.number);
      const current = stats.get(number) ?? {
        number, appearances: 0, correct: 0, wrong: 0, last_appearance: null, last_wrong: null,
        answer_times_ms: [], concern_count: 0, latest_concern: false, latest_answer_time_ms: null, latest_mark: null,
      };
      const date = attempt.submitted_at;
      const mark = attempt.answers[String(number)] === question.answers[0] ? "correct" : "wrong";
      const time = Number.isFinite(attempt.answer_times_ms?.[String(number)])
        ? Math.max(0, attempt.answer_times_ms[String(number)]) : null;
      const threshold = attempt.events.find((event) => event.kind === "six-choice-exam")?.threshold_ms
        ?? CONFIDENCE_THRESHOLD_MS;
      current.appearances++;
      current[mark]++;
      current.last_appearance = date;
      if (mark === "wrong") current.last_wrong = date;
      if (time !== null) current.answer_times_ms.push(time);
      current.latest_answer_time_ms = time;
      current.latest_mark = mark;
      current.latest_concern = mark === "correct" && time !== null && time >= threshold;
      if (current.latest_concern) current.concern_count++;
      stats.set(number, current);
    }
  }
  return stats;
}

export function isCurrentConcern(stats: WordExamStats | undefined) {
  return stats?.latest_concern === true;
}

export function selectExamEntries(scope: Entry[], questionCount = 100, random = Math.random): Entry[] {
  if (scope.length < questionCount) throw new Error(`本番テストには${questionCount}語以上の試験範囲が必要です。`);
  const unique = [...new Map(scope.map((entry) => [entry.number, entry])).values()];
  if (unique.length < questionCount) throw new Error(`本番テストには重複を除いて${questionCount}語以上の試験範囲が必要です。`);
  const selected = [...unique];
  for (let index = selected.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [selected[index], selected[other]] = [selected[other], selected[index]];
  }
  return selected.slice(0, questionCount);
}

export function reviewQuestionNumbers(initialNumbers: number[], masteredNumbers: number[], roundNumbers: number[], cursor: number) {
  return roundNumbers.slice(cursor).filter((number) => !masteredNumbers.includes(number));
}
