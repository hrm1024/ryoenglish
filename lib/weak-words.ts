export type WeakAttempt = {
  id: string;
  status: string;
  submitted_at: string | null;
  questions: Array<{ number: number; answers?: string[] }>;
  marks: Record<string, string>;
  answers?: Record<string, string>;
  events: Array<{ kind: string; at?: string; range?: number[] }>;
};

export type PaperWeakEvent = {
  number: number;
  recorded_date: string | null;
  test_id: string;
};

export type WeakWordHistory = {
  number: number;
  error_count: number;
  paper_count: number;
  six_choice_count: number;
  last_error_date: string | null;
};

export function collectWeakWordHistory(attempts: WeakAttempt[], paperEvents: PaperWeakEvent[]) {
  const byNumber = new Map<number, WeakWordHistory>();
  const record = (number: number, kind: "paper" | "six-choice", date: string | null) => {
    const current = byNumber.get(number) ?? {
      number, error_count: 0, paper_count: 0, six_choice_count: 0, last_error_date: null,
    };
    current.error_count += 1;
    if (kind === "paper") current.paper_count += 1;
    else current.six_choice_count += 1;
    if (date && (!current.last_error_date || date > current.last_error_date)) {
      current.last_error_date = date;
    }
    byNumber.set(number, current);
  };

  for (const event of paperEvents) {
    record(Number(event.number), "paper", event.recorded_date);
  }
  for (const attempt of attempts) {
    if (attempt.status === "invalid" || !attempt.submitted_at
      || !attempt.events?.some((event) => event.kind === "six-choice-exam")) continue;
    for (const question of attempt.questions ?? []) {
      // Use submitted answers and the saved answer key so stale/missing marks cannot diverge from scoring.
      const key = String(question.number);
      const expected = question.answers?.[0];
      const wrong = attempt.answers ? attempt.answers[key] !== expected : attempt.marks?.[key] === "wrong";
      if (wrong) {
        record(Number(question.number), "six-choice", attempt.submitted_at);
      }
    }
  }
  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

export function collectWeakNumbers(attempts: WeakAttempt[], paperEvents: PaperWeakEvent[]) {
  return collectWeakWordHistory(attempts, paperEvents).map(({ number }) => number);
}
