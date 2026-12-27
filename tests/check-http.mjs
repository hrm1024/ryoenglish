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
  answers: [`meaning-${index + 1}`], aliases: [], example: `An example for fixture-${index + 1}.`, target: `fixture-${index + 1}`, example_translation: `訳-${index + 1}`, explanation: "",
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
assert.equal(exam.passPercent, 85);
assert.equal(exam.sequentialFeedback, true);
assert.equal(exam.questions[0].options.length, 6);
assert.ok(exam.questions.every((question) => !question.expected && !question.number && !question.example_translation));
assert.ok(exam.questions.slice(1).every((question) => !question.word && !question.options));
const skip = await quiz({ action: "position", id: exam.id, device, position: 1 });
assert.equal(skip.position, 0);
assert.equal(skip.revision, exam.revision);
await quiz({ action: "answer", id: exam.id, device, position: 1, value: "not-a-valid-option" }, 400);
await quiz({ action: "submit", id: exam.id, device }, 409);
await request(`/api/quiz?id=${practice.id}`, undefined, 409);
await request(`/api/quiz?id=${exam.id}&device=${randomUUID()}`, undefined, 409);
const slowCorrect = exam.questions[0];
await quiz({ action: "time", id: exam.id, device, position: slowCorrect.index, elapsed_ms: 12000,
  segment_id: randomUUID(), captured_at: new Date().toISOString() });
async function answerSequential(initial, correctCount, verify = false) {
  let current = initial;
  for (let position = 0; position < initial.total; position++) {
    const question = current.questions[position];
    assert.equal(current.position, position);
    assert.equal(question.options.length, 6);
    assert.equal(question.expected, undefined);
    assert.ok(!question.example_translation);
    const entry = data.find((sample) => sample.word === question.word);
    const value = position < correctCount ? entry.answers[0] : question.options.find((option) => option !== entry.answers[0]);
    const answered = await quiz({ action: "answer", id: initial.id, device, position, value });
    assert.equal(answered.questions[position].mark, position < correctCount ? "correct" : "wrong");
    assert.equal(answered.questions[position].answer, value);
    assert.deepEqual(answered.questions[position].expected, entry.answers);
    assert.equal(answered.questions[position].example_translation, entry.example_translation);
    assert.equal(answered.position, position);
    if (verify && (position === 0 || position === 85)) {
      const other = question.options.find((option) => option !== value);
      const duplicate = await quiz({ action: "answer", id: initial.id, device, position, value: other });
      assert.equal(duplicate.revision, answered.revision);
      assert.equal(duplicate.questions[position].answer, value);
      const reload = await request(`/api/quiz?id=${initial.id}&device=${device}`);
      assert.equal(reload.position, position);
      assert.equal(reload.questions[position].mark, answered.questions[position].mark);
      const lateTime = await quiz({ action: "time", id: initial.id, device, position,
        elapsed_ms: 12000, segment_id: randomUUID(), captured_at: new Date().toISOString() });
      assert.equal(lateTime.revision, answered.revision);
      if (position === 0) {
        const jump = await quiz({ action: "position", id: initial.id, device, position: position + 2 });
        assert.equal(jump.position, position);
      }
    }
    if (position + 1 < initial.total) {
      current = await quiz({ action: "position", id: initial.id, device, position: position + 1 });
      if (verify && position === 0) {
        const back = await quiz({ action: "position", id: initial.id, device, position });
        assert.equal(back.position, position + 1);
        assert.equal(back.revision, current.revision);
        const duplicateNext = await quiz({ action: "position", id: initial.id, device, position: position + 1 });
        assert.equal(duplicateNext.revision, current.revision);
      }
    }
  }
  return quiz({ action: "submit", id: initial.id, device });
}
const passed = await answerSequential(exam, 85, true);
assert.equal(passed.status, "active");
assert.equal(passed.phase, "remedial-ready");
assert.equal(passed.score, 85);
assert.equal(passed.passed, true);
assert.equal(passed.pending, 0);
assert.equal(passed.correct + passed.wrong, 100);
assert.equal(passed.answeredCount, 100);
assert.equal(new Set(passed.questions.map((question) => question.number)).size, 100);
assert.equal(passed.concernCount, 1);
assert.equal(passed.reviewCount, 16);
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
const lateWhileReviewing = await quiz({ action: "answer", id: exam.id, device, position: 0, value: slowCorrect.options[0] });
assert.equal(lateWhileReviewing.revision, review.revision);
assert.equal(review.reviewMastered, 0, JSON.stringify({ mastered: review.reviewMastered, total: review.reviewTotal, current: review.reviewCurrentNumber }));
let wrongOnce = false;
while (review.status === "active") {
  const question = review.questions.find((item) => item.number === review.reviewCurrentNumber);
  const position = question.index;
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
assert.equal(review.score, 85);
assert.equal(review.passed, true);
assert.equal(review.remedialNumbers.length, 0);

const failedAttempt = await quiz({ action: "start", assignment, practice: false, device, camera: true });
assert.equal(failedAttempt.attempt_number, 2);
const failed = await answerSequential(failedAttempt, 84);
assert.equal(failed.status, "final");
assert.equal(failed.score, 84);
assert.equal(failed.passed, false);
const retry = await quiz({ action: "start", assignment, practice: false, device, camera: true });
assert.equal(retry.attempt_number, 3);
console.log("HTTP確認完了: 6択100問、ランダム選択肢、85%合格・即時採点・回答固定・順次出題、誤答復習、再受験、4択練習");
