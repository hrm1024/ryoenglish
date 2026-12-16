import { CONFIDENCE_THRESHOLD_MS, type Attempt, type Entry } from "./quiz";

export type PaperWeakEvent = { number: number; test_id: string; recorded_date: string | null };
export type HistoryAttempt = Pick<Attempt,
  "id" | "assignment" | "status" | "practice" | "started_at" | "submitted_at" | "questions" | "marks" | "events" | "answer_times_ms"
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

export function plannedRounds(number: number) {
  if (number <= 900) return 3;
  if (number <= 1260) return 2;
  if (number <= 1750) return 3;
  return 2;
}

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
      const mark = attempt.marks?.[String(number)] === "correct" ? "correct" : "wrong";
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

function shuffle<T>(items: readonly T[]) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function weightedQuotas(groups: Array<{ key: number; size: number }>, total: number) {
  const sum = groups.reduce((value, group) => value + group.size, 0);
  const portions = groups.map((group) => {
    const exact = sum ? total * group.size / sum : 0;
    return { key: group.key, count: Math.floor(exact), fraction: exact - Math.floor(exact) };
  });
  let left = total - portions.reduce((value, part) => value + part.count, 0);
  for (const part of portions.toSorted((a, b) => b.fraction - a.fraction)) {
    if (left-- <= 0) break;
    part.count++;
  }
  return new Map(portions.map(({ key, count }) => [key, count]));
}

export function selectExamEntries(
  scope: Entry[], history: HistoryAttempt[], paperEvents: PaperWeakEvent[], assignmentId: string,
  questionCount = 100,
) {
  if (scope.length < questionCount) throw new Error(`本番テストには${questionCount}語以上の試験範囲が必要です。`);
  const validAttempts = history.filter((attempt) => attempt.status !== "invalid" && !attempt.practice
    && attempt.events?.some((event) => event.kind === "six-choice-exam"));
  const stats = collectExamStats(validAttempts);
  const paperTestsByNumber = new Map<number, Set<string>>();
  for (const event of paperEvents) {
    const ids = paperTestsByNumber.get(Number(event.number)) ?? new Set<string>();
    ids.add(event.test_id);
    paperTestsByNumber.set(Number(event.number), ids);
  }
  const questionHistory = new Map<number, Array<{ assignment: string; round: number }>>();
  const errors = new Set<number>(paperEvents.map((event) => Number(event.number)));
  for (const attempt of [...validAttempts].sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))) {
    if (!attempt.submitted_at) continue;
    for (const question of attempt.questions) {
      const number = Number(question.number);
      const list = questionHistory.get(number) ?? [];
      const sameAssignment = list.find((item) => item.assignment === attempt.assignment);
      const derivedRound = Math.min(plannedRounds(number), Math.max(1,
        1 + new Set(list.map((item) => item.assignment)).size + (paperTestsByNumber.get(number)?.size ?? 0)));
      list.push({ assignment: attempt.assignment, round: question.planned_round ?? sameAssignment?.round ?? derivedRound });
      questionHistory.set(number, list);
      if (attempt.marks?.[String(number)] === "wrong") errors.add(number);
    }
  }

  const grouped = new Map<number, Array<Entry & { planned_round: number; planned_rounds: number }>>();
  for (const entry of scope) {
    const totalRounds = plannedRounds(entry.number);
    const priorAssignment = questionHistory.get(entry.number)?.filter((item) => item.assignment === assignmentId)
      .sort((a, b) => b.round - a.round)[0];
    const priorDistinctAssignments = new Set((questionHistory.get(entry.number) ?? [])
      .filter((item) => item.assignment !== assignmentId).map((item) => item.assignment)).size;
    const priorPaperTests = paperTestsByNumber.get(entry.number)?.size ?? 0;
    const round = Math.min(totalRounds, Math.max(1,
      priorAssignment?.round ?? 1 + priorDistinctAssignments + priorPaperTests));
    const list = grouped.get(round) ?? [];
    list.push({ ...entry, planned_round: round, planned_rounds: totalRounds });
    grouped.set(round, list);
  }

  const quotas = weightedQuotas([...grouped].map(([key, list]) => ({ key, size: list.length })), questionCount);
  const selected: Array<Entry & { planned_round: number; planned_rounds: number }> = [];
  for (const [round, candidates] of grouped) {
    const quota = quotas.get(round) ?? 0;
    const unseen = candidates.filter((entry) => !(questionHistory.get(entry.number) ?? [])
      .some((item) => item.round === round));
    const weak = candidates.filter((entry) => errors.has(entry.number));
    const worried = candidates.filter((entry) => isCurrentConcern(stats.get(entry.number)));
    let ranked: typeof candidates;
    if (round === 1) {
      ranked = [...shuffle(weak), ...shuffle(candidates.filter((entry) => !errors.has(entry.number)))];
    } else if (round === 2) {
      const weakRatio = candidates[0]?.planned_rounds === 3 ? 0.3 : 0.1;
      const weakQuota = Math.min(quota, Math.ceil(quota * weakRatio));
      const chosenWeak = shuffle(weak).slice(0, weakQuota);
      const used = new Set(chosenWeak.map((entry) => entry.number));
      const chosenUnseen = shuffle(unseen.filter((entry) => !used.has(entry.number)
        && !weak.some((weakEntry) => weakEntry.number === entry.number))).slice(0, quota - chosenWeak.length);
      const fillSlots = quota - chosenWeak.length - chosenUnseen.length;
      const alreadyChosen = new Set([...used, ...chosenUnseen.map((entry) => entry.number)]);
      const nonWeakFill = shuffle(candidates.filter((entry) => !alreadyChosen.has(entry.number)
        && !weak.some((weakEntry) => weakEntry.number === entry.number))).slice(0, fillSlots);
      const nonWeakNumbers = new Set(nonWeakFill.map((entry) => entry.number));
      const remainingFill = shuffle(candidates.filter((entry) => !alreadyChosen.has(entry.number)
        && !nonWeakNumbers.has(entry.number))).slice(0, fillSlots - nonWeakFill.length);
      const fill = [...nonWeakFill, ...remainingFill];
      ranked = [...chosenWeak, ...chosenUnseen, ...fill, ...shuffle(candidates.filter((entry) => !used.has(entry.number)
        && !chosenUnseen.some((item) => item.number === entry.number)))];
    } else {
      ranked = [...shuffle(unseen), ...shuffle(weak.filter((entry) => !unseen.some((item) => item.number === entry.number))),
        ...shuffle(worried.filter((entry) => !unseen.some((item) => item.number === entry.number) && !weak.some((item) => item.number === entry.number))),
        ...shuffle(candidates.filter((entry) => !unseen.some((item) => item.number === entry.number)
          && !weak.some((item) => item.number === entry.number) && !worried.some((item) => item.number === entry.number)))];
    }
    selected.push(...ranked.slice(0, quota));
  }
  const selectedNumbers = new Set(selected.map((entry) => entry.number));
  if (selected.length < questionCount) {
    selected.push(...shuffle(scope.filter((entry) => !selectedNumbers.has(entry.number))
      .map((entry) => ({ ...entry, planned_round: 1, planned_rounds: plannedRounds(entry.number) })))
      .slice(0, questionCount - selected.length));
  }
  return shuffle(selected).slice(0, questionCount);
}

export function reviewQuestionNumbers(initialNumbers: number[], masteredNumbers: number[], roundNumbers: number[], cursor: number) {
  return roundNumbers.slice(cursor).filter((number) => !masteredNumbers.includes(number));
}
