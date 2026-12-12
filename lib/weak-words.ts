export type WeakAttempt = {
  status: string;
  questions: Array<{ number: number }>;
  answers: Record<string, string>;
  marks: Record<string, string>;
};

export function collectWeakNumbers(
  attempts: WeakAttempt[],
  sessions: Array<{ miss_counts: Record<string, number> }>,
  seededNumbers: number[] = [],
) {
  const weak = new Set(seededNumbers);
  for (const attempt of attempts) {
    if (attempt.status === "invalid") continue;
    for (const question of attempt.questions ?? []) {
      const answer = attempt.answers?.[question.number];
      if (answer?.trim() && attempt.marks?.[question.number] === "wrong") weak.add(Number(question.number));
    }
  }
  for (const session of sessions) {
    for (const [number, count] of Object.entries(session.miss_counts ?? {})) {
      if (Number(count) > 0) weak.add(Number(number));
    }
  }
  return [...weak].sort((a, b) => a - b);
}
