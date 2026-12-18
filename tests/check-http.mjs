import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const origin = process.env.RYO_CHECK_URL ?? "http://127.0.0.1:3012";
const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
let cookie = "";

async function request(path, input, expected = 200) {
  const response = await fetch(origin + path, {
    method: input === undefined ? "GET" : "POST",
    headers: { origin, cookie, ...(input === undefined ? {} : { "Content-Type": "application/json" }) },
    body: JSON.stringify(input),
  });
  const result = await response.json();
  const cookies = response.headers.getSetCookie();
  if (cookies.length) cookie = cookies.map((line) => line.split(";")[0]).join("; ");
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}

const login = async (role) => {
  cookie = "";
  await request("/api/auth", { password: `${role}-sample-password` });
  assert.deepEqual(await request("/api/auth"), { role });
};
const quiz = (input, status) => request("/api/quiz", input, status);
const data = Array.from({ length: 120 }, (_, index) => ({
  number: 101 + index, word: `fixture-${index + 1}`, page: 1, kana: "ふぃくすちゃー",
  answers: [`meaning-${index + 1}`], aliases: [], example: `An example for fixture-${index + 1}.`, target: `fixture-${index + 1}`, explanation: "",
}));
const dateTomorrow = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" })
  .format(new Date(Date.parse(`${date}T00:00:00+09:00`) + 86_400_000));

await quiz(undefined, 401);
await request("/api/auth", { password: "incorrect-password" }, 401);
await login("admin");
assert.equal((await quiz({ action: "import", entries: data, source: "sample" })).imported, 120);
assert.deepEqual((await quiz({ action: "assignment", date, range: "101-200" })).missing, []);
assert.deepEqual((await quiz({ action: "assignment", date: dateTomorrow, range: "101-200" })).missing, []);
await request("/api/learning?source=today", undefined, 403);
const { assignments } = await quiz();
const assignment = assignments.find((item) => item.date === date).id;
const futureAssignment = assignments.find((item) => item.date === dateTomorrow).id;
await request(`/api/study?assignment=${assignment}`, undefined, 403);

await login("learner");
await request("/api/auth", { email: "unrelated@example.test", password: "learner-sample-password" });
assert.deepEqual(await request("/api/auth"), { role: "learner" });
await quiz({ action: "assignment", date, range: "101" }, 403);
const study = await request(`/api/study?assignment=${assignment}`);
assert.equal(study.entries.length, 100);
assert.deepEqual(study.entries.map((entry) => entry.number), Array.from({ length: 100 }, (_, index) => index + 101));
assert.ok(study.entries.every((entry) => Array.isArray(entry.answers) && !("example" in entry) && !("target" in entry)));
assert.equal((await request(`/api/study?assignment=${futureAssignment}`)).entries.length, 100);
const preview = await request("/api/learning?source=today");
assert.equal(preview.words.length, 100);
assert.deepEqual(preview.missing, []);
const learning = await request("/api/learning", { action: "start", mode: "memorize", source: "today", range: "", batchSize: 5 }, 201);
assert.equal(learning.state.stage, "learn");
assert.equal(learning.state.batches.length, 20);
const savedLearning = await request("/api/learning", {
  action: "save", id: learning.id, revision: learning.revision,
  state: { ...learning.state, stage: "complete", coveredNumbers: [101], wrongCounts: { 101: 1 } },
});
assert.equal(savedLearning.status, "complete");
assert.equal(savedLearning.revision, 1);

const device = randomUUID();
const practice = await quiz({ action: "start", assignment, practice: true, device });
assert.ok(practice.questions.every((question) => question.options.length === 4 && !question.expected));
for (const question of practice.questions) {
  const entry = data.find((sample) => sample.word === question.word);
  const result = await quiz({ action: "answer", id: practice.id, device, position: question.index, value: entry.answers[0] });
  assert.equal(result.questions[question.index].mark, "correct");
}
assert.equal((await request(`/api/quiz?id=${practice.id}`)).score, 100);

const exam = await quiz({ action: "start", assignment, practice: false, device, camera: true });
assert.equal(exam.total, 100);
assert.ok(exam.examMode);
assert.ok(exam.questions.every((question) => question.options.length === 6 && !question.expected && !question.number));
await request(`/api/quiz?id=${practice.id}`, undefined, 409);
await request(`/api/quiz?id=${exam.id}&device=${randomUUID()}`, undefined, 409);
const slowCorrect = exam.questions[0];
await quiz({ action: "time", id: exam.id, device, position: slowCorrect.index, elapsed_ms: 12000,
  segment_id: randomUUID(), captured_at: new Date().toISOString() });
for (const question of exam.questions) {
  const entry = data.find((sample) => sample.word === question.word);
  const value = question.index < 80 ? entry.answers[0] : question.options.find((option) => option !== entry.answers[0]);
  await quiz({ action: "answer", id: exam.id, device, position: question.index, value });
}
const passed = await quiz({ action: "submit", id: exam.id, device });
assert.equal(passed.status, "active");
assert.equal(passed.phase, "remedial-ready");
assert.equal(passed.score, 80);
assert.equal(passed.passed, true);
assert.equal(passed.pending, 0);
assert.equal(passed.correct + passed.wrong, 100);
assert.equal(passed.answeredCount, 100);
assert.equal(new Set(passed.questions.map((question) => question.number)).size, 100);
assert.equal(passed.concernCount, 1);
assert.equal(passed.reviewCount, 21);
assert.equal(passed.questions.find((question) => question.word === slowCorrect.word).classification, "concern");
assert.equal(passed.questions.find((question) => question.word === slowCorrect.word).answerTimeMs, 12000);
const scoreBeforeReview = passed.score;
const marksBeforeReview = structuredClone(passed.questions.map((question) => [question.number, question.mark]));
const lateExamAnswer = await quiz({ action: "answer", id: exam.id, device, position: 0,
  value: passed.questions[0].options.find((option) => option !== passed.questions[0].expected?.[0]) });
assert.equal(lateExamAnswer.score, scoreBeforeReview);
assert.deepEqual(lateExamAnswer.questions.map((question) => [question.number, question.mark]), marksBeforeReview);
assert.equal(lateExamAnswer.revision, passed.revision);
const duplicateSubmit = await quiz({ action: "submit", id: exam.id, device });
assert.equal(duplicateSubmit.score, scoreBeforeReview);
assert.equal(duplicateSubmit.revision, passed.revision);
const abandonAfterSubmit = await quiz({ action: "abandon", id: exam.id, device });
assert.equal(abandonAfterSubmit.status, "active");
assert.equal(abandonAfterSubmit.score, scoreBeforeReview);
assert.equal(abandonAfterSubmit.revision, passed.revision);
let review = await quiz({ action: "remedial-begin", id: exam.id, device });
assert.equal(review.reviewMastered, 0, JSON.stringify({ mastered: review.reviewMastered, total: review.reviewTotal, current: review.reviewCurrentNumber }));
let wrongOnce = false;
while (review.status === "active") {
  const question = review.questions.find((item) => item.number === review.reviewCurrentNumber);
  const position = exam.questions.findIndex((item) => item.word === question.word);
  const entry = data.find((sample) => sample.word === question.word);
  const value = !wrongOnce ? question.options.find((option) => option !== entry.answers[0]) : entry.answers[0];
  const answered = await quiz({ action: "answer", id: exam.id, device, position, review_number: question.number,
    expected_revision: review.revision, value });
  assert.equal(answered.reviewWaitingForNext, true, JSON.stringify({ phase: answered.phase, current: answered.reviewCurrentNumber, answered: question.number }));
  assert.equal(answered.phase, "remedial", JSON.stringify({ phase: answered.phase, remaining: answered.remedialNumbers,
    initial: answered.initialReviewNumbers, mastered: answered.reviewMastered, total: answered.reviewTotal, mark: answered.questions.find((item) => item.number === question.number)?.remedialMark }));
  assert.equal(answered.reviewCanFinish, answered.reviewMastered === answered.reviewTotal,
    "finish must only be available after all review targets are mastered");
  if (!wrongOnce) { wrongOnce = true; assert.equal(answered.reviewMastered, 0); }
  const advanced = await quiz({ action: "remedial-next", id: exam.id, device, expected_revision: answered.revision });
  const duplicateAdvance = await quiz({ action: "remedial-next", id: exam.id, device, expected_revision: answered.revision });
  assert.equal(duplicateAdvance.revision, advanced.revision);
  assert.equal(duplicateAdvance.reviewCurrentNumber, advanced.reviewCurrentNumber);
  const duplicateReviewAnswer = await quiz({ action: "answer", id: exam.id, device, position, review_number: question.number,
    expected_revision: answered.revision, value: entry.answers[0] });
  assert.equal(duplicateReviewAnswer.revision, advanced.revision);
  assert.equal(duplicateReviewAnswer.reviewCurrentNumber, advanced.reviewCurrentNumber);
  review = advanced;
  if (review.status === "active") {
    const resumed = await request(`/api/quiz?id=${exam.id}&device=${device}`);
    assert.equal(resumed.reviewCurrentNumber, review.reviewCurrentNumber);
    assert.equal(resumed.reviewMastered, review.reviewMastered);
    review = resumed;
  }
}
assert.equal(review.status, "final");
assert.equal(review.score, 80);
assert.equal(review.passed, true);
assert.equal(review.remedialNumbers.length, 0);

const failedAttempt = await quiz({ action: "start", assignment, practice: false, device, camera: true });
assert.equal(failedAttempt.attempt_number, 2);
for (const question of failedAttempt.questions) {
  const entry = data.find((sample) => sample.word === question.word);
  await quiz({ action: "answer", id: failedAttempt.id, device, position: question.index, value: question.options.find((option) => option !== entry.answers[0]) });
}
const failed = await quiz({ action: "submit", id: failedAttempt.id, device });
assert.equal(failed.status, "final");
assert.equal(failed.score, 0);
assert.equal(failed.passed, false);
const retry = await quiz({ action: "start", assignment, practice: false, device, camera: true });
assert.equal(retry.attempt_number, 3);
console.log("HTTP確認完了: 6択100問、ランダム選択肢、80%合格、誤答復習、再受験、4択練習");
