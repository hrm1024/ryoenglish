import type { NextRequest } from "next/server";
import { z } from "zod";
import { parseRanges, todayJst, type Entry } from "../../../lib/quiz";
import { createStudyState, type StudySource, type StudyWord } from "../../../lib/study";
import { collectWeakWordHistory, type PaperWeakEvent, type WeakAttempt } from "../../../lib/weak-words";
import { failure, identity, json, RequestError, sameOrigin } from "../../../lib/supabase";

const uuid = z.uuid();
const sourceSchema = z.enum(["today", "range", "weak", "unlearned"]);
const sizeSchema = z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(20), z.literal(30), z.literal(50), z.literal(100)]);
const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), mode: z.enum(["memorize", "weak", "quiz-only"]), source: sourceSchema, range: z.string().max(2000).default(""), batchSize: sizeSchema }),
  z.object({ action: z.literal("save"), id: uuid, revision: z.number().int().min(0), state: z.record(z.string(), z.unknown()) }),
]);

type Viewer = Awaited<ReturnType<typeof identity>>;

async function allEntries(viewer: Viewer) {
  const entries: Entry[] = [];
  const pageSize = 1000;
  for (let offset = 0; offset < 2020; offset += pageSize) {
    const { data, error } = await viewer.db.from("entries").select("*").order("number").range(offset, Math.min(offset + pageSize - 1, 2019));
    if (error) throw new RequestError("単語データを読み込めませんでした。", 503);
    entries.push(...(data as Entry[]));
    if (data.length < pageSize) break;
  }
  return entries;
}

async function weakHistory(viewer: Viewer) {
  const pageSize = 500;
  const attempts: WeakAttempt[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await viewer.db.from("attempts")
      .select("id,status,submitted_at,questions,answers,marks,events")
      .eq("learner", viewer.id).neq("status", "invalid").not("submitted_at", "is", null)
      .contains("events", [{ kind: "six-choice-exam" }])
      .order("started_at", { ascending: true }).range(offset, offset + pageSize - 1);
    if (error) throw new RequestError("本番テストの誤答履歴を読み込めませんでした。", 503);
    attempts.push(...(data as WeakAttempt[]));
    if (data.length < pageSize) break;
  }
  const paperEvents: PaperWeakEvent[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await viewer.db.from("paper_weak_events")
      .select("number,recorded_date,test_id").eq("learner", viewer.id)
      .order("source_order", { ascending: true }).range(offset, offset + pageSize - 1);
    if (error) throw new RequestError("紙テストの誤答履歴を読み込めませんでした。", 503);
    paperEvents.push(...(data as PaperWeakEvent[]));
    if (data.length < pageSize) break;
  }
  return { attempts, paperEvents, weakWords: collectWeakWordHistory(attempts, paperEvents) };
}

async function learningSessions(viewer: Viewer) {
  const sessions: Array<{ miss_counts: Record<string, number>; covered_numbers: number[] }> = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await viewer.db.from("learning_sessions")
      .select("miss_counts,covered_numbers").eq("learner", viewer.id)
      .range(offset, offset + pageSize - 1);
    if (error) throw new RequestError("学習履歴を読み込めませんでした。", 503);
    sessions.push(...(data as typeof sessions));
    if (data.length < pageSize) break;
  }
  return sessions;
}

async function resolveScope(viewer: Viewer, source: StudySource, range: string) {
  let requested: number[];
  let sourceLabel: string;
  let weakStats: ReturnType<typeof collectWeakWordHistory> | undefined;
  if (source === "today") {
    const { data, error } = await viewer.db.from("assignments").select("numbers,date,withdrawn").eq("date", todayJst()).maybeSingle();
    if (error) throw new RequestError("今日の学習範囲を読み込めませんでした。", 503);
    if (!data || data.withdrawn) throw new RequestError("今日の学習範囲は設定されていません。管理者に範囲設定を依頼してください。", 404);
    requested = data.numbers as number[];
    sourceLabel = `今日の範囲 ${todayJst()}`;
  } else if (source === "range") {
    try { requested = parseRanges(range); } catch (error) { throw new RequestError((error as Error).message); }
    sourceLabel = range.trim();
  } else if (source === "weak") {
    const history = await weakHistory(viewer);
    const weakNumbers = history.weakWords.map(({ number }) => number);
    weakStats = history.weakWords;
    if (range.trim()) {
      let filterNumbers: number[];
      try { filterNumbers = parseRanges(range); } catch (error) { throw new RequestError((error as Error).message); }
      const filter = new Set(filterNumbers);
      requested = weakNumbers.filter((number) => filter.has(number));
      sourceLabel = `${range.trim()}の苦手単語`;
    } else {
      requested = weakNumbers;
      sourceLabel = "苦手単語";
    }
  } else {
    const [entries, sessions] = await Promise.all([allEntries(viewer), learningSessions(viewer)]);
    const covered = new Set(sessions.flatMap((session) => session.covered_numbers ?? []));
    requested = entries.map((entry) => entry.number).filter((number) => !covered.has(number));
    sourceLabel = "未学習単語";
  }
  const entries = await allEntries(viewer);
  const byNumber = new Map(entries.map((entry) => [entry.number, entry]));
  const missing = requested.filter((number) => !byNumber.has(number));
  const words = requested.filter((number) => byNumber.has(number)).map((number) => byNumber.get(number)!)
    .sort((a, b) => a.number - b.number)
    .map(({ number, page, word, kana, ipa, part_of_speech, answers, example, target, example_translation, example_translation_targets, contextual_meaning, explanation, study_explanation, memory_hint }) => ({
      number, page, word, kana, ipa, part_of_speech,
      answers: contextual_meaning ? [...new Set([...answers, contextual_meaning])] : answers, example, target,
      example_translation, example_translation_targets, contextual_meaning, explanation, study_explanation, memory_hint,
    } satisfies StudyWord));
  return { requested, missing, words, sourceLabel, ...(source === "weak" ? { weakStats } : {}) };
}

function makeDistractors(words: StudyWord[], pool: Entry[]) {
  const allMeanings = [...new Set(pool.flatMap((entry) => entry.answers).map((value) => value.trim()).filter(Boolean))];
  return Object.fromEntries(words.map((word) => {
    const excluded = new Set(word.answers.map((answer) => answer.trim()));
    const options = allMeanings.filter((meaning) => !excluded.has(meaning));
    if (options.length < 3) throw new RequestError(`「${word.word}」の4択候補が不足しています。`, 409);
    for (let index = options.length - 1; index > 0; index--) {
      const target = Math.floor(Math.random() * (index + 1));
      [options[index], options[target]] = [options[target], options[index]];
    }
    return [String(word.number), options.slice(0, 12)];
  }));
}

function requireLearner(role: string) {
  if (role !== "learner") throw new RequestError("学習者アカウントでログインしてください。", 403);
}

export async function GET(request: NextRequest) {
  try {
    const viewer = await identity();
    requireLearner(viewer.role);
    const sessionId = request.nextUrl.searchParams.get("id");
    if (sessionId) {
      if (!uuid.safeParse(sessionId).success) throw new RequestError("セッション番号が正しくありません。", 400);
      const { data, error } = await viewer.db.from("learning_sessions").select("*").eq("id", sessionId).eq("learner", viewer.id).maybeSingle();
      if (error) throw new RequestError("学習状態を読み込めませんでした。", 503);
      if (!data) throw new RequestError("学習セッションが見つかりません。", 404);
      return json(data);
    }
    if (request.nextUrl.searchParams.has("sessions")) {
      const { data, error } = await viewer.db.from("learning_sessions").select("id,mode,source,scope_numbers,batch_size,status,revision,started_at,updated_at,state")
        .eq("learner", viewer.id).order("updated_at", { ascending: false }).limit(1000);
      if (error) throw new RequestError("再開可能な学習を読み込めませんでした。", 503);
      const newestByMode = new Map<string, NonNullable<typeof data>[number]>();
      for (const session of data ?? []) {
        const storedMode = (session.state as { mode?: string } | null)?.mode;
        const mode = storedMode === "weak" || storedMode === "quiz-only" ? storedMode : session.mode === "weak" ? "weak" : "memorize";
        if (!newestByMode.has(mode)) newestByMode.set(mode, session);
      }
      const keptIds = new Set([...newestByMode.values()].map((session) => session.id));
      const latest = [...newestByMode.entries()].map(([mode, session]) => ({
        ...session,
        mode,
        batch_size: (session.state as { batchSize?: number } | null)?.batchSize ?? session.batch_size,
      }));
      const olderIds = (data ?? []).filter((session) => !keptIds.has(session.id)).map((session) => session.id);
      if (olderIds.length) {
        const { error: deleteError } = await viewer.db.from("learning_sessions").delete().eq("learner", viewer.id).in("id", olderIds);
        if (deleteError) throw new RequestError("古いトレーニング履歴を整理できませんでした。", 503);
      }
      return json({ sessions: latest });
    }
    const source = sourceSchema.safeParse(request.nextUrl.searchParams.get("source") ?? "today");
    if (!source.success) throw new RequestError("学習範囲を選び直してください。", 400);
    const resolved = await resolveScope(viewer, source.data, request.nextUrl.searchParams.get("range") ?? "");
    return json({ ...resolved, ...({ today: todayJst() }) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    const viewer = await identity();
    requireLearner(viewer.role);
    const raw = await request.text();
    if (raw.length > 5_000_000) throw new RequestError("保存データが大きすぎます。", 413);
    let decoded: unknown;
    try { decoded = JSON.parse(raw); } catch { throw new RequestError("JSON形式を確認してください。", 400); }
    const parsed = postSchema.safeParse(decoded);
    if (!parsed.success) throw new RequestError("入力内容を確認してください。", 400);
    const input = parsed.data;

    if (input.action === "start") {
      if (input.mode === "weak" && input.source !== "weak") throw new RequestError("苦手復習の対象を確認してください。", 400);
      const resolved = await resolveScope(viewer, input.source, input.range);
      if (input.mode !== "quiz-only" && input.batchSize > 20) throw new RequestError("暗記トレーニングのセット数は5〜20語から選んでください。", 400);
      if (!resolved.words.length) throw new RequestError("対象の単語がありません。", 404);
      if (resolved.missing.length) throw new RequestError(`未登録の番号があります: ${resolved.missing.join(", ")}`, 409);
      const pool = await allEntries(viewer);
      const state = createStudyState({
        mode: input.mode, source: input.source, sourceLabel: resolved.sourceLabel,
        batchSize: input.batchSize, words: resolved.words, distractors: makeDistractors(resolved.words, pool),
      });
      const { data, error } = await viewer.db.from("learning_sessions").insert({
        learner: viewer.id, mode: input.mode === "quiz-only" ? "memorize" : input.mode, source: input.source,
        scope_numbers: state.words.map((word) => word.number), batch_size: input.batchSize > 20 ? 5 : input.batchSize,
        status: "active", state, covered_numbers: [], miss_counts: {},
      }).select("id,revision,state").single();
      if (error) throw new RequestError("学習セッションを開始できませんでした。DB移行を確認してください。", 503);
      const { data: sessions, error: sessionsError } = await viewer.db.from("learning_sessions").select("id,mode,state")
        .eq("learner", viewer.id).order("updated_at", { ascending: false }).limit(1000);
      if (sessionsError) throw new RequestError("以前のトレーニング履歴を読み込めませんでした。", 503);
      const newestByMode = new Map<string, string>();
      for (const session of sessions ?? []) {
        const storedMode = (session.state as { mode?: string } | null)?.mode;
        const mode = storedMode === "weak" || storedMode === "quiz-only" ? storedMode : session.mode === "weak" ? "weak" : "memorize";
        if (!newestByMode.has(mode)) newestByMode.set(mode, session.id);
      }
      const olderIds = (sessions ?? []).filter((session) => ![...newestByMode.values()].includes(session.id)).map((session) => session.id);
      const { error: pruneError } = olderIds.length
        ? await viewer.db.from("learning_sessions").delete().eq("learner", viewer.id).in("id", olderIds)
        : { error: null };
      if (pruneError) throw new RequestError("以前のトレーニング履歴を整理できませんでした。", 503);
      return json(data, 201);
    }

    const state = input.state;
    if (JSON.stringify(state).length > 4_900_000) throw new RequestError("学習状態が大きすぎます。", 413);
    const coveredNumbers = z.array(z.number().int().min(1).max(2020)).max(2020).safeParse(state.coveredNumbers);
    const missCounts = z.record(z.string().regex(/^\d{1,4}$/), z.number().int().min(0).max(100_000)).safeParse(state.wrongCounts);
    const complete = state.stage === "complete";
    if (!coveredNumbers.success || !missCounts.success || typeof complete !== "boolean") {
      throw new RequestError("学習状態が正しくありません。", 400);
    }
    const { data, error } = await viewer.db.rpc("save_learning_session", {
      p_id: input.id, p_learner: viewer.id, p_revision: input.revision,
      p_state: state, p_covered: coveredNumbers.data, p_misses: missCounts.data, p_complete: complete,
    }).maybeSingle();
    if (error) throw new RequestError("学習状態を保存できませんでした。", 503);
    if (!data) throw new RequestError("別の画面で学習状態が更新されました。最新状態を読み直してください。", 409);
    return json(data);
  } catch (error) {
    return failure(error);
  }
}
