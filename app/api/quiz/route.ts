import type { NextRequest } from "next/server";
import { z } from "zod";
import {
  CONFIDENCE_THRESHOLD_MS, EXAM_PASS_PERCENT, examPolicy, examAnswerLocked, sequentialAnswerPatch, sequentialNextAllowed, sequentialSubmitAllowed, exactMark, makeQuestions, parseRanges, report, secondsFor, settledExamMarks, todayJst,
  type Assignment, type Attempt, type Entry, type Mark,
} from "../../../lib/quiz";
import { collectExamStats, selectExamEntries, type HistoryAttempt } from "../../../lib/exam-history";
import { failure, identity, json, RequestError, sameOrigin } from "../../../lib/supabase";

type Viewer = Awaited<ReturnType<typeof identity>>;
const uuid = z.uuid();
const shortText = z.string().trim().max(800);
const entrySchema = z.object({
  number: z.number().int().min(1).max(2020), word: z.string().trim().min(1).max(120),
  page: z.number().int().min(1).max(1000).nullable().optional(),
  kana: shortText.default(""), answers: z.array(z.string().trim().min(1).max(160)).min(1).max(20),
  ipa: shortText.default(""), part_of_speech: shortText.default(""), example_translation: shortText.default(""), example_translation_targets: z.array(shortText).max(10).default([]), contextual_meaning: shortText.default(""),
  study_explanation: shortText.default(""), memory_hint: shortText.default(""),
  aliases: z.array(z.string().trim().min(1).max(160)).max(40).default([]),
  example: shortText.default(""), target: shortText.default(""), explanation: shortText.default(""),
});
const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("import"), entries: z.array(entrySchema).min(1).max(2020), source: z.enum(["sample", "permitted"]) }),
  z.object({ action: z.literal("assignment"), date: z.iso.date(), range: z.string().max(2000), withdrawn: z.boolean().default(false) }),
  z.object({ action: z.literal("start"), assignment: uuid, practice: z.boolean(), device: uuid, camera: z.boolean().default(false) }),
  z.object({ action: z.literal("answer"), id: uuid, device: uuid, position: z.number().int().min(0), value: z.string().max(240), review_number: z.number().int().min(1).max(2020).optional(), expected_revision: z.number().int().min(0).optional() }),
  z.object({ action: z.literal("time"), id: uuid, device: uuid, position: z.number().int().min(0), elapsed_ms: z.number().int().min(1).max(12000), segment_id: uuid, captured_at: z.iso.datetime() }),
  z.object({ action: z.literal("position"), id: uuid, device: uuid, position: z.number().int().min(0) }),
  z.object({ action: z.literal("submit"), id: uuid, device: uuid }),
  z.object({ action: z.literal("remedial-begin"), id: uuid, device: uuid }),
  z.object({ action: z.literal("remedial-next"), id: uuid, device: uuid, expected_revision: z.number().int().min(0).optional() }),
  z.object({ action: z.literal("abandon"), id: uuid, device: uuid }),
  z.object({ action: z.literal("event"), id: uuid, device: uuid, kind: z.enum(["tab-hidden", "fullscreen-exit", "camera-stop", "camera-resume", "offline", "online"]) }),
  z.object({ action: z.literal("pause"), id: uuid, paused: z.boolean() }),
  z.object({ action: z.literal("grade"), id: uuid, marks: z.record(z.string().regex(/^\d{1,4}$/), z.enum(["correct", "partial", "wrong"])) }),
  z.object({ action: z.literal("invalidate"), id: uuid, reason: z.string().trim().min(1).max(300) }),
]);
type Action = z.infer<typeof actionSchema>;

function check(error: unknown) {
  if (error) throw new RequestError("保存または読み込みに失敗しました。再試行してください。", 503);
}

async function getAttempt(viewer: Viewer, id: string) {
  const { data, error } = await viewer.db.from("attempts").select("*").eq("id", id).maybeSingle();
  check(error);
  if (!data || (viewer.role !== "admin" && data.learner !== viewer.id)) throw new RequestError("受験が見つかりません。", 404);
  return data as Attempt;
}

async function activeExam(viewer: Viewer) {
  const { data, error } = await viewer.db.from("attempts").select("id")
    .eq("learner", viewer.id).eq("practice", false).eq("status", "active").maybeSingle();
  check(error);
  return data as { id: string } | null;
}

function detail(attempt: Attempt, admin: boolean) {
  const active = attempt.status === "active";
  const liveExam = active && !attempt.practice;
  const summary = report(attempt);
  const remedial = summary.phase === "remedial";
  const remedialReady = summary.phase === "remedial-ready";
  const lastRemedial = attempt.events.filter((event) => event.kind === "remedial-answer");
  const remedialState = attempt.remedial_state ?? null;
  const currentReviewNumber = remedialState?.roundNumbers[remedialState.cursor] ?? summary.remedialNumbers[0];
  const displayMarks = summary.examMode && attempt.submitted_at ? settledExamMarks(attempt) : attempt.marks;
  const now = Date.now();
  const pause = attempt.paused_at ? Math.min(attempt.pause_remaining, Math.max(0, now - Date.parse(attempt.paused_at))) : 0;
  const cameraPaused = (attempt.pause_reason ?? "").split(",").includes("camera");
  const sequentialLive = summary.sequentialFeedback && summary.phase === "exam" && active && !attempt.submitted_at;
  const questions = attempt.questions.map((question, index) => {
    // Preserve indexes for resume, but never send unseen prompts/answers in the new exam.
    if (sequentialLive && index !== attempt.position) return {
      index, word: "", kana: "", example: "", target: "", answer: "", remedialAnswer: "",
    };
    const marked = question.number in displayMarks;
    const last = lastRemedial.filter((event) => event.number === question.number).at(-1);
    const remedialLast = remedialState && question.number === currentReviewNumber && remedialState.waitingForNext ? last : undefined;
    const remedialFeedbackShown = remedialState ? !!remedialLast : remedial && !!last;
    const revealed = !active || (attempt.practice && marked) || remedialReady || remedialFeedbackShown || (sequentialLive && marked && examAnswerLocked(attempt, index));
    return {
      index, page: question.page, word: question.word, kana: question.kana, ipa: question.ipa, part_of_speech: question.part_of_speech,
      example: !attempt.practice ? question.example : "", example_translation: !attempt.practice && (!sequentialLive || revealed) ? question.example_translation : "", target: question.target,
      example_translation_targets: !sequentialLive || revealed ? question.example_translation_targets : [],
      options: question.options, answer: admin && liveExam ? "" : attempt.answers[question.number] ?? "",
      remedialAnswer: remedialLast?.value ?? "", remedialMark: remedialLast ? remedialLast.correct ? "correct" : "wrong" : undefined,
      ...(attempt.status !== "active" || attempt.submitted_at ? { answerTimeMs: attempt.answer_times_ms?.[String(question.number)] ?? null } : {}),
      ...(!active || revealed || remedial ? { number: question.number } : {}),
      ...(revealed ? {
        expected: question.answers, explanation: question.explanation,
        mark: displayMarks[question.number],
      } : {}),
    };
  });
  return {
    ...summary, revision: attempt.revision, now, cameraPaused, paused: !!attempt.paused_at,
    sample: attempt.questions.every((question) => question.source === "sample"),
    deadline: attempt.deadline ? Date.parse(attempt.deadline) + pause : null,
    pausedUntil: attempt.paused_at ? Date.parse(attempt.paused_at) + attempt.pause_remaining : 0,
    pauseRemaining: attempt.pause_remaining - pause, position: attempt.position,
    questions: admin && liveExam ? [] : questions, events: !active || admin ? attempt.events : [],
    answeredCount: Object.values(attempt.answers).filter((answer) => answer.trim()).length,
    reviewTotal: summary.examMode && attempt.submitted_at ? summary.initialReviewNumbers.length : remedialState?.initialNumbers.length,
    reviewMastered: remedialState?.masteredNumbers.length,
    reviewCurrentNumber: currentReviewNumber,
    reviewRound: remedialState?.round,
    reviewWaitingForNext: remedialState?.waitingForNext ?? false,
  };
}

async function allExamHistory(viewer: Viewer, learnerId = viewer.id) {
  const pageSize = 500;
  const attempts: HistoryAttempt[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await viewer.db.from("attempts")
      .select("id,assignment,status,practice,started_at,submitted_at,questions,answers,marks,events,answer_times_ms")
      .eq("learner", learnerId).eq("practice", false).neq("status", "invalid")
      .contains("events", [{ kind: "six-choice-exam" }])
      .order("started_at", { ascending: true }).range(offset, offset + pageSize - 1);
    check(error);
    attempts.push(...((data ?? []) as HistoryAttempt[]));
    if ((data?.length ?? 0) < pageSize) break;
  }
  return attempts;
}

async function resultDetail(viewer: Viewer, attempt: Attempt, admin: boolean) {
  const result = detail(attempt, admin);
  if (!report(attempt).examMode || !attempt.submitted_at) return result;
  // Historical aggregates are supplementary result metadata. A history-query outage
  // must not turn a successfully saved submission into an apparent submission failure.
  let stats: ReturnType<typeof collectExamStats> | null = null;
  try { stats = collectExamStats(await allExamHistory(viewer, attempt.learner)); } catch { /* keep submission result available */ }
  const threshold = attempt.events.find((event) => event.kind === "six-choice-exam")?.threshold_ms ?? CONFIDENCE_THRESHOLD_MS;
  const questions = (result.questions as Array<Record<string, unknown> & { number?: number; mark?: Mark }>).map((question) => {
    const number = Number(question.number);
    const time = attempt.answer_times_ms?.[String(number)] ?? null;
    const classification = question.mark === "wrong" ? "wrong" : question.mark === "correct" && time !== null
      ? time >= threshold ? "concern" : "normal" : "unknown";
    return { ...question, answerTimeMs: time, classification, history: stats?.get(number) ?? null };
  });
  const concernCount = questions.filter((question) => question.classification === "concern").length;
  const errorCount = questions.filter((question) => question.classification === "wrong").length;
  return { ...result, questions, confidenceThresholdMs: threshold, errorCount, concernCount, reviewCount: errorCount + concernCount };
}

async function update(viewer: Viewer, attempt: Attempt, patch: object, beforeDeadline = false) {
  const { data, error } = await viewer.db.rpc("update_attempt", {
    p_id: attempt.id, p_revision: attempt.revision, p_patch: patch, p_before_deadline: beforeDeadline,
  }).maybeSingle();
  check(error);
  if (!data) throw new RequestError("受験の状態が更新されました。読み込み直してから続けてください。", 409);
  return data as Attempt;
}

async function finalizeExpired(viewer: Viewer) {
  const { data, error } = await viewer.db.from("attempts").select("*")
    .eq("status", "active").eq("practice", false).not("deadline", "is", null).limit(200);
  check(error);
  const now = Date.now();
  for (const row of (data ?? []) as Attempt[]) {
    if (!row.deadline) continue;
    const deadline = Date.parse(row.deadline!);
    const pausedFor = row.paused_at ? Math.min(row.pause_remaining, Math.max(0, now - Date.parse(row.paused_at))) : 0;
    const effectiveDeadline = deadline + (row.paused_at ? row.pause_remaining : 0);
    if (effectiveDeadline > now) continue;
    const examMode = row.events.some((event) => event.kind === "six-choice-exam");
    const marks = examMode ? Object.fromEntries(row.questions.map((question) => [
      question.number, row.answers[question.number] === question.answers[0] ? "correct" : "wrong",
    ])) as Record<string, Mark> : Object.fromEntries(row.questions.flatMap((question) => {
      const value = row.answers[question.number] ?? "";
      const mark = row.marks[question.number] ?? (value.trim() ? exactMark(question, value) : undefined);
      return mark ? [[question.number, mark]] : [[question.number, "wrong"]];
    })) as Record<string, Mark>;
    const tally = Object.values(marks).reduce((result, mark) => {
      if (mark === "correct" || mark === "partial") result.score++;
      if (mark === "partial") result.pending++;
      return result;
    }, { score: 0, pending: 0 });
    const passed = tally.score * 100 >= row.questions.length * examPolicy(row).passPercent;
    const wrongCount = row.questions.length - tally.score;
    const confidenceThreshold = row.events.find((event) => event.kind === "six-choice-exam")?.threshold_ms ?? CONFIDENCE_THRESHOLD_MS;
    const hasConcern = examMode && row.questions.some((question) => row.answers[String(question.number)] === question.answers[0]
      && (row.answer_times_ms?.[String(question.number)] ?? 0) >= confidenceThreshold);
    const at = new Date(now).toISOString();
    const remedial = examMode && passed && (wrongCount > 0 || hasConcern);
    await update(viewer, row, {
      marks,
      status: remedial ? "active" : examMode ? "final" : markStatus(row, marks),
      submitted_at: new Date(deadline + pausedFor).toISOString(), deadline: null,
      events: remedial ? [...row.events, { kind: "remedial-start", at }] : row.events,
    });
  }
}

async function entries(viewer: Viewer) {
  const all: Entry[] = [];
  for (let offset = 0; offset < 2020; offset += 500) {
    const { data, error } = await viewer.db.from("entries").select("*").order("number").range(offset, offset + 499);
    check(error);
    all.push(...(data as Entry[]));
    if ((data?.length ?? 0) < 500) break;
  }
  return all;
}

async function start(viewer: Viewer, input: Extract<Action, { action: "start" }>) {
  const existing = await activeExam(viewer);
  if (existing && input.practice) throw new RequestError("本番テストの終了後に4択を利用できます。", 409);
  if (existing && !input.practice) {
    const attempt = await getAttempt(viewer, existing.id);
    if (attempt.device !== input.device) throw new RequestError("開始したPCのタブで受験を続けてください。", 409);
    return detail(attempt, false);
  }
  if (!input.practice && !input.camera) throw new RequestError("カメラの動作を確認してください。");

  const { data, error } = await viewer.db.from("assignments").select("*").eq("id", input.assignment).maybeSingle();
  check(error);
  const assignment = data as Assignment | null;
  if (!assignment || assignment.withdrawn || assignment.date > todayJst()) throw new RequestError("この予定は開始できません。", 409);
  const { data: previous, error: historyError } = await viewer.db.from("attempts").select("*")
    .eq("learner", viewer.id).eq("assignment", assignment.id).eq("practice", input.practice)
    .order("attempt_number", { ascending: false }).limit(1).maybeSingle();
  check(historyError);
  const latest = previous as Attempt | null;
  if (latest?.status === "active") return detail(latest, false);
  const all = await entries(viewer);
  const byNumber = new Map(all.map((entry) => [entry.number, entry]));
  const missing = assignment.numbers.filter((number) => !byNumber.has(number));
  if (missing.length) throw new RequestError(`未登録の番号があります（${missing.slice(0, 12).join("、")}）。`, 409);
  const scope = assignment.numbers.map((number) => byNumber.get(number)!);
  let selected: Entry[];
  if (input.practice) selected = scope;
  else {
    try { selected = selectExamEntries(scope); }
    catch (error) { throw new RequestError((error as Error).message, 409); }
  }
  if (!input.practice && selected.length !== 100) throw new RequestError("本番テストには、登録済みの試験範囲が100語以上必要です。", 409);
  if (new Set(selected.map((entry) => entry.source)).size > 1) {
    throw new RequestError("自作サンプルと実教材は別の予定で出題してください。", 409);
  }
  const pool = scope.every((entry) => entry.source === "sample")
    ? all.filter((entry) => entry.source === "sample") : all.filter((entry) => entry.source === "permitted");
  let questions;
  try { questions = makeQuestions(selected, pool, input.practice, input.practice ? 4 : 6); }
  catch (error) { throw new RequestError((error as Error).message); }
  const { data: created, error: createError } = await viewer.db.from("attempts").insert({
    learner: viewer.id, assignment: assignment.id, practice: input.practice, status: "active",
    attempt_number: (latest?.attempt_number ?? 0) + 1, questions,
    deadline: input.practice ? null : new Date(Date.now() + 1000 * secondsFor(questions.length)).toISOString(),
    device: input.practice ? null : input.device,
    events: input.practice ? [] : [
      { kind: "camera-ready", at: new Date().toISOString() },
      { kind: "six-choice-exam", at: new Date().toISOString(), range: [...assignment.numbers], threshold_ms: CONFIDENCE_THRESHOLD_MS, pass_percent: EXAM_PASS_PERCENT, sequential_feedback: true },
    ],
  }).select().single();
  if (createError?.code === "23505") throw new RequestError("すでに開始された受験があります。ホームを更新してください。", 409);
  check(createError);
  return detail(created as Attempt, false);
}

function markStatus(attempt: Attempt, marks: Record<string, Mark>) {
  return attempt.questions.every((question) => marks[question.number]) ? "final" : "review";
}

function pausePatch(attempt: Attempt, reason: "camera" | "admin", paused: boolean) {
  const reasons = new Set((attempt.pause_reason ?? "").split(",").filter(Boolean));
  if (paused) reasons.add(reason);
  else reasons.delete(reason);
  const now = Date.now();
  if (reasons.size) return { pause_reason: [...reasons].join(","), paused_at: attempt.paused_at ?? new Date(now).toISOString() };
  const elapsed = attempt.paused_at ? Math.min(attempt.pause_remaining, Math.max(0, now - Date.parse(attempt.paused_at))) : 0;
  return {
    pause_reason: null, paused_at: null, pause_remaining: attempt.pause_remaining - elapsed,
    deadline: attempt.deadline ? new Date(Date.parse(attempt.deadline) + elapsed).toISOString() : null,
  };
}

function logEvent(attempt: Attempt, kind: string) {
  return [...attempt.events, { kind, at: new Date().toISOString() }];
}

function shuffleNumbers(numbers: number[]) {
  const result = [...numbers];
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

export async function GET(request: NextRequest) {
  try {
    const viewer = await identity();
    await finalizeExpired(viewer);
    const id = request.nextUrl.searchParams.get("id");
    if (id) {
      if (!uuid.safeParse(id).success) throw new RequestError("受験番号が正しくありません。");
      const attempt = await getAttempt(viewer, id);
      if (viewer.role === "learner") {
        const existing = await activeExam(viewer);
        if (existing && existing.id !== id) throw new RequestError("本番テストの終了後に結果を確認できます。", 409);
        if (attempt.status === "active" && !attempt.practice && attempt.device !== request.nextUrl.searchParams.get("device")) {
          throw new RequestError("開始したPCのタブで受験を続けてください。", 409);
        }
      }
      return json(attempt.status !== "active" || attempt.submitted_at
        ? await resultDetail(viewer, attempt, viewer.role === "admin")
        : detail(attempt, viewer.role === "admin"));
    }
    const assignmentQuery = viewer.db.from("assignments").select("*").order("date", { ascending: false }).limit(100);
    const attemptQuery = viewer.db.from("attempts").select("*").order("started_at", { ascending: false }).limit(60);
    const [assigned, history, count] = await Promise.all([
      viewer.role === "learner" ? assignmentQuery.eq("withdrawn", false) : assignmentQuery,
      viewer.role === "learner" ? attemptQuery.eq("learner", viewer.id) : attemptQuery,
      viewer.role === "admin" ? viewer.db.from("entries").select("number", { count: "exact", head: true }) : null,
    ]);
    check(assigned.error); check(history.error); check(count?.error);
    return json({ assignments: assigned.data, attempts: (history.data as Attempt[]).map(report), count: count?.count });
  } catch (error) { return failure(error); }
}

export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    const viewer = await identity();
    const raw = await request.text();
    if (raw.length > 3_000_000) throw new RequestError("ファイルを分割して登録してください。", 413);
    let decoded;
    try { decoded = JSON.parse(raw); } catch { throw new RequestError("JSONの形式を確認してください。"); }
    const parsed = actionSchema.safeParse(decoded);
    if (!parsed.success) throw new RequestError("入力の形式や文字数を確認してください。");
    const input = parsed.data;
    if (input.action === "time") {
      const attempt = await getAttempt(viewer, input.id);
      if (attempt.device !== input.device) throw new RequestError("Attempt device mismatch", 409);
      const question = attempt.questions[input.position];
      if (!question || attempt.practice || attempt.status !== "active" || attempt.submitted_at
        || !attempt.events.some((event) => event.kind === "six-choice-exam")) {
        throw new RequestError("This attempt cannot record answer time", 409);
      }
      if (examPolicy(attempt).sequentialFeedback && (input.position !== attempt.position || examAnswerLocked(attempt, input.position))) {
        // A delayed timer upload must not extend response time after the answer is locked.
        return json(detail(attempt, false));
      }
      const { data, error } = await viewer.db.rpc("record_attempt_time_segment", {
        p_id: attempt.id, p_learner: viewer.id, p_device: input.device, p_revision: attempt.revision,
        p_segment_id: input.segment_id, p_number: question.number, p_elapsed_ms: input.elapsed_ms,
        p_captured_at: input.captured_at,
      }).maybeSingle();
      check(error);
      if (!data) throw new RequestError("Answer time could not be saved", 409);
      return json(detail(data as Attempt, false));
    }
    const adminAction = ["import", "assignment", "grade", "pause", "invalidate"].includes(input.action);
    if (adminAction !== (viewer.role === "admin")) throw new RequestError("この操作の権限がありません。", 403);
    if (input.action === "import") {
      const seen = new Set<number>();
      for (const entry of input.entries) {
        if (seen.has(entry.number)) throw new RequestError(`番号 ${entry.number} が重複しています。`);
        seen.add(entry.number);
        if (entry.target && !entry.example.includes(entry.target)) throw new RequestError(`番号 ${entry.number} の強調語が例文にありません。`);
      }
      const { error } = await viewer.db.from("entries").upsert(input.entries.map((entry) => ({ ...entry, answers: entry.contextual_meaning ? [...new Set([...entry.answers, entry.contextual_meaning])] : entry.answers, source: input.source })));
      check(error);
      return json({ imported: input.entries.length });
    }
    if (input.action === "assignment") {
      let numbers;
      try { numbers = parseRanges(input.range); } catch (error) { throw new RequestError((error as Error).message); }
      const { error } = await viewer.db.from("assignments").upsert(
        { date: input.date, numbers, withdrawn: input.withdrawn }, { onConflict: "date" },
      );
      check(error);
      const available = new Set((await entries(viewer)).map((entry) => entry.number));
      return json({ missing: numbers.filter((number) => !available.has(number)) });
    }
    await finalizeExpired(viewer);
    if (input.action === "start") return json(await start(viewer, input));
    const attempt = await getAttempt(viewer, input.id);

    if (input.action === "grade") {
      if (attempt.events.some((event) => event.kind === "six-choice-exam")) {
        throw new RequestError("6択テストは自動採点のため、管理者による判定変更はできません。", 409);
      }
      if (attempt.status !== "review" && attempt.status !== "final") throw new RequestError("提出済みの受験だけ採点できます。", 409);
      const allowed = new Set(attempt.questions.map((question) => String(question.number)));
      if (Object.keys(input.marks).some((number) => !allowed.has(number))) throw new RequestError("対象外の問題が含まれています。");
      const marks = { ...attempt.marks, ...input.marks };
      return json(detail(await update(viewer, attempt, {
        marks, status: markStatus(attempt, marks), events: logEvent(attempt, "graded"),
        grade_history: [...attempt.grade_history, { at: new Date().toISOString(), admin: viewer.id, previous: attempt.marks, marks }],
      }), true));
    }
    if (input.action === "invalidate") {
      if (attempt.status === "active") throw new RequestError("受験が提出された後に無効化できます。", 409);
      return json(detail(await update(viewer, attempt, { status: "invalid", invalid_reason: input.reason }), true));
    }
    if (input.action === "pause") {
      if (attempt.status !== "active" || attempt.practice) throw new RequestError("有効な本番テストを選んでください。", 409);
      return json(detail(await update(viewer, attempt, {
        ...pausePatch(attempt, "admin", input.paused),
        events: logEvent(attempt, input.paused ? "admin-pause" : "admin-resume"),
      }), true));
    }
    const currentExam = await activeExam(viewer);
    if (currentExam && currentExam.id !== attempt.id) throw new RequestError("本番テストの終了後にこの操作を利用できます。", 409);
    if (!attempt.practice && attempt.device !== input.device && input.action !== "abandon") {
      throw new RequestError("開始したPCのタブで受験を続けてください。", 409);
    }
    const sequential = examPolicy(attempt).sequentialFeedback;
    if (attempt.status !== "active") return json(sequential && attempt.submitted_at
      ? await resultDetail(viewer, attempt, false) : detail(attempt, false));

    if (input.action === "abandon") {
      if (attempt.practice) throw new RequestError("単語トレーニングは中止できません。", 409);
      if (attempt.submitted_at && attempt.events.some((event) => event.kind === "six-choice-exam")) return json(detail(attempt, false));
      return json(detail(await update(viewer, attempt, {
        status: "invalid", invalid_reason: "学習者が中止", submitted_at: new Date().toISOString(),
        paused_at: null, pause_reason: null, events: logEvent(attempt, "learner-abandon"),
      }), false));
    }

    if (input.action === "event") {
      if (attempt.practice) throw new RequestError("本番テストを選んでください。");
      const patch = input.kind === "camera-stop" || input.kind === "camera-resume"
        ? pausePatch(attempt, "camera", input.kind === "camera-stop") : {};
      return json(detail(await update(viewer, attempt, { ...patch, events: logEvent(attempt, input.kind) }), false));
    }
    if (input.action === "remedial-begin") {
      const summary = report(attempt);
      if (!summary.examMode || summary.phase !== "remedial-ready") throw new RequestError("開始できる誤答復習がありません。", 409);
      const initialNumbers = summary.initialReviewNumbers as number[];
      return json(detail(await update(viewer, attempt, {
        events: logEvent(attempt, "remedial-begin"), position: 0,
        remedial_state: {
          initialNumbers, masteredNumbers: [], roundNumbers: shuffleNumbers(initialNumbers),
          round: 1, cursor: 0, waitingForNext: false,
        },
      }), false));
    }
    if (input.action === "remedial-next") {
      const state = attempt.remedial_state;
      if (input.expected_revision !== undefined && input.expected_revision !== attempt.revision) {
        return json(detail(attempt, false));
      }
      if (!state?.waitingForNext || report(attempt).phase !== "remedial") {
        return json(detail(attempt, false));
      }
      const masteredNumbers = [...new Set(state.masteredNumbers)];
      const initialNumbers = report(attempt).initialReviewNumbers as number[];
      const nextCursor = state.cursor + 1;
      if (nextCursor < state.roundNumbers.length) {
        return json(detail(await update(viewer, attempt, {
          remedial_state: { ...state, initialNumbers, masteredNumbers, cursor: nextCursor, waitingForNext: false },
          events: logEvent(attempt, "remedial-next"),
        }), false));
      }
      const remaining = initialNumbers.filter((number) => !masteredNumbers.includes(number));
      if (!remaining.length) {
        const finished = await update(viewer, attempt, {
          remedial_state: { ...state, initialNumbers, masteredNumbers, cursor: nextCursor, waitingForNext: false },
          status: "final", events: logEvent(attempt, "remedial-complete"),
        });
        return json(await resultDetail(viewer, finished, false));
      }
      return json(detail(await update(viewer, attempt, {
        remedial_state: {
          ...state, initialNumbers, masteredNumbers, roundNumbers: shuffleNumbers(remaining),
          round: state.round + 1, cursor: 0, waitingForNext: false,
        },
        events: logEvent(attempt, "remedial-next-round"),
      }), false));
    }
    if (input.action === "submit") {
      if (attempt.practice) throw new RequestError("4択確認テストは全問の回答後に完了します。", 409);
      const examMode = attempt.events.some((event) => event.kind === "six-choice-exam");
      if (examMode) {
        if (attempt.submitted_at) return json(await resultDetail(viewer, attempt, false));
        if (sequential && !sequentialSubmitAllowed(attempt)) throw new RequestError("最後の問題まで回答してから提出してください。", 409);
        const marks = settledExamMarks(attempt);
        const score = Object.values(marks).filter((mark) => mark === "correct").length;
        const passed = score * 100 >= attempt.questions.length * examPolicy(attempt).passPercent;
        const threshold = attempt.events.find((event) => event.kind === "six-choice-exam")?.threshold_ms ?? CONFIDENCE_THRESHOLD_MS;
        const reviewNumbers = attempt.questions.filter((question) => marks[String(question.number)] === "wrong"
          || (marks[String(question.number)] === "correct"
            && (attempt.answer_times_ms?.[String(question.number)] ?? 0) >= threshold)).map(({ number }) => number);
        const at = new Date().toISOString();
        const finalized = await update(viewer, attempt, {
          marks, submitted_at: at, deadline: null,
          status: passed && reviewNumbers.length > 0 ? "active" : "final",
          events: [...attempt.events, ...(passed && reviewNumbers.length > 0 ? [{ kind: "remedial-start", at }] : [])],
        }, sequential);
        return json(await resultDetail(viewer, finalized, false));
      }
      const marks = Object.fromEntries(attempt.questions.flatMap((question) => {
        const answer = attempt.answers[question.number] ?? "";
        const mark = attempt.marks[question.number] ?? (answer.trim() ? exactMark(question, answer) : undefined);
        return mark ? [[question.number, mark]] : [];
      }));
      return json(detail(await update(viewer, attempt, {
        marks, status: markStatus(attempt, marks), submitted_at: new Date().toISOString(),
      }), false));
    }
    const reviewMode = report(attempt).phase === "remedial"
      && attempt.events.some((event) => event.kind === "six-choice-exam");
    if (reviewMode && input.action === "answer") {
      if (sequential && input.review_number === undefined) return json(detail(attempt, false));
      if (input.expected_revision !== undefined && input.expected_revision !== attempt.revision) {
        return json(detail(attempt, false));
      }
      const question = input.review_number === undefined
        ? attempt.questions[input.position]
        : attempt.questions.find((item) => item.number === input.review_number);
      if (!question) return json(detail(attempt, false));
      const initialNumbers = report(attempt).initialReviewNumbers as number[];
      const priorCorrect = attempt.events.filter((event) => event.kind === "remedial-answer" && event.correct && event.number)
        .map((event) => Number(event.number));
      const state = attempt.remedial_state ?? {
        initialNumbers, masteredNumbers: [...new Set(priorCorrect)],
        roundNumbers: shuffleNumbers(initialNumbers.filter((number) => !priorCorrect.includes(number))),
        round: 1, cursor: 0, waitingForNext: false,
      };
      const currentNumber = state.roundNumbers[state.cursor] ?? report(attempt).remedialNumbers[0];
      if (state.waitingForNext) return json(detail(attempt, false));
      if (currentNumber !== question.number || !question.options?.includes(input.value)) {
        return json(detail(attempt, false));
      }
      const correct = input.value === question.answers[0];
      const events = [...attempt.events, { kind: "remedial-answer", at: new Date().toISOString(), number: question.number, value: input.value, correct }];
      const masteredNumbers = correct ? [...new Set([...state.masteredNumbers, question.number])] : state.masteredNumbers;
      return json(detail(await update(viewer, attempt, {
        events, position: attempt.questions.findIndex((item) => item.number === question.number),
        remedial_state: { ...state, initialNumbers, masteredNumbers, waitingForNext: true },
      }), false));
    }
    const question = attempt.questions[input.position];
    if (!question) throw new RequestError("対象の問題がありません。");
    if (input.action === "position") {
      if (report(attempt).phase === "remedial") throw new RequestError("誤答復習では表示中の問題に回答してください。", 409);
      if (sequential) {
        if (attempt.submitted_at) return json(await resultDetail(viewer, attempt, false));
        if (!sequentialNextAllowed(attempt, input.position)) return json(detail(attempt, false));
      }
      return json(detail(await update(viewer, attempt, { position: input.position }, true), false));
    }
    const sixChoice = attempt.events.some((event) => event.kind === "six-choice-exam");
    if (sixChoice && attempt.submitted_at) return json(sequential ? await resultDetail(viewer, attempt, false) : detail(attempt, false));
    if (sixChoice && !question.options?.includes(input.value)) throw new RequestError("問題に表示された選択肢から選んでください。", 400);
    if (sequential && sixChoice) {
      const patch = sequentialAnswerPatch(attempt, input.position, input.value);
      if (!patch) return json(detail(attempt, false));
      return json(detail(await update(viewer, attempt, patch, true), false));
    }
    if (attempt.practice && (question.number in attempt.answers || !question.options?.includes(input.value))) {
      throw new RequestError("回答済み、または無効な選択肢です。", 409);
    }
    const answers = { ...attempt.answers, [question.number]: input.value };
    const mark = sixChoice ? undefined : exactMark(question, input.value);
    const marks = { ...attempt.marks };
    if (attempt.practice) marks[question.number] = mark ?? "wrong";
    else if (!sixChoice && mark) marks[question.number] = mark;
    else delete marks[question.number];
    const complete = attempt.practice && Object.keys(answers).length === attempt.questions.length;
    return json(detail(await update(viewer, attempt, {
      answers, marks, position: input.position,
      ...(complete ? { status: "final", submitted_at: new Date().toISOString() } : {}),
    }, true), false));
  } catch (error) { return failure(error); }
}
