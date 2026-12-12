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
const tomorrow = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" })
  .format(new Date(Date.parse(`${date}T00:00:00+09:00`) + 86_400_000));
const data = Array.from({ length: 4 }, (_, index) => ({
  number: 101 + index, word: `fixture-${index + 1}`, page: 1, kana: "",
  answers: [`meaning-${index + 1}`], aliases: [], example: "", target: "", explanation: "",
}));
assert.equal(data.length, 4);
await quiz(undefined, 401);
await request("/api/auth", { password: "incorrect-password" }, 401);
await login("admin");
assert.equal((await quiz({ action: "import", entries: data, source: "sample" })).imported, 4);
assert.deepEqual((await quiz({ action: "assignment", date, range: "101-104" })).missing, []);
assert.deepEqual((await quiz({ action: "assignment", date: tomorrow, range: "101-104" })).missing, []);
await request("/api/learning?source=today", undefined, 403);
const { assignments } = await quiz();
const assignment = assignments.find((item) => item.date === date).id;
const futureAssignment = assignments.find((item) => item.date === tomorrow).id;
await request(`/api/study?assignment=${assignment}`, undefined, 403);

await login("learner");
await request("/api/auth", { email: "unrelated@example.test", password: "learner-sample-password" });
assert.deepEqual(await request("/api/auth"), { role: "learner" });
await quiz({ action: "assignment", date, range: "101" }, 403);
const study = await request(`/api/study?assignment=${assignment}`);
assert.equal(study.entries.length, 4);
assert.deepEqual(study.entries.map((entry) => entry.number), [101, 102, 103, 104]);
assert.ok(study.entries.every((entry) => Array.isArray(entry.answers) && !("example" in entry) && !("target" in entry)));
assert.equal((await request(`/api/study?assignment=${futureAssignment}`)).entries.length, 4);
const preview = await request("/api/learning?source=today");
assert.deepEqual(preview.words.map((entry) => entry.number), [101, 102, 103, 104]);
assert.deepEqual(preview.missing, []);
const learning = await request("/api/learning", { action: "start", mode: "memorize", source: "today", range: "", batchSize: 5 }, 201);
assert.equal(learning.state.stage, "learn");
assert.equal(learning.state.batches.length, 1);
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
assert.equal((await request(`/api/quiz?id=${practice.id}`)).score, 4);

const written = await quiz({ action: "start", assignment, practice: false, device, camera: true });
assert.ok(written.questions.every((question) => !question.number && !question.expected && !question.options));
await request(`/api/quiz?id=${practice.id}`, undefined, 409);
await request(`/api/quiz?id=${written.id}&device=${randomUUID()}`, undefined, 409);
const first = await quiz({ action: "answer", id: written.id, device, position: 0, value: "採点待ちの回答" });
assert.equal(first.score, 0);
const review = await quiz({ action: "submit", id: written.id, device });
assert.equal(review.status, "review");
assert.equal(review.pending, 1);
assert.equal(review.questions[0].expected, undefined);

await login("admin");
const number = review.questions[0].number;
const graded = await quiz({ action: "grade", id: written.id, marks: { [number]: "correct" } });
assert.equal(graded.status, "final");
assert.equal(graded.score, 1);
assert.equal(graded.passed, false);

await login("learner");
const retry = await quiz({ action: "start", assignment, practice: false, device, camera: true });
assert.equal(retry.attempt_number, 2);
for (const question of retry.questions) {
  const entry = data.find((sample) => sample.word === question.word);
  await quiz({ action: "answer", id: retry.id, device, position: question.index, value: entry.answers[0] });
}
const result = await quiz({ action: "submit", id: retry.id, device });
assert.equal(result.status, "final");
assert.equal(result.score, 4);
assert.equal(result.passed, true);
console.log("HTTP確認成功：権限、150語登録、4択、記述の自動・手動採点、不合格と再受験、自動確定");
