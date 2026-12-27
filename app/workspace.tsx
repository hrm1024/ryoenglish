"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { EXAM_PASS_PERCENT, LEGACY_PASS_PERCENT, todayJst, type Assignment, type Mark, type Role } from "../lib/quiz";
import type { StudyMode } from "../lib/study";
import { StudyTrainer } from "./study-trainer";
import { VocabDictionary } from "./vocab-dictionary";

type Summary = {
  id: string; assignment: string; practice: boolean; attempt_number: number;
  status: "active" | "review" | "final" | "invalid"; score: number; total: number;
  pending: number; correct: number; partial: number; wrong: number; passed: boolean;
  invalid_reason: string | null; started_at: string; submitted_at?: string | null; examMode?: boolean; phase?: "exam" | "remedial-ready" | "remedial" | "complete"; remedialNumbers?: number[];
  sequentialFeedback?: boolean; passPercent?: number;
  reviewTotal?: number; reviewMastered?: number; reviewCurrentNumber?: number; reviewRound?: number; reviewWaitingForNext?: boolean; reviewCanFinish?: boolean;
  initialReviewNumbers?: number[]; errorCount?: number; concernCount?: number; reviewCount?: number; confidenceThresholdMs?: number;
};
type Item = {
  index: number; word: string; kana: string; page?: number | null; example: string; example_translation?: string; target: string;
  example_translation_targets?: string[]; ipa?: string; part_of_speech?: string;
  options?: string[]; number?: number; expected?: string[]; explanation?: string;
  answer: string; mark?: Mark; remedialAnswer?: string; remedialMark?: Mark;
  answerTimeMs?: number | null; classification?: "wrong" | "concern" | "normal" | "unknown";
  history?: { appearances: number; correct: number; wrong: number; last_appearance: string | null; last_wrong: string | null; concern_count: number; latest_answer_time_ms: number | null; latest_mark: "correct" | "wrong" | null } | null;
};
type Detail = Summary & {
  revision: number; now: number; deadline: number | null; paused: boolean; cameraPaused: boolean;
  sample: boolean;
  pauseRemaining: number; pausedUntil: number; position: number; questions: Item[];
  events: { kind: string; at: string }[]; answeredCount: number;
  confidenceThresholdMs?: number; errorCount?: number; concernCount?: number; reviewCount?: number;
};
type Overview = { assignments: Assignment[]; attempts: Summary[]; count?: number };
type ApiPayload = Record<string, unknown>;
type EventKind = "tab-hidden" | "fullscreen-exit" | "camera-stop" | "camera-resume" | "offline" | "online";

const eventLabels: Record<string, string> = {
  "camera-ready": "カメラ確認", "camera-stop": "カメラ停止", "camera-resume": "カメラ復旧",
  "tab-hidden": "テスト画面から離脱", "fullscreen-exit": "全画面解除",
  "offline": "通信切断", "online": "通信復旧", "admin-pause": "管理者が一時停止",
  "admin-resume": "管理者が再開", graded: "手動採点",
};
const markLabels: Record<Mark, string> = { correct: "○ 正解", partial: "△ 要復習", wrong: "× 不正解" };
const sessionKey = "ryo-session-changed";

class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

function notifySessionChange() {
  try { localStorage.setItem(sessionKey, crypto.randomUUID()); }
  catch { /* The tab still checks its session when focused. */ }
}

async function request<T>(url: string, data?: ApiPayload): Promise<T> {
  const response = await fetch(url, data ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  } : { cache: "no-store" });
  const body = await response.json();
  if (!response.ok) throw new ApiError(body.error ?? "通信に失敗しました。", response.status);
  return body;
}

function readDrafts(id: string) {
  try { return JSON.parse(localStorage.getItem(`ryo-draft-${id}`) ?? "{}") as Record<number, string>; }
  catch { return {}; }
}

function saveDrafts(id: string, drafts: Record<number, string>) {
  try {
    if (Object.keys(drafts).length) localStorage.setItem(`ryo-draft-${id}`, JSON.stringify(drafts));
    else localStorage.removeItem(`ryo-draft-${id}`);
  } catch { /* Keep the draft in memory if the device blocks browser storage. */ }
}

type PendingTimeSegment = { id: string; position: number; elapsed_ms: number; captured_at: string };
function pendingTimeKey(id: string) { return `ryo-time-${id}`; }
type TimingData = { segments: PendingTimeSegment[]; position: number | null; elapsed_ms: number; captured_at: string | null };
function readTimingData(id: string): TimingData {
  try {
    const value = JSON.parse(localStorage.getItem(pendingTimeKey(id)) ?? "null") as TimingData | PendingTimeSegment[] | null;
    if (Array.isArray(value)) return { segments: value, position: null, elapsed_ms: 0, captured_at: null };
    return value && Array.isArray(value.segments) ? value : { segments: [], position: null, elapsed_ms: 0, captured_at: null };
  } catch { return { segments: [], position: null, elapsed_ms: 0, captured_at: null }; }
}
function readTimingBuffer(id: string, position: number) {
  const saved = readTimingData(id);
  return saved.position === position && Number.isFinite(saved.elapsed_ms) ? Math.max(0, saved.elapsed_ms) : 0;
}
function writeTimingBuffer(id: string, position: number, elapsed_ms: number, captured_at: string) {
  try { localStorage.setItem(pendingTimeKey(id), JSON.stringify({ ...readTimingData(id), position, elapsed_ms, captured_at })); }
  catch { /* Uploaded segments remain durable on the server. */ }
}
function commitTimeChunk(id: string, segment: PendingTimeSegment, remaining_ms: number) {
  try { localStorage.setItem(pendingTimeKey(id), JSON.stringify({
    segments: [...readTimingData(id).segments, segment], position: segment.position, elapsed_ms: remaining_ms,
    captured_at: segment.captured_at,
  })); } catch { /* The in-memory timer retries while the page remains open. */ }
}
function readPendingTime(id: string): PendingTimeSegment[] {
  return readTimingData(id).segments;
}
function removePendingTime(id: string, segmentId: string) {
  const data = readTimingData(id);
  const next = data.segments.filter((segment) => segment.id !== segmentId);
  try {
    if (next.length || data.elapsed_ms > 0) localStorage.setItem(pendingTimeKey(id), JSON.stringify({ ...data, segments: next }));
    else localStorage.removeItem(pendingTimeKey(id));
  } catch { /* A duplicate segment is idempotent on the server. */ }
}

function deviceId() {
  const current = sessionStorage.getItem("ryo-device");
  if (current) return current;
  const id = crypto.randomUUID();
  sessionStorage.setItem("ryo-device", id);
  return id;
}

function describe(numbers: number[]) {
  const ranges: string[] = [];
  for (let index = 0; index < numbers.length; index++) {
    const first = numbers[index];
    while (numbers[index + 1] === numbers[index] + 1) index++;
    ranges.push(first === numbers[index] ? String(first) : `${first}〜${numbers[index]}`);
  }
  return ranges.join(" ＋ ");
}

function formatJstDateTime(value: string) {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(value));
}

function emphasizeTargets(text: string, targets: string[] = []) {
  if (!text || !targets.length) return text;
  const lower = text.toLocaleLowerCase();
  const ranges: Array<{ start: number; end: number }> = [];
  for (const target of [...new Set(targets.map((value) => value.trim()).filter(Boolean))]) {
    const needle = target.toLocaleLowerCase();
    for (let from = 0; needle && from < text.length;) {
      const start = lower.indexOf(needle, from);
      if (start < 0) break;
      ranges.push({ start, end: start + target.length });
      from = start + target.length;
    }
  }
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const [index, range] of ranges.entries()) {
    if (range.start < cursor) continue;
    parts.push(text.slice(cursor, range.start), <mark key={`${range.start}-${index}`}>{text.slice(range.start, range.end)}</mark>);
    cursor = range.end;
  }
  parts.push(text.slice(cursor));
  return parts;
}

function Countdown() {
  const [days, setDays] = useState<number | null>(null);
  useEffect(() => {
    const refresh = () => setDays((Date.parse("2027-01-15") - Date.parse(todayJst())) / 86_400_000);
    refresh();
    const interval = setInterval(refresh, 60_000);
    return () => clearInterval(interval);
  }, []);
  return <section className="hero">
    <p>英検2級 本番まで</p>
    <h1>{days === null ? "…" : days > 0 ? <>あと <strong>{days}</strong> 日</> : days === 0 ? "英検本番 当日！" : "英検本番 終了"}</h1>
    <p>2027年1月15日（金）</p>
  </section>;
}

export function Workspace() {
  const [role, setRole] = useState<Role | null | undefined>(undefined);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [attempt, setAttempt] = useState<Detail | null>(null);
  const [index, setIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [editingAnswer, setEditingAnswer] = useState<number | null>(null);
  const [pageVisible, setPageVisible] = useState(false);
  const [networkOnline, setNetworkOnline] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [clock, setClock] = useState(0);
  const [received, setReceived] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<Assignment | null>(null);
  const [studyMode, setStudyMode] = useState<StudyMode | null>(null);
  const [dictionaryOpen, setDictionaryOpen] = useState(false);
  const [completeSet, setCompleteSet] = useState(false);
  const [today, setToday] = useState("2026-12-12");
  const attemptRef = useRef<Detail | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const draftRef = useRef<Record<number, string>>({});
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const activeTimingFlush = useRef<(freeze?: boolean) => Promise<void>>(async () => {});
  const answerTimingFlush = useRef<Promise<void> | null>(null);
  const sessionRole = useRef<Role | null | undefined>(undefined);
  const sessionVersion = useRef(0);
  const sessionCheck = useRef(0);
  const active = attempt?.status === "active";
  const running = !!active && !attempt?.practice && attempt?.phase !== "remedial" && attempt?.phase !== "remedial-ready" && role === "learner";
  const activeId = attempt?.id;

  const load = useCallback(async () => {
    const version = sessionVersion.current;
    const activeAttemptId = sessionStorage.getItem("ryo-active");
    if (activeAttemptId && navigator.onLine) {
      const stored = readTimingData(activeAttemptId);
      if (stored.position !== null && stored.elapsed_ms > 0) {
        commitTimeChunk(activeAttemptId, {
          id: crypto.randomUUID(), position: stored.position, elapsed_ms: Math.floor(stored.elapsed_ms),
          captured_at: stored.captured_at ?? new Date().toISOString(),
        }, stored.elapsed_ms % 1);
      }
      for (const segment of readPendingTime(activeAttemptId)) {
        try {
          await request("/api/quiz", { action: "time", id: activeAttemptId, device: deviceId(),
            position: segment.position, elapsed_ms: segment.elapsed_ms, segment_id: segment.id, captured_at: segment.captured_at });
          removePendingTime(activeAttemptId, segment.id);
        } catch { break; }
      }
    }
    const data = await request<Overview>("/api/quiz");
    if (version === sessionVersion.current) setOverview(data);
  }, []);

  const show = useCallback((data: Detail) => {
    const current = attemptRef.current;
    if (current?.id === data.id && data.revision < current.revision) return;
    attemptRef.current = data;
    setAttempt(data);
    if (data.sequentialFeedback && data.phase === "exam") setIndex(data.position);
    setReceived(performance.now());
    setClock(performance.now());
  }, []);

  const stopCamera = useCallback(() => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    setCameraOn(false);
  }, []);

  const applyRole = useCallback((next: Role | null) => {
    if (sessionRole.current === next) return false;
    sessionRole.current = next;
    sessionVersion.current++;
    stopCamera();
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    draftRef.current = {};
    setDrafts({});
    setConfirm(null);
    setStudyMode(null);
    setCompleteSet(false);
    attemptRef.current = null;
    setAttempt(null);
    setOverview(null);
    setRole(next);
    return true;
  }, [stopCamera]);

  const synchronizeSession = useCallback(async () => {
    const check = ++sessionCheck.current;
    const previous = sessionRole.current;
    let next: Role | null;
    try {
      next = (await request<{ role: Role }>("/api/auth")).role;
    } catch (issue) {
      if (!(issue instanceof ApiError) || (issue.status !== 401 && issue.status !== 403)) throw issue;
      next = null;
    }
    if (check !== sessionCheck.current) return false;
    const changed = applyRole(next);
    if (changed) {
      setError("");
      if (previous !== undefined && previous !== null) {
        setNotice("ログイン状態が変わったため、表示を更新しました。受験する場合は受験者用パスワードでログインしてください。");
      }
      if (next) await load();
    }
    return changed;
  }, [applyRole, load]);

  const mutate = useCallback((data: ApiPayload) => {
    const version = sessionVersion.current;
    const verifyVersion = () => {
      if (version !== sessionVersion.current) throw new ApiError("ログイン状態が変わりました。", 409);
    };
    const run = async () => {
      verifyVersion();
      const result = await request<Detail>("/api/quiz", { ...data, device: deviceId() });
      verifyVersion();
      return result;
    };
    const next = queue.current.then(run, run);
    queue.current = next;
    return next;
  }, []);

  const flushPendingTime = useCallback(async (id: string) => {
    for (const segment of readPendingTime(id)) {
      const saved = await mutate({ action: "time", id, position: segment.position,
        elapsed_ms: segment.elapsed_ms, segment_id: segment.id, captured_at: segment.captured_at });
      show(saved);
      removePendingTime(id, segment.id);
    }
  }, [mutate, show]);

  useEffect(() => {
    let live = true;
    const sync = () => {
      void synchronizeSession().catch((issue: Error) => {
        if (!live) return;
        if (sessionRole.current === undefined) applyRole(null);
        setError(issue.message);
      });
    };
    const storage = (event: StorageEvent) => { if (event.key === sessionKey) sync(); };
    const visible = () => { if (!document.hidden) sync(); };
    Promise.resolve().then(() => { if (live) { setToday(todayJst()); sync(); } });
    window.addEventListener("storage", storage);
    document.addEventListener("visibilitychange", visible);
    return () => {
      live = false;
      window.removeEventListener("storage", storage);
      document.removeEventListener("visibilitychange", visible);
      stopCamera();
    };
  }, [applyRole, stopCamera, synchronizeSession]);

  useEffect(() => {
    const visibility = () => setPageVisible(!document.hidden);
    const online = () => setNetworkOnline(navigator.onLine);
    visibility(); online();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", online);
    window.addEventListener("offline", online);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", online);
    };
  }, []);

  useEffect(() => {
    if (cameraOn && video.current) video.current.srcObject = stream.current;
  }, [cameraOn, active]);

  const refresh = useCallback(async (id: string) => {
    const version = sessionVersion.current;
    const fresh = await request<Detail>(`/api/quiz?id=${id}&device=${deviceId()}`);
    if (version !== sessionVersion.current) throw new ApiError("ログイン状態が変わりました。", 409);
    const previous = attemptRef.current;
    show(fresh);
    if (fresh.status !== "active" || (fresh.sequentialFeedback && fresh.submitted_at && previous?.phase === "exam")) {
      stopCamera();
      if (fresh.sequentialFeedback) sessionStorage.removeItem("ryo-active");
      saveDrafts(id, {});
      draftRef.current = {};
      setDrafts({});
      await load();
    }
    return fresh;
  }, [load, show, stopCamera]);

  const save = useCallback(async (id: string, position: number) => {
    const value = draftRef.current[position];
    if (value === undefined) return;
    const current = attemptRef.current;
    if (current?.id === id && current.sequentialFeedback) {
      await answerTimingFlush.current;
      await flushPendingTime(id);
    }
    const stored = await mutate({ action: "answer", id, position, value });
    if (draftRef.current[position] === value) {
      const next = { ...draftRef.current };
      delete next[position];
      draftRef.current = next;
      setDrafts(next);
      saveDrafts(id, next);
    }
    show(stored);
    if (stored.sequentialFeedback && stored.submitted_at) {
      stopCamera();
      sessionStorage.removeItem("ryo-active");
      await load();
    }
  }, [flushPendingTime, load, mutate, show, stopCamera]);

  useEffect(() => {
    if (!running || !activeId || !cameraOn || attempt?.paused || drafts[index] === undefined) return;
    const timer = setTimeout(() => {
      if (navigator.onLine) void save(activeId, index).catch((issue: Error) => setError(issue.message));
    }, 700);
    return () => clearTimeout(timer);
  }, [activeId, attempt?.paused, cameraOn, drafts, index, running, save]);

  useEffect(() => {
    if (!active || !activeId || attempt?.practice) return;
    const timer = setInterval(() => setClock(performance.now()), 250);
    const sync = setInterval(() => {
      if (navigator.onLine) void refresh(activeId).catch(() => {});
    }, 4_000);
    return () => { clearInterval(timer); clearInterval(sync); };
  }, [active, activeId, attempt?.practice, refresh]);

  const sendEvent = useCallback((id: string, kind: EventKind) => {
    return mutate({ action: "event", id, kind }).then(show).catch((issue: Error) => setError(issue.message));
  }, [mutate, show]);

  useEffect(() => {
    if (!running || !activeId) return;
    const visibility = () => {
      if (document.hidden) {
        setNotice("テスト画面からの離脱を検知しました。");
        void sendEvent(activeId, "tab-hidden");
      }
    };
    const fullscreen = () => {
      if (!document.fullscreenElement) void sendEvent(activeId, "fullscreen-exit");
    };
    const offline = () => { setNotice("通信が切断されました。未送信の回答はこのPCに一時保存します。"); };
    const online = () => {
      setNotice("通信が復旧しました。未送信の回答を送ります。");
      void sendEvent(activeId, "offline").then(() => sendEvent(activeId, "online"));
      if (cameraOn) for (const position of Object.keys(draftRef.current)) {
        void save(activeId, Number(position)).catch((issue: Error) => setError(issue.message));
      }
    };
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("fullscreenchange", fullscreen);
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("fullscreenchange", fullscreen);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
    };
  }, [activeId, cameraOn, running, save, sendEvent]);

  async function perform(operation: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await operation(); }
    catch (issue) {
      const recovered = issue instanceof ApiError && (issue.status === 401 || issue.status === 403)
        && await synchronizeSession().catch(() => false);
      if (!recovered) setError(issue instanceof Error ? issue.message : "通信に失敗しました。");
    }
    finally { setBusy(false); }
  }

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await perform(async () => {
      await request("/api/auth", { password: form.get("password") });
      await synchronizeSession();
      notifySessionChange();
    });
  }

  async function openCamera(id?: string) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("カメラを利用できるPCのブラウザで開いてください。");
    const media = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    const track = media.getVideoTracks()[0];
    if (!track || track.readyState !== "live") {
      media.getTracks().forEach((item) => item.stop());
      throw new Error("カメラの映像を確認できませんでした。");
    }
    stopCamera();
    stream.current = media;
    setCameraOn(true);
    track.addEventListener("ended", () => {
      setCameraOn(false);
      const current = sessionStorage.getItem("ryo-active");
      if (current) void sendEvent(current, "camera-stop");
    }, { once: true });
    if (id) await sendEvent(id, "camera-resume");
  }

  async function open(id: string) {
    await perform(async () => {
      const data = await refresh(id);
      const unsent = data.submitted_at && data.sequentialFeedback ? {} : readDrafts(id);
      setEditingAnswer(null);
      draftRef.current = unsent;
      setDrafts(unsent);
      if (data.phase === "remedial" || data.phase === "remedial-ready") setIndex(0);
      else if (data.status === "active" && data.practice) {
        const first = data.questions.findIndex((item) => !item.mark);
        setIndex(Math.max(0, first));
      } else setIndex(data.position);
      if (role === "learner" && data.status === "active" && !data.practice && data.phase !== "remedial" && data.phase !== "remedial-ready") {
        sessionStorage.setItem("ryo-active", data.id);
        if (!cameraOn) await sendEvent(data.id, "camera-stop");
      }
    });
  }

  async function begin(assignment: Assignment, practice: boolean) {
    await perform(async () => {
      const existing = overview?.attempts.find((item) => item.status === "active" && !item.practice);
      if (!practice && existing) throw new Error("進行中の本番テストがあります。受験履歴から「中止して無効にする」を選んでください。");
      if (!practice) {
        if (/Android|iPhone|iPad|iPod|Mobile/u.test(navigator.userAgent)) throw new Error("本番テストはPCから受けてください。");
        void document.documentElement.requestFullscreen?.().catch(() => {});
        await openCamera();
      }
      let data: Detail;
      try { data = await mutate({ action: "start", assignment: assignment.id, practice, camera: !practice }); }
      catch (issue) { if (!practice) stopCamera(); throw issue; }
      setConfirm(null);
      setCompleteSet(false);
      setEditingAnswer(null);
      if (!practice) sessionStorage.setItem("ryo-active", data.id);
      setIndex(practice ? Math.max(data.questions.findIndex((item) => !item.mark), 0) : data.phase === "remedial" ? 0 : data.position);
      show(data);
      await load();
    });
  }

  function changeAnswer(id: string, position: number, value: string) {
    const next = { ...draftRef.current, [position]: value };
    draftRef.current = next;
    setDrafts(next);
    saveDrafts(id, next);
  }

  async function chooseExamAnswer(value: string) {
    if (!attempt) return;
    if (attempt.sequentialFeedback) {
      const current = attemptRef.current;
      if (!current || current.id !== attempt.id || current.position !== index || current.phase !== "exam"
        || current.questions[index]?.answer || draftRef.current[index] !== undefined) return;
      // Freeze the question clock at selection, before awaiting network I/O.
      const timing = activeTimingFlush.current(true);
      answerTimingFlush.current = timing;
      changeAnswer(attempt.id, index, value);
      try {
        await timing;
        if (navigator.onLine) await save(attempt.id, index);
      } finally {
        if (answerTimingFlush.current === timing) answerTimingFlush.current = null;
      }
      return;
    }
    await activeTimingFlush.current();
    changeAnswer(attempt.id, index, value);
    setEditingAnswer(null);
  }

  async function navigate(next: number) {
    if (!attempt || !attempt.questions[next]) return;
    if (attempt.sequentialFeedback && attempt.phase === "exam") {
      if (next !== attempt.position + 1 || !attempt.questions[attempt.position]?.mark) return;
      await perform(async () => {
        if (!navigator.onLine) throw new Error("通信が復旧してから次へ進んでください。");
        const data = await mutate({ action: "position", id: attempt.id, position: next });
        show(data);
        if (data.submitted_at) {
          stopCamera();
          sessionStorage.removeItem("ryo-active");
          await load();
        }
      });
      return;
    }
    await activeTimingFlush.current();
    setEditingAnswer(null);
    if (!navigator.onLine) { setIndex(next); return; }
    await perform(async () => {
      await flushPendingTime(attempt.id);
      await save(attempt.id, index);
      show(await mutate({ action: "position", id: attempt.id, position: next }));
      setIndex(next);
    });
  }

  async function submit() {
    if (!attempt) return;
    await perform(async () => {
      await activeTimingFlush.current();
      await flushPendingTime(attempt.id);
      for (const position of Object.keys(draftRef.current)) await save(attempt.id, Number(position));
      const result = await mutate({ action: "submit", id: attempt.id });
      show(result);
      stopCamera();
      sessionStorage.removeItem("ryo-active");
      saveDrafts(attempt.id, {});
      if (document.fullscreenElement) await document.exitFullscreen();
      await load();
    });
  }

  function closeDetail() {
    if (running) return;
    attemptRef.current = null;
    setAttempt(null); setCompleteSet(false); setError(""); setNotice("");
    void load().catch((issue: Error) => setError(issue.message));
  }

  async function abandonExam(id = attempt?.id) {
    const target = id === attempt?.id ? attempt : overview?.attempts.find((item) => item.id === id);
    if (!id || !target || target.practice || !window.confirm("この本番テストを中止しますか？保存済みの回答は無効となり、この受験は再開できません。受験履歴には中止記録が残ります。")) return;
    await perform(async () => {
      const result = await mutate({ action: "abandon", id });
      if (result.status !== "invalid") {
        if (attempt?.id === id) show(result);
        await load();
        return;
      }
      if (sessionStorage.getItem("ryo-active") === id) sessionStorage.removeItem("ryo-active");
      if (attempt?.id === id) {
        stopCamera();
        draftRef.current = {};
        setDrafts({});
        if (document.fullscreenElement) await document.exitFullscreen();
        attemptRef.current = null;
        setAttempt(null);
        setCompleteSet(false);
      }
      saveDrafts(id, {});
      setNotice("本番テストを中止しました。受験履歴に無効記録を保存しました。");
      await load();
    });
  }

  function practiceNext() {
    if ((index + 1) % 30 === 0) setCompleteSet(true);
    else setIndex(index + 1);
  }

  const item = attempt?.phase === "remedial" || attempt?.phase === "remedial-ready"
    ? attempt.questions.find((question) => question.number === (attempt.reviewCurrentNumber ?? attempt.remedialNumbers?.[0]))
    : attempt?.questions[index];
  const attemptRange = attempt ? overview?.assignments.find((assignment) => assignment.id === attempt.assignment)?.numbers : undefined;
  const currentPosition = item?.index ?? index;
  const feedback = attempt?.practice ? item?.mark : undefined;
  useEffect(() => {
    if (!active || feedback !== "correct") return;
    const timer = setTimeout(() => {
      if ((index + 1) % 30 === 0) setCompleteSet(true);
      else setIndex(index + 1);
    }, 1000);
    return () => clearTimeout(timer);
  }, [active, feedback, index]);

  async function importEntries(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await perform(async () => {
      const file = form.get("file") as File;
      if (!file.size || file.size > 2_900_000) throw new Error("3MB未満のJSONファイルを指定してください。");
      let entries: unknown;
      try { entries = JSON.parse((await file.text()).replace(/^\uFEFF/u, "")); }
      catch { throw new Error("JSONファイルを読み取れません。"); }
      const result = await request<{ imported: number }>("/api/quiz", { action: "import", entries, source: form.get("source") });
      setNotice(`${result.imported}語を登録しました。`);
      await load();
    });
  }

  async function assign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await perform(async () => {
      const result = await request<{ missing: number[] }>("/api/quiz", {
        action: "assignment", date: form.get("date"), range: form.get("range"), withdrawn: form.has("withdrawn"),
      });
      setNotice(result.missing.length ? `予定を保存しました。未登録の番号が${result.missing.length}件あります。` : "予定を保存しました。");
      await load();
    });
  }

  async function grade(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!attempt) return;
    const form = new FormData(event.currentTarget);
    const marks = Object.fromEntries([...form].filter(([, value]) => value !== ""));
    await perform(async () => {
      show(await mutate({ action: "grade", id: attempt.id, marks }));
      setNotice("採点を保存し、得点と合否を再計算しました。");
      await load();
    });
  }

  const elapsed = Math.max(0, clock - received);
  const seconds = attempt?.deadline
    ? Math.max(0, Math.ceil((attempt.deadline - attempt.now - Math.max(0, elapsed - attempt.pauseRemaining * Number(attempt.paused))) / 1000))
    : 0;
  const timeText = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  const activeQuestion = attempt?.questions[index];
  const activeAnswer = (drafts[index] ?? activeQuestion?.answer ?? "").trim();
  const timingEnabled = !!activeQuestion && running && attempt?.phase === "exam" && cameraOn && !attempt.paused
    && seconds > 0 && pageVisible && (!activeAnswer || (!attempt.sequentialFeedback && editingAnswer === index));

  useEffect(() => {
    if (!activeId || !timingEnabled) {
      activeTimingFlush.current = async () => {};
      return;
    }
    const id = activeId;
    const position = index;
    let lastTick = 0;
    let accumulated = readTimingBuffer(id, position);
    let capturedAt = readTimingData(id).captured_at ?? new Date().toISOString();
    let flushing: Promise<void> | null = null;
    let frozen = false;
    let frozenFlush: Promise<void> | null = null;
    const startClock = () => { lastTick = performance.now(); };
    const saveAccumulated = async (flushAll: boolean) => {
      if (flushing || accumulated < (flushAll ? 1 : 1000)) return;
      const duration = Math.min(12000, Math.floor(accumulated));
      accumulated -= duration;
      commitTimeChunk(id, { id: crypto.randomUUID(), position, elapsed_ms: duration, captured_at: capturedAt }, accumulated);
      if (!navigator.onLine) return;
      const request = flushPendingTime(id).catch(() => { /* Keep the idempotent segment until reconnection. */ });
      flushing = request;
      try { await request; }
      finally { if (flushing === request) flushing = null; }
    };
    const flushNow = (freeze = false) => {
      if (frozenFlush) return frozenFlush;
      const now = performance.now();
      if (lastTick && !document.hidden) accumulated += Math.min(1000, Math.max(0, now - lastTick));
      lastTick = now;
      capturedAt = new Date().toISOString();
      if (freeze) {
        frozen = true;
        clearInterval(timer);
        clearTimeout(startTimer);
      }
      const flush = async () => {
        if (flushing) await flushing;
        await saveAccumulated(true);
        writeTimingBuffer(id, position, accumulated, capturedAt);
        if (navigator.onLine) await flushPendingTime(id).catch(() => {});
      };
      const promise = flush();
      if (freeze) frozenFlush = promise;
      return promise;
    };
    activeTimingFlush.current = flushNow;
    const timer = setInterval(() => {
      if (frozen) return;
      const now = performance.now();
      if (lastTick === 0) { lastTick = now; return; }
      if (!document.hidden) accumulated += Math.min(1000, Math.max(0, now - lastTick));
      lastTick = now;
      capturedAt = new Date().toISOString();
      writeTimingBuffer(id, position, accumulated, capturedAt);
      void saveAccumulated(false);
    }, 200);
    const startTimer = window.setTimeout(startClock, 0);
    return () => {
      clearInterval(timer);
      clearTimeout(startTimer);
      void flushNow(true);
      activeTimingFlush.current = async () => {};
    };
  }, [activeId, flushPendingTime, index, timingEnabled]);

  useEffect(() => {
    if (!activeId || !networkOnline || !readPendingTime(activeId).length) return;
    const timer = window.setTimeout(() => { void flushPendingTime(activeId).catch(() => {}); }, 0);
    return () => clearTimeout(timer);
  }, [activeId, flushPendingTime, networkOnline]);
  const attemptLabels = (test: Summary) => {
    if (test.practice) return "単語トレーニング（４択問題のみ）";
    if (!test.examMode) return `本番記述式テスト 第${test.attempt_number}回`;
    const date = overview?.assignments.find((assignment) => assignment.id === test.assignment)?.date ?? test.started_at.slice(0, 10);
    const [, month, day] = date.split("-").map(Number);
    return `${month}月${day}日英単語テスト(${test.attempt_number})`;
  };
  const available = overview?.assignments.filter((assignment) => !assignment.withdrawn) ?? [];

  return <main>
    <header className="site-header"><div className="brand">Ryo <span>English</span></div>
      {role && <div className="row"><span className="muted">{role === "admin" ? "管理者" : "学習者"}</span>
        {!running && <button className="quiet" onClick={() => void perform(async () => {
          await request("/api/auth", { action: "logout" });
          Object.keys(localStorage).filter((key) => key.startsWith("ryo-draft-")).forEach((key) => localStorage.removeItem(key));
          sessionStorage.removeItem("ryo-active");
          sessionCheck.current++;
          applyRole(null);
          notifySessionChange();
        })}>ログアウト</button>}</div>}
    </header>
    {error && <p className="alert" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}

    {role === undefined && <p>読み込み中…</p>}
    {role === null && <><Countdown /><section className="card login">
      <h2>ログイン</h2>
      <form onSubmit={login}>
        <label>パスワード<input name="password" type="password" autoComplete="current-password" required /></label>
        <button disabled={busy}>ログイン</button>
      </form>
    </section></>}

    {role === "learner" && !attempt && studyMode
      ? <StudyTrainer key={studyMode} mode={studyMode} onClose={() => setStudyMode(null)} />
      : role === "learner" && !attempt && dictionaryOpen
        ? <VocabDictionary onClose={() => setDictionaryOpen(false)} />
      : role && !attempt && <>
      <Countdown />
      {role === "admin" && <div className="grid">
        <section className="card"><h2>単語データの一括登録</h2><p className="muted">登録済み {overview?.count ?? "…"}語</p>
          <form onSubmit={importEntries}>
            <label>データの出典<select name="source"><option value="permitted">単語帳データ</option></select></label>
            <label>単語データ（JSON）<input name="file" type="file" accept=".json,application/json" required /></label>
            <button disabled={busy}>一括登録</button>
          </form></section>
        <section className="card"><h2>テスト範囲を設定</h2><form onSubmit={assign}>
          <label>予定日<input name="date" type="date" defaultValue={today} required /></label>
          <label>単語帳番号<input name="range" defaultValue="101-200, 451-500" required /></label>
          <label className="inline"><input name="withdrawn" type="checkbox" />予定を取り下げる</label>
          <button disabled={busy}>予定を保存</button>
        </form></section>
      </div>}
      {role === "learner" && <section className="card"><h2>学習モード</h2><p>目的に合わせてトレーニングを選べます。暗記トレーニングは受験履歴と分けて保存します。</p><div className="row">
        <button className="secondary" disabled={busy} onClick={() => setStudyMode("memorize")}>単語トレーニング</button>
        <button className="secondary" disabled={busy} onClick={() => setStudyMode("quiz-only")}>単語トレーニング(4択問題のみ)</button>
        <button className="secondary" disabled={busy} onClick={() => setStudyMode("weak")}>苦手を克服する</button>
        <button className="secondary" disabled={busy} onClick={() => setDictionaryOpen(true)}>単語一覧</button>
      </div></section>}
      <section className="card"><h2>{role === "learner" ? "テスト予定・学習範囲" : "テスト予定"}</h2>
        {(role === "admin" ? overview?.assignments ?? [] : available).map((assignment) =>
          <div className="schedule" key={assignment.id}>
            <div><span className="muted">{assignment.date}{assignment.withdrawn ? " · 取り下げ済み" : ""}</span>
              <h3>{describe(assignment.numbers)}</h3>
              <p>{assignment.numbers.length}語の範囲からランダム100問 · 6択 · 制限時間20分</p></div>
            {assignment.date > today && role === "learner" && <p className="muted">本番テストは{assignment.date}から受験できます。暗記トレーニングは今日から使えます。</p>}
            {role === "learner" && <div className="row">
              <button className="secondary" disabled={busy || assignment.date > today || assignment.numbers.length < 100} onClick={() => setConfirm(assignment)}>テストを受ける</button>
            </div>}
          </div>)}
        {(role === "learner" ? !available.length : !overview?.assignments.length) && <p className="muted">受験できる予定はまだありません。</p>}
      </section>
      {confirm && <section className="card consent">
        <h2>テストの開始確認</h2>
        {confirm.numbers.length < 100 && <p className="alert">この試験範囲は100語未満のため、テストを開始できません。管理者に範囲の確認を依頼してください。</p>}
        <p>{describe(confirm.numbers)}の範囲から100問をランダムに出題します。各問題には見出し単語・発音ボタン・英語の例文が表示され、日本語の意味を6つの選択肢から選ぶ形式です。回答を選ぶと正誤と正しい意味・例文の和訳が表示されます。「次へ」で1問ずつ進みます。回答の変更・スキップ・前の問題への移動はできません（制限時間20分）。</p>
        <p>{EXAM_PASS_PERCENT}点以上で合格です。合格後は誤答単語と不安単語を正解するまで復習します。{EXAM_PASS_PERCENT}点未満の場合は不合格となり、再受験となります。</p>
        <p>受検中の状況を確認するため、テスト中はカメラを起動します。テスト画面から離れた場合や全画面表示を解除した場合も、受検状況の記録として履歴に残ります。カメラはテスト終了後に停止します。</p>
        <p>テストは時間内に全問回答して提出してください。時間切れの場合は未回答を不正解として採点します。</p>
        <div className="row"><button disabled={busy || confirm.numbers.length < 100} onClick={() => void begin(confirm, false)}>同意してカメラを起動</button>
          <button className="secondary" onClick={() => setConfirm(null)}>キャンセル</button></div>
      </section>}
      <section className="card"><h2>受験履歴</h2>
        {overview?.attempts.map((test) => <div className="history" key={test.id}>
          <div><strong>{attemptLabels(test)}</strong> <span className="muted">{formatJstDateTime(test.started_at)}</span>
            <p>{test.status === "active" ? test.phase === "remedial" ? "合格 · 誤答復習中" : test.phase === "remedial-ready" ? "合格 · 誤答確認待ち" : "受験中" : test.status === "invalid" ? "無効" :
              `${test.score} / ${test.total}点 · ${test.status === "review" ? `保留 ${test.pending}件` : test.practice ? "完了" : test.passed ? "合格" : "不合格"}`}</p></div>
          {test.status === "active" && role === "learner" && !test.practice && test.phase !== "remedial" && test.phase !== "remedial-ready"
            ? <button className="secondary" disabled={busy} onClick={() => void abandonExam(test.id)}>中止して無効にする</button>
            : <button className="secondary" disabled={busy} onClick={() => void open(test.id)}>{test.status === "active" && role === "learner" ? test.phase === "remedial" ? "誤答復習を再開" : test.phase === "remedial-ready" ? "間違えた問題を確認" : "途中から再開" : "詳細"}</button>}
        </div>)}
        {!overview?.attempts.length && <p className="muted">受験履歴はまだありません。</p>}
      </section>
    </>}

    {attempt && <section className="card test">
      <div className="test-head"><div><h2>{attemptLabels(attempt)}</h2>
        {attempt.sample && <p className="muted">自作サンプル · 市販の単語帳とは内容が異なります</p>}
        {active && <p>{role === "learner" && `第${index + 1}問 · `}{attempt.submitted_at && attempt.examMode
          ? `${attempt.total} / ${attempt.total}問 採点済み` : `${attempt.answeredCount} / ${attempt.total}問 回答済み`}
          {attempt.practice && ` · ${attempt.score}点 · セット ${Math.floor(index / 30) + 1} / ${Math.ceil(attempt.total / 30)}`}</p>}</div>
        {active && !attempt.practice && attempt.phase !== "remedial" && attempt.phase !== "remedial-ready" && <strong className="timer" aria-label="残り時間">{timeText}</strong>}
        {!running && <button className="quiet" onClick={closeDetail}>ホームへ</button>}
        {active && !attempt.practice && !attempt.submitted_at && role === "learner" && <button className="quiet" disabled={busy} onClick={() => void abandonExam()}>中止してホーム画面に戻る（解いたデータは破棄されます）</button>}
      </div>
      {active && !attempt.practice && attempt.phase !== "remedial" && attempt.phase !== "remedial-ready" && <p className="muted">タイマー停止枠 残り {Math.max(0, Math.ceil((attempt.pauseRemaining - (attempt.paused ? elapsed : 0)) / 1000))}秒</p>}
      {active && role === "admin" && <><p>{attempt.paused ? "一時停止中" : "受験中"}</p>
        {!attempt.practice && <div className="row">
          <button onClick={() => void perform(async () => show(await mutate({ action: "pause", id: attempt.id, paused: true })))}>一時停止</button>
          <button className="secondary" onClick={() => void perform(async () => show(await mutate({ action: "pause", id: attempt.id, paused: false })))}>手動停止を解除</button>
        </div>}
      </>}
      {active && role === "learner" && <progress max={attempt.phase === "remedial" ? attempt.reviewTotal || 1 : attempt.total}
        value={attempt.phase === "remedial" ? attempt.reviewMastered ?? 0 : attempt.answeredCount} />}
      {running && <div className="monitor"><video ref={video} autoPlay playsInline muted hidden={!cameraOn} />
        <span>{cameraOn ? "カメラ動作中" : "カメラを再開してください"}{Object.keys(drafts).length > 0 && ` · 未送信 ${Object.keys(drafts).length}件`}</span>
        {!cameraOn && <button disabled={busy} onClick={() => void perform(() => openCamera(attempt.id))}>カメラを再開</button>}
      </div>}
      {running && (!cameraOn || attempt.paused || seconds === 0) && <p className="notice">{seconds === 0 ? "締切を確認しています。" : "テストは一時停止中です。"}</p>}

      {active && role === "learner" && attempt.phase === "remedial-ready" && <section className="exam-remedial-intro">
        <div className="notice" role="status"><h3>🎉 合格！すごいね！</h3>
          <p>{attempt.score}/{attempt.total}点 · よく頑張りました👏</p>
          <p>誤答 {attempt.errorCount ?? attempt.wrong}語 · 不安 {attempt.concernCount ?? 0}語 · 復習対象 {attempt.reviewCount ?? attempt.remedialNumbers?.length ?? 0}語</p>
          <p>間違えた単語も、正解できるまで一緒に復習しよう。</p></div>
        <h3>誤答・不安単語一覧</h3>
        <div className="exam-mistakes">{attempt.questions.filter((question) => question.classification === "wrong" || question.classification === "concern")
          .sort((a, b) => Number(b.classification === "wrong") - Number(a.classification === "wrong"))
          .map((question) => <article className={`study-word exam-review-card ${question.classification === "wrong" ? "exam-error" : "exam-concern"}`} key={question.number}>
            <p className="exam-review-label">{question.classification === "wrong" ? "誤答単語" : "不安単語"} · 単語帳 #{question.number}{question.page ? ` · p.${question.page}` : ""}</p>
            <h3>{question.word}</h3><p className="kana">{question.kana}{question.ipa ? ` · ${question.ipa}` : ""}</p>
            <button type="button" className="secondary study-audio" onClick={() => {
              if (!("speechSynthesis" in window)) return;
              window.speechSynthesis.cancel(); const speech = new SpeechSynthesisUtterance(question.word); speech.lang = "en-US"; window.speechSynthesis.speak(speech);
            }}>🔊 発音を聞く</button>
            <p><strong>意味：</strong>{question.expected?.join("、") || "意味の登録なし"}</p>
            {question.example && <p className="example">{question.target && question.example.includes(question.target) ? <>{question.example.slice(0, question.example.indexOf(question.target))}<strong>{question.target}</strong>{question.example.slice(question.example.indexOf(question.target) + question.target.length)}</> : question.example}</p>}
            {question.example_translation && <p><strong>例文の日本語訳：</strong>{emphasizeTargets(question.example_translation, question.example_translation_targets)}</p>}
            <p><strong>あなたの回答：</strong>{question.answer || "未回答"}</p>
            <p><strong>回答時間：</strong>{question.answerTimeMs === null || question.answerTimeMs === undefined ? "不明" : `${(question.answerTimeMs / 1000).toFixed(3)}秒`}</p>
            {question.history && <p className="muted">本番出題 {question.history.appearances}回 · 正解 {question.history.correct}回 · 誤答 {question.history.wrong}回 · 不安判定 {question.history.concern_count}回
              {question.history.last_appearance ? ` · 最終出題 ${formatJstDateTime(question.history.last_appearance)}` : ""}</p>}
          </article>)}</div>
        <button disabled={busy} onClick={() => void perform(async () => {
          const next = await mutate({ action: "remedial-begin", id: attempt.id });
          setIndex(0); show(next);
        })}>誤答・不安単語の復習を始める</button>
      </section>}
      {active && role === "learner" && attempt.phase === "remedial" && <div className="notice" role="status">
        <strong>💪 あと少し！復習単語をマスターしよう</strong>
        <p>復習対象 {attempt.reviewTotal ?? 0}語 · 正解済み {attempt.reviewMastered ?? 0}語 · 残り {attempt.remedialNumbers?.length ?? 0}語</p>
        <progress max={attempt.reviewTotal || 1} value={attempt.reviewMastered ?? 0} />
      </div>}
      {active && role === "learner" && item && (attempt.practice || attempt.phase === "remedial" || (cameraOn && !attempt.paused && seconds > 0)) && (
        completeSet ? <div className="question"><h3>セット {Math.floor(index / 30) + 1} 終了</h3>
          <p>累積 {attempt.score} / {attempt.answeredCount}点 · 残り {attempt.total - attempt.answeredCount}問</p>
          <p>誤答の元番号 {attempt.questions.filter((question) => question.mark === "wrong").map((question) => question.number).join("、") || "なし"}</p>
          <div className="row"><button onClick={() => { setCompleteSet(false); setIndex(index + 1); }}>次のセットへ</button>
            <button className="secondary" onClick={closeDetail}>中断してホームへ</button></div>
        </div> :
        <div className="question" onCopy={running ? (event) => event.preventDefault() : undefined}>
          {attempt.examMode && attempt.phase === "exam" && <p>第{index + 1}/{attempt.total}問</p>}
          <h3>{item.word}</h3><p className="kana">{item.kana}{item.ipa ? " · " + item.ipa : ""}</p>
          {attempt.examMode && <button type="button" className="secondary study-audio" onClick={() => {
            if (!("speechSynthesis" in window)) return;
            window.speechSynthesis.cancel(); const speech = new SpeechSynthesisUtterance(item.word); speech.lang = "en-US"; window.speechSynthesis.speak(speech);
          }}>🔊 発音を聞く</button>}
          {item.example && <p className="example">{item.target && item.example.includes(item.target) ? <>
            {item.example.slice(0, item.example.indexOf(item.target))}<strong>{item.target}</strong>{item.example.slice(item.example.indexOf(item.target) + item.target.length)}
          </> : item.example}</p>}
          {attempt.practice ? <>
            <div className="options">{item.options?.map((option) => <button key={option}
              className={feedback && option === item.expected?.[0] ? "good" : feedback === "wrong" && item.answer === option ? "bad" : "secondary"}
              disabled={busy || !!feedback} onClick={() => void perform(async () => {
                show(await mutate({ action: "answer", id: attempt.id, position: index, value: option }));
              })}>{option}</button>)}</div>
            {feedback && <p role="status" className={feedback}>{markLabels[feedback]}</p>}
            {feedback === "wrong" && <><p>正解 {item.expected?.join("、")}</p><p>{item.explanation}</p><button onClick={practiceNext}>次へ</button></>}
          </> : attempt.examMode ? <>
            <p>意味を1つ選んでください。</p>
            <div className="options">{item.options?.map((option) => {
              const selected = attempt.phase === "remedial" ? item.remedialAnswer === option : (drafts[currentPosition] ?? item.answer) === option;
              const answered = !!(drafts[currentPosition] ?? item.answer).trim();
              const sequentialMark = attempt.phase === "exam" && attempt.sequentialFeedback ? item.mark : undefined;
              return <button key={option} className={sequentialMark ? option === item.expected?.[0] ? "good" : selected && sequentialMark === "wrong" ? "bad" : "secondary" : attempt.phase === "remedial" && item.remedialMark ? item.remedialMark === "correct" && selected ? "good" : item.remedialMark === "wrong" && selected ? "bad" : "secondary" : selected ? "answered" : "secondary"}
                disabled={busy || (attempt.phase === "remedial" && !!item.remedialMark) || (attempt.phase === "exam" && answered && (attempt.sequentialFeedback || editingAnswer !== currentPosition))}
                onClick={() => attempt.phase === "remedial"
                  ? void perform(async () => { const next = await mutate({ action: "answer", id: attempt.id, position: currentPosition, review_number: item.number, expected_revision: attempt.revision, value: option }); show(next); if (next.status === "final") await load(); })
                  : void perform(() => chooseExamAnswer(option))}>{option}</button>;
            })}</div>
            {attempt.phase === "remedial" && item.remedialMark === "wrong" && <div className="study-feedback bad" role="status">
              <strong>不正解。次はきっと大丈夫。</strong>
              <p>正しい意味：{item.expected?.join('、')}</p>
              {item.example_translation && <p>例文の日本語訳：{emphasizeTargets(item.example_translation, item.example_translation_targets)}</p>}
              <button disabled={busy} onClick={() => void perform(async () => show(await mutate({ action: "remedial-next", id: attempt.id, expected_revision: attempt.revision })))}>次へ</button>
            </div>}
            {attempt.phase === "remedial" && item.remedialMark === "correct" && <div className="study-feedback good" role="status">
              <strong>正解！この単語はマスター 🎉</strong>
              <button disabled={busy} onClick={() => void perform(async () => {
                const next = await mutate({ action: "remedial-next", id: attempt.id, expected_revision: attempt.revision }); show(next);
                if (next.status === "final") await load();
              })}>{attempt.reviewCanFinish ? "復習を完了する" : "次へ"}</button>
            </div>}
            {attempt.phase === "exam" && attempt.sequentialFeedback && <>
              {item.mark && <div className={`study-feedback ${item.mark === "correct" ? "good" : "bad"}`} role="status">
                <strong>{markLabels[item.mark]}</strong>
                <p>正しい意味：{item.expected?.join("、") || "意味の登録なし"}</p>
                {item.example_translation && <p>例文の日本語訳：{emphasizeTargets(item.example_translation, item.example_translation_targets)}</p>}
                <button disabled={busy} onClick={() => void (index + 1 === attempt.total ? submit() : navigate(index + 1))}>次へ</button>
              </div>}
              {!item.mark && drafts[currentPosition] !== undefined && <div className="notice" role="status">
                <p>回答を確定しています。通信が復旧するまで回答は変更できません。</p>
                <button disabled={busy || !networkOnline} onClick={() => void perform(() => save(attempt.id, currentPosition))}>回答を再送する</button>
              </div>}
            </>}
            {attempt.phase === "exam" && !attempt.sequentialFeedback && <>
              {(drafts[currentPosition] ?? item.answer).trim() && editingAnswer !== currentPosition && <button className="secondary" onClick={() => setEditingAnswer(currentPosition)}>回答を変更する</button>}
              <div className="row buttons"><button className="secondary" disabled={busy || index === 0} onClick={() => void navigate(index - 1)}>前へ</button>
                <button className="secondary" disabled={busy || index + 1 >= attempt.total} onClick={() => void navigate(index + 1)}>次へ</button></div>
              <details><summary>問題番号から移動</summary><div className="numbers">{attempt.questions.map((question, position) =>
                <button key={position} aria-current={index === position} disabled={busy} className={(drafts[position] ?? question.answer) ? "answered" : "secondary"} onClick={() => void navigate(position)}>{position + 1}</button>)}</div></details>
              <button className="quiet" disabled={busy} onClick={() => {
                const answered = attempt.questions.filter((question, position) => (drafts[position] ?? question.answer).trim()).length;
                if (window.confirm(`未回答は${attempt.total - answered}問です。提出して採点しますか？`)) void submit();
              }}>提出して採点</button>
            </>}
          </> : <>
            <label>日本語の意味<input key={index} value={drafts[index] ?? item.answer} maxLength={240}
              autoComplete="off" onPaste={(event) => event.preventDefault()}
              onChange={(event) => changeAnswer(attempt.id, index, event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                  event.preventDefault(); if (!busy) void navigate(index + 1);
                }
              }} /></label>
            <div className="row buttons"><button className="secondary" disabled={busy || index === 0} onClick={() => void navigate(index - 1)}>前へ</button>
              <button disabled={busy || index + 1 >= attempt.total} onClick={() => void navigate(index + 1)}>次へ</button></div>
            <details><summary>問題番号から移動</summary><div className="numbers">{attempt.questions.map((question, position) =>
              <button key={position} aria-current={index === position} disabled={busy}
                className={question.answer || drafts[position] ? "answered" : "secondary"} onClick={() => void navigate(position)}>{position + 1}</button>)}</div></details>
            <button className="quiet" disabled={busy} onClick={() => {
              const answered = attempt.questions.filter((question, position) => (drafts[position] ?? question.answer).trim()).length;
              if (window.confirm(`未回答は${attempt.total - answered}問です。提出しますか？`)) void submit();
            }}>提出する</button>
          </>}
        </div>
      )}

      {!active && <>
        <p className="score">{attempt.score} <span>/ {attempt.total}点</span></p>
        {attempt.examMode && <div className="exam-result-meta">
          <p>受験日時：{formatJstDateTime(attempt.started_at)}</p>
          <p>テスト範囲：{attemptRange?.length ? describe(attemptRange) : "範囲情報を取得できません"}</p>
          <p>合格基準：{attempt.passPercent ?? LEGACY_PASS_PERCENT}点以上</p>
        </div>}
        {attempt.examMode && role === "learner" && <p className="exam-result-counts">誤答 {attempt.errorCount ?? 0}語 · 不安単語 {attempt.concernCount ?? 0}語 · 復習対象 {attempt.reviewCount ?? 0}語</p>}
        {attempt.status === "review" && !attempt.examMode ? <div className="pending-result" role="status">
          <strong>採点結果はまだ確定していません</strong>
          <p>管理者の採点待ち：{attempt.pending}問。採点が完了するまでお待ちください。</p>
          <p>明確に正解と判断できない回答は、誤判定を避けるため保留にしています。</p>
        </div> : attempt.examMode && attempt.passed && role === "learner" ? <div className="notice exam-final-cheer" role="status">
          <strong>{attempt.events.some((event) => event.kind === "remedial-start") ? "🎊 間違えた問題も全部マスター！合格おめでとう！" : "🎉 合格！全問正解！すばらしい！"}</strong>
          <p>{attempt.score}/{attempt.total}点 · 最後までよく頑張りました👏</p>
        </div> : attempt.examMode && role === "admin" ? null : <p>{attempt.status === "invalid" ? `無効 · ${attempt.invalid_reason}`
          : attempt.practice ? "完了" : attempt.passed ? "合格" : "不合格"}</p>}
        {(!attempt.examMode || role === "learner") && <p>○ {attempt.correct}{attempt.examMode ? "" : `　△ ${attempt.partial}`}　× {attempt.wrong}</p>}
        {attempt.examMode && attempt.status === "final" && !attempt.passed && role === "learner" && <button className="secondary" onClick={() => {
          const assignment = overview?.assignments.find((item) => item.id === attempt.assignment);
          attemptRef.current = null; setAttempt(null); setConfirm(assignment ?? null);
        }}>もう一度受験する</button>}
        <form onSubmit={grade}>
          <div className="results">{(attempt.examMode && role === "learner"
            ? attempt.questions.filter((question) => question.classification === "wrong" || question.classification === "concern")
              .sort((a, b) => Number(b.classification === "wrong") - Number(a.classification === "wrong"))
            : attempt.questions).map((question) => <div className={`result ${question.classification === "wrong" ? "exam-error" : question.classification === "concern" ? "exam-concern" : ""}`} key={question.index}>
            <div><strong>#{question.number}　{question.word}</strong> <span className="muted">{question.kana}</span>{question.page && <span className="muted"> · p.{question.page}</span>}
              {attempt.examMode && role === "learner" && <p className="exam-review-label">{question.classification === "wrong" ? "誤答" : "不安単語"} · {question.answerTimeMs == null ? "回答時間不明" : `${(question.answerTimeMs / 1000).toFixed(3)}秒`}</p>}
              <p>回答 {question.answer || "未回答"}</p>
              {(question.mark || role === "admin" || (attempt.status === "review" && !attempt.examMode)) && <p>正答 {question.expected?.join("、") || "登録なし"}</p>}
              {question.explanation && (question.mark || role === "admin") && <p className="muted">{question.explanation}</p>}
            </div>
            {role === "admin" && attempt.status !== "invalid" && !attempt.examMode ? <label>判定<select name={String(question.number)} defaultValue={question.mark ?? ""}>
              <option value="">判定保留</option><option value="correct">○ 正解</option><option value="partial">△ 要復習</option><option value="wrong">× 不正解</option>
            </select></label> : <p className={question.mark ?? "muted"}>{question.mark ? markLabels[question.mark]
              : attempt.examMode ? attempt.status === "invalid" ? "受験中止 · 採点対象外" : "未採点"
              : "判定保留中。手動採点されるまでお待ちください。"}</p>}
          </div>)}</div>
          {role === "admin" && attempt.status !== "invalid" && !attempt.examMode && <button disabled={busy}>採点を保存</button>}
        </form>
        {role === "admin" && attempt.status !== "invalid" && <button className="quiet" disabled={busy} onClick={() => {
          const reason = window.prompt("無効化の理由を入力してください。");
          if (reason?.trim()) void perform(async () => {
            show(await mutate({ action: "invalidate", id: attempt.id, reason }));
            await load();
          });
        }}>無効にして再受験を許可</button>}
      </>}
      {!!attempt.events.length && <details><summary>操作履歴（{attempt.events.length}件）</summary>
        <ul>{attempt.events.map((event, eventIndex) => <li key={eventIndex}>{new Date(event.at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}　{eventLabels[event.kind] ?? event.kind}</li>)}</ul>
      </details>}
    </section>}
  </main>;
}
