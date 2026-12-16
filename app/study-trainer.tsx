"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createQuiz, previewTraining, shuffle, splitIntoBatches, type StudyBatchSize, type StudyMode, type StudySource, type StudyState, type StudyWord } from "../lib/study";

type WeakStat = { number: number; error_count: number; paper_count: number; six_choice_count: number; last_error_date: string | null };
type Preview = { requested: number[]; missing: number[]; words: StudyWord[]; sourceLabel: string; weakStats?: WeakStat[] };
type Saved = { id: string; mode: StudyMode; source: StudySource; scope_numbers: number[]; batch_size: StudyBatchSize; status: "active" | "complete"; updated_at: string };
type Current = { id: string; revision: number; state: StudyState };
const pct = (correct: number, total: number) => total ? `${Math.round(correct * 100 / total)}%` : "—";
function ranges(numbers: number[]) {
  const out: string[] = [];
  for (let i = 0; i < numbers.length; i++) { const first = numbers[i]; while (numbers[i + 1] === numbers[i] + 1) i++; out.push(first === numbers[i] ? `${first}` : `${first}〜${numbers[i]}`); }
  return out.join("、");
}

function emphasize(text: string, target: string) {
  if (!text || !target) return text;
  const at = text.indexOf(target);
  if (at < 0) return text;
  return <>{text.slice(0, at)}<mark>{target}</mark>{text.slice(at + target.length)}</>;
}

function englishTarget(word: string, sentence: string) {
  if (!word || !sentence) return "";
  const forms = new Set([word, `${word}s`, `${word}es`, `${word}ed`, `${word}ing`, `${word}d`]);
  if (/[^aeiou]y$/i.test(word)) { forms.add(`${word.slice(0, -1)}ies`); forms.add(`${word.slice(0, -1)}ied`); forms.add(`${word.slice(0, -1)}ying`); }
  if (/e$/i.test(word)) { forms.add(`${word.slice(0, -1)}ing`); forms.add(`${word.slice(0, -1)}d`); }
  if (/[aeiou][^aeiou]$/i.test(word)) { const last = word.at(-1); forms.add(`${word}${last}ed`); forms.add(`${word}${last}ing`); }
  for (const form of [...forms].sort((a, b) => b.length - a.length)) {
    const match = sentence.match(new RegExp(`\\b${form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"));
    if (match) return match[0];
  }
  return "";
}

function WordCard({ word }: { word: StudyWord }) {
  const [message, setMessage] = useState("");
  function speak() {
    if (!("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) { setMessage("この端末では音声を再生できません。"); return; }
    window.speechSynthesis.cancel(); const utterance = new SpeechSynthesisUtterance(word.word); utterance.lang = "en-US"; window.speechSynthesis.speak(utterance);
  }
  return <article className="study-word">
    <span className="muted">単語帳 #{word.number}{word.page ? ` · p.${word.page}` : ""}</span>
    <h3>{word.word}</h3><p className="kana">{word.kana}{word.ipa ? ` · /${word.ipa}/` : ""}</p>
    <button type="button" className="secondary study-audio" onClick={speak}>🔊 発音を聞く</button>{message && <p role="status">{message}</p>}
    <dl className="study-details">
      <dt>日本語の意味</dt><dd>{word.answers.join("、")}</dd>
      <dt>原本の例文</dt><dd>{word.example ? emphasize(word.example, englishTarget(word.word, word.example)) : <span className="muted">未登録</span>}</dd>
      <dt>例文の日本語訳</dt><dd>{word.example_translation ? emphasize(word.example_translation, word.contextual_meaning ?? "") : <span className="muted">未登録</span>}</dd>
    </dl>
  </article>;
}

export function StudyTrainer({ mode, onClose }: { mode: StudyMode; onClose: () => void }) {
  const [source, setSource] = useState<StudySource>(mode === "weak" ? "weak" : "today");
  const [range, setRange] = useState("");
  const [pace, setPace] = useState<StudyBatchSize>(5);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [allWeakWords, setAllWeakWords] = useState<StudyWord[]>([]);
  const [weakStats, setWeakStats] = useState<WeakStat[]>([]);
  const [saved, setSaved] = useState<Saved[]>([]);
  const [current, setCurrent] = useState<Current | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const state = current?.state ?? null;
  const words = useMemo(() => new Map((state?.words ?? []).map((word) => [word.number, word])), [state?.words]);
  const weakStatsByNumber = useMemo(() => new Map(weakStats.map((stat) => [stat.number, stat])), [weakStats]);
  const q = state?.quiz;
  const qItem = q?.questions[q.index];
  const qResponse = q?.responses[q.index];

  const fetchPreview = useCallback(async (scope: StudySource, rangeValue: string) => {
    setBusy(true); setError("");
    try {
      const query = new URLSearchParams({ source: scope }); if (rangeValue.trim()) query.set("range", rangeValue);
      const response = await fetch(`/api/learning?${query}`, { cache: "no-store" }); const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "範囲を確認できませんでした。");
      if (scope === "weak") {
        const weakPreview = body as Preview;
        setWeakStats(weakPreview.weakStats ?? []);
        if (!rangeValue.trim()) setAllWeakWords(weakPreview.words);
      }
      setPreview(body as Preview);
    } catch (issue) { setPreview(null); setError((issue as Error).message); }
    finally { setBusy(false); }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      try { const paceKey = mode === "quiz-only" ? "ryo-quiz-batch-size" : mode === "weak" ? "ryo-weak-batch-size" : "ryo-study-batch-size"; const savedPace = localStorage.getItem(paceKey); if ((mode === "quiz-only" ? ["5", "10", "20", "30", "50", "100"] : mode === "weak" ? ["5", "10"] : ["5", "10", "15", "20"]).includes(savedPace ?? "")) setPace(Number(savedPace) as StudyBatchSize); } catch { /* Keep the default pace. */ }
    }).then(async () => {
      const response = await fetch("/api/learning?sessions=1", { cache: "no-store" }); const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "保存済み学習を読み込めませんでした。");
      if (!cancelled) setSaved(body.sessions as Saved[]);
      await fetchPreview(mode === "weak" ? "weak" : "today", "");
    }).catch((issue: Error) => { if (!cancelled) setError(issue.message); });
    return () => { cancelled = true; };
  }, [fetchPreview, mode]);

  async function persist(next: StudyState) {
    if (!current) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/learning", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "save", id: current.id, revision: current.revision, state: next }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error ?? "学習状態を保存できませんでした。");
      setCurrent({ id: body.id, revision: body.revision, state: body.state as StudyState });
    } catch (issue) { setError((issue as Error).message); }
    finally { setBusy(false); }
  }

  async function start() {
    if (!preview || preview.missing.length || !preview.words.length) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/learning", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "start", mode, source, range, batchSize: pace }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error ?? "学習を開始できませんでした。");
      const created = { id: body.id, revision: body.revision, state: body.state as StudyState };
      setCurrent(created); setSaved((items) => [{ id: created.id, mode, source, scope_numbers: created.state.words.map((word) => word.number), batch_size: created.state.batchSize, status: "active", updated_at: new Date().toISOString() }, ...items.filter((item) => item.mode !== mode)]);
      try { const paceKey = mode === "quiz-only" ? "ryo-quiz-batch-size" : mode === "weak" ? "ryo-weak-batch-size" : "ryo-study-batch-size"; localStorage.setItem(paceKey, String(pace)); } catch { /* Pace is saved in the DB session. */ }
    } catch (issue) { setError((issue as Error).message); }
    finally { setBusy(false); }
  }

  async function resume(id: string) {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/learning?id=${encodeURIComponent(id)}`, { cache: "no-store" }); const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "学習を再開できませんでした。");
      setCurrent({ id: body.id, revision: body.revision, state: body.state as StudyState });
    } catch (issue) { setError((issue as Error).message); }
    finally { setBusy(false); }
  }

  async function beginMini() {
    if (!state) return;
    const now = state.batches[state.batchIndex]; const numbers = state.batchIndex ? [...state.batches[state.batchIndex - 1], ...now] : now;
    try { await persist({ ...state, stage: "mini-quiz", quiz: createQuiz(state, "mini", numbers) }); } catch (issue) { setError((issue as Error).message); }
  }
  async function beginQuizOnlyBatch() {
    if (!state) return;
    try { await persist({ ...state, stage: "quiz-only-quiz", quiz: createQuiz(state, "quiz-only", state.batches[state.batchIndex]) }); } catch (issue) { setError((issue as Error).message); }
  }
  async function beginQuizOnlyMistakeReview(numbers: number[]) {
    if (!state || !numbers.length) return;
    try { await persist({ ...state, stage: "quiz-only-review", miniReviewCorrect: 0, miniReviewTotal: 0, miniReviewMisses: [], quiz: createQuiz(state, "quiz-only-review", numbers) }); } catch (issue) { setError((issue as Error).message); }
  }
  async function choose(value: string) {
    if (!state?.quiz || !qItem || qResponse) return;
    const word = words.get(qItem.number); if (!word) return;
    const correct = word.answers.includes(value);
    const next = { ...state, quiz: { ...state.quiz, responses: [...state.quiz.responses, { number: word.number, selected: value, correct }] },
      wrongNumbers: correct || state.wrongNumbers.includes(word.number) ? state.wrongNumbers : [...state.wrongNumbers, word.number].sort((a, b) => a - b),
      wrongCounts: correct ? state.wrongCounts : { ...state.wrongCounts, [word.number]: (state.wrongCounts[String(word.number)] ?? 0) + 1 } };
    if (q.kind === "mini" || q.kind === "quiz-only") { next.miniCorrect += Number(correct); next.miniTotal++; }
    else if (q.kind === "full") { next.fullCorrect += Number(correct); next.fullTotal++; next.fullPosition++; next.fullSegmentCorrect += Number(correct); next.fullSegmentTotal++; if (!correct) { if (!next.fullWrongNumbers.includes(word.number)) next.fullWrongNumbers.push(word.number); if (!next.fullSegmentWrong.includes(word.number)) next.fullSegmentWrong.push(word.number); } }
    else if (q.kind === "weak") { next.weakCorrect += Number(correct); next.weakTotal++; if (!correct && !next.weakMisses.includes(word.number)) next.weakMisses.push(word.number); }
    else if (q.kind === "mini-review" || q.kind === "quiz-only-review") { next.miniReviewCorrect = (next.miniReviewCorrect ?? 0) + Number(correct); next.miniReviewTotal = (next.miniReviewTotal ?? 0) + 1; if (!correct && !(next.miniReviewMisses ?? []).includes(word.number)) next.miniReviewMisses = [...(next.miniReviewMisses ?? []), word.number]; }
    await persist(next);
  }

  async function advanceQuiz() {
    if (!state?.quiz || !qResponse) return;
    if (state.quiz.index + 1 < state.quiz.questions.length) { await persist({ ...state, quiz: { ...state.quiz, index: state.quiz.index + 1 } }); return; }
    if (q?.kind === "mini") {
      const responses = state.quiz.responses; const currentBatch = state.batches[state.batchIndex];
      const result = { batch: state.batchIndex + 1, correct: responses.filter((item) => item.correct).length, total: state.quiz.questions.length, wrongNumbers: [...new Set(responses.filter((item) => !item.correct).map((item) => item.number))] };
      await persist({ ...state, stage: "mini-result", quiz: null, miniResults: [...state.miniResults, result], coveredNumbers: [...new Set([...state.coveredNumbers, ...currentBatch])].sort((a, b) => a - b) });
    } else if (q?.kind === "full") await persist({ ...state, stage: "full-segment-result", quiz: null });
    else if (q?.kind === "mini-review") await persist({ ...state, stage: "mini-review-result", quiz: null });
    else if (q?.kind === "quiz-only") {
      const responses = state.quiz.responses; const currentBatch = state.batches[state.batchIndex];
      const result = { batch: state.batchIndex + 1, correct: responses.filter((item) => item.correct).length, total: state.quiz.questions.length, wrongNumbers: [...new Set(responses.filter((item) => !item.correct).map((item) => item.number))] };
      await persist({ ...state, stage: "quiz-only-result", quiz: null, miniResults: [...state.miniResults, result], coveredNumbers: [...new Set([...state.coveredNumbers, ...currentBatch])].sort((a, b) => a - b) });
    }
    else if (q?.kind === "quiz-only-review") await persist({ ...state, stage: "quiz-only-review-result", quiz: null });
    else {
      const misses = [...new Set(state.weakMisses)];
      if (misses.length) await persist({ ...state, stage: "weak-review", quiz: null, weakQueue: misses, weakMisses: [], weakRound: state.weakRound + 1 });
      else if (state.batchIndex + 1 < state.batches.length) await persist({ ...state, stage: "weak-review", quiz: null, weakQueue: state.batches[state.batchIndex + 1], batchIndex: state.batchIndex + 1, weakRound: 0, coveredNumbers: [...new Set([...state.coveredNumbers, ...state.batches[state.batchIndex]])].sort((a, b) => a - b) });
      else await persist({ ...state, stage: "complete", quiz: null, weakQueue: [], coveredNumbers: [...new Set([...state.coveredNumbers, ...state.batches[state.batchIndex]])].sort((a, b) => a - b), completedAt: Date.now() });
    }
  }

  const totalWrong = state ? Object.values(state.wrongCounts).reduce((a, b) => a + b, 0) : 0;
  if (state) {
    const word = qItem ? words.get(qItem.number) : undefined;
    const latest = state.miniResults.at(-1);
    const elapsed = Math.max(0, Math.ceil(((state.completedAt ?? state.startedAt) - state.startedAt) / 60_000));
    const cardList = (numbers: number[]) => <div className="study-words">{numbers.map((number) => { const item = words.get(number); return item ? <WordCard key={number} word={item} /> : null; })}</div>;
    return <section className="card study-trainer">
      <div className="test-head"><div><h2>{state.mode === "weak" ? "苦手を克服する" : state.mode === "quiz-only" ? "単語トレーニング（4択問題）" : "単語トレーニング"}</h2><p className="muted">{state.source === "range" ? ranges(state.words.map((item) => item.number)) : `${state.sourceLabel} · ${ranges(state.words.map((item) => item.number))}`} · {state.words.length}語</p></div><button className="quiet" onClick={onClose}>ホームに戻る</button></div>
      {error && <p className="alert" role="alert">{error}</p>}{busy && <p className="muted" role="status">保存中…</p>}

      {state.stage === "learn" && <><p className="study-progress">新規学習 {state.coveredNumbers.length}/{state.words.length}語 · セット {state.batchIndex + 1}/{state.batches.length} · {state.batchSize}語ずつ</p><progress max={state.words.length} value={state.coveredNumbers.length} />
        {cardList(state.batches[state.batchIndex] ?? [])}<button disabled={busy} onClick={() => void beginMini()}>テスト開始</button></>}

      {state.stage === "quiz-only-ready" && <><h3>4択トレーニング開始</h3><p>全{state.words.length}語からランダムに出題します。1セット{state.batchSize}問、全{state.batches.length}セットです。</p><button disabled={busy} onClick={() => void beginQuizOnlyBatch()}>{Math.min(state.batchSize, state.words.length)}問を始める</button></>}

      {state.stage === "quiz-only-result" && <><h3>4択トレーニング結果 · {state.batchIndex + 1}/{state.batches.length}セット</h3><p className="score">{state.miniResults.at(-1)?.correct ?? 0}<span> / {state.miniResults.at(-1)?.total ?? 0}問正解</span></p><p>累積 {state.miniCorrect}/{state.miniTotal}問 · {pct(state.miniCorrect, state.miniTotal)}</p>{state.miniResults.at(-1)?.wrongNumbers.length ? <><p>今回間違えた単語</p>{cardList(state.miniResults.at(-1)!.wrongNumbers)}</> : <p>このセットは全問正解です。</p>}<div className="study-result-actions">{state.wrongNumbers.length > 0 && <button className="secondary" disabled={busy} onClick={() => void beginQuizOnlyMistakeReview(state.wrongNumbers)}>間違えた問題を復習</button>}<button disabled={busy} onClick={() => void (async () => { if (state.batchIndex + 1 < state.batches.length) await persist({ ...state, batchIndex: state.batchIndex + 1, stage: "quiz-only-ready" }); else await persist({ ...state, stage: "complete", completedAt: Date.now() }); })()}>{state.batchIndex + 1 < state.batches.length ? `次の${Math.min(state.batchSize, state.words.length - state.coveredNumbers.length)}問へ` : "トレーニング完了"}</button></div></>}

      {state.stage === "quiz-only-review-result" && <><h3>間違えた問題の復習結果</h3><p className="score">{state.miniReviewCorrect}<span> / {state.miniReviewTotal}問正解 · {pct(state.miniReviewCorrect, state.miniReviewTotal)}</span></p>{state.miniReviewMisses.length ? <><p>もう一度復習する単語 {state.miniReviewMisses.length}語</p>{cardList(state.miniReviewMisses)}<div className="study-result-actions"><button disabled={busy} onClick={() => void beginQuizOnlyMistakeReview(state.miniReviewMisses)}>間違えた単語をもう一度復習</button><button className="secondary" disabled={busy} onClick={() => void persist({ ...state, stage: "quiz-only-result" })}>4択トレーニング結果に戻る</button></div></> : <><p>復習した単語はすべて正解です。</p><button disabled={busy} onClick={() => void persist({ ...state, stage: "quiz-only-result" })}>4択トレーニング結果に戻る</button></>}</>}

      {q && word && qItem && <><p className="study-progress">{q.kind === "mini" ? `小テスト ${state.batchIndex + 1}/${state.batches.length}` : q.kind === "full" ? `総復習 ${state.fullPosition + 1}/${state.words.length}` : q.kind === "mini-review" || q.kind === "quiz-only-review" ? `間違えた問題の復習 ${q.index + 1}/${q.questions.length}` : q.kind === "quiz-only" ? `4択問題 ${state.batchIndex + 1}/${state.batches.length}セット · ${q.index + 1}/${q.questions.length}` : `苦手復習 ${state.weakRound + 1}周目 · ${q.index + 1}/${q.questions.length}`}</p><progress max={q.questions.length} value={q.index + Number(Boolean(qResponse))} />
        <div className="study-quiz-word"><span className="muted">単語帳 #{word.number}</span><h3>{word.word}</h3><p className="kana">{word.kana}{word.ipa ? ` · /${word.ipa}/` : ""}</p><p className="study-example">{word.example ? emphasize(word.example, englishTarget(word.word, word.example)) : "例文未登録"}</p></div><p>意味を選んでください。</p>
        <div className="study-options">{qItem.choices.map((choice) => { const chosen = qResponse?.selected === choice; return <button key={choice} className={qResponse ? chosen ? qResponse.correct ? "good" : "bad" : "secondary" : "secondary"} disabled={Boolean(qResponse) || busy} onClick={() => void choose(choice)}>{choice}</button>; })}</div>
        {qResponse && <div className={qResponse.correct ? "study-feedback good" : "study-feedback bad"}><strong>{qResponse.correct ? "正解" : "不正解"}</strong>{!qResponse.correct && <div><p>正しい意味：{word.answers.join("、")}</p><p>例文の日本語訳：{word.example_translation ? emphasize(word.example_translation, word.contextual_meaning ?? "") : "未登録"}</p></div>}<button disabled={busy} onClick={() => void advanceQuiz()}>{q.index + 1 === q.questions.length ? "結果を見る" : "次へ"}</button></div>}
      </>}

      {state.stage === "mini-result" && latest && <><h3>小テスト結果</h3><p className="score">{latest.correct}<span> / {latest.total}問 · {pct(latest.correct, latest.total)}</span></p><p>累積 {state.miniCorrect}/{state.miniTotal}問 · {pct(state.miniCorrect, state.miniTotal)}</p><p>今回の誤答 {latest.wrongNumbers.length}語 · 累積誤答 {state.wrongNumbers.length}語 / 延べ{totalWrong}回</p><p>全範囲進捗 {state.coveredNumbers.length}/{state.words.length}語 · 残り新規 {state.words.length - state.coveredNumbers.length}語</p>{cardList(latest.wrongNumbers)}<div className="study-result-actions">{state.wrongNumbers.length > 0 && <button className="secondary" disabled={busy} onClick={() => void persist({ ...state, stage: "mini-review", miniReviewCorrect: 0, miniReviewTotal: 0, miniReviewMisses: [], quiz: createQuiz(state, "mini-review", state.wrongNumbers) })}>間違えた問題のみを復習</button>}<button disabled={busy} onClick={() => void (async () => { if (state.batchIndex + 1 < state.batches.length) await persist({ ...state, batchIndex: state.batchIndex + 1, stage: "learn" }); else await persist({ ...state, fullOrder: shuffle(state.words.map((item) => item.number)), fullPosition: 0, stage: "full-ready" }); })()}>{state.batchIndex + 1 < state.batches.length ? `次の${state.batchSize}語を覚える` : "全範囲の総復習へ"}</button></div></>}

      {state.stage === "mini-review-result" && <><h3>間違えた問題の復習結果</h3><p className="score">{state.miniReviewCorrect}<span> / {state.miniReviewTotal}問正解 · {pct(state.miniReviewCorrect, state.miniReviewTotal)}</span></p>{state.miniReviewMisses.length > 0 ? <><p>もう一度復習する単語 {state.miniReviewMisses.length}語</p>{cardList(state.miniReviewMisses)}<div className="study-result-actions"><button disabled={busy} onClick={() => void persist({ ...state, stage: "mini-review", miniReviewCorrect: 0, miniReviewTotal: 0, miniReviewMisses: [], quiz: createQuiz(state, "mini-review", state.miniReviewMisses) })}>間違えた単語をもう一度復習</button><button className="secondary" disabled={busy} onClick={() => void persist({ ...state, stage: "mini-result" })}>小テスト結果に戻る</button></div></> : <><p>復習した単語はすべて正解です。</p><button disabled={busy} onClick={() => void persist({ ...state, stage: "mini-result" })}>小テスト結果に戻る</button></>}</>}

      {state.stage === "full-ready" && <><h3>新規語の学習完了</h3><p>学習範囲の全{state.words.length}語をランダムに出題します。</p><button disabled={busy} onClick={() => void (async () => { const questions = state.fullOrder.slice(0, 30); await persist({ ...state, stage: "full-quiz", quiz: createQuiz(state, "full", questions) }); })()}>総復習テスト開始</button></>}

      {state.stage === "full-segment-result" && <><h3>総復習の途中結果</h3><p>{state.fullPosition}/{state.words.length}問まで完了</p><p>区間 {state.fullSegmentCorrect}/{state.fullSegmentTotal}問 · {pct(state.fullSegmentCorrect, state.fullSegmentTotal)}</p><p>累積 {state.fullCorrect}/{state.fullTotal}問 · {pct(state.fullCorrect, state.fullTotal)}</p>{state.fullSegmentWrong.length > 0 && <p>誤答した単語帳番号：{state.fullSegmentWrong.join("、")}</p>}<button disabled={busy} onClick={() => void (async () => { if (state.fullPosition < state.words.length) { const questions = state.fullOrder.slice(state.fullPosition, state.fullPosition + 30); await persist({ ...state, stage: "full-quiz", quiz: createQuiz(state, "full", questions), fullSegmentCorrect: 0, fullSegmentTotal: 0, fullSegmentWrong: [] }); } else await persist({ ...state, stage: state.wrongNumbers.length ? "full-result" : "complete", weakQueue: [...state.wrongNumbers], completedAt: state.wrongNumbers.length ? null : Date.now() }); })()}>{state.fullPosition < state.words.length ? "次の30問へ" : "総復習結果を見る"}</button></>}

      {state.stage === "full-result" && <><h3>総復習結果</h3><p className="score">{state.fullCorrect}<span> / {state.fullTotal}問 · {pct(state.fullCorrect, state.fullTotal)}</span></p><p>間違えた単語 {state.fullWrongNumbers.length}語</p>{cardList(state.fullWrongNumbers)}<button disabled={busy} onClick={() => void persist({ ...state, stage: "weak-review", weakQueue: [...state.wrongNumbers], weakRound: 0, weakMisses: [] })}>苦手単語を復習する</button></>}

      {state.stage === "weak-review" && <><h3>苦手単語の確認 · セット {state.batchIndex + 1}/{state.batches.length} · {state.weakQueue.length}語</h3><p>このセットで間違えた語だけ、正解するまで繰り返します。</p>{cardList(state.weakQueue)}<button disabled={busy || !state.weakQueue.length} onClick={() => void persist({ ...state, stage: "weak-quiz", quiz: createQuiz(state, "weak", state.weakQueue), weakMisses: [] })}>{state.weakQueue.length ? "苦手単語テスト開始" : "対象なし"}</button></>}

      {state.stage === "complete" && <><h3>トレーニング完了</h3><p>範囲 {state.sourceLabel} · {ranges(state.words.map((item) => item.number))}</p><p>学習語数 {state.coveredNumbers.length || state.words.length}/{state.words.length}</p>{state.mode === "memorize" && <><p>小テスト累積 {state.miniCorrect}/{state.miniTotal} · {pct(state.miniCorrect, state.miniTotal)}</p><p>総復習 {state.fullCorrect}/{state.fullTotal} · {pct(state.fullCorrect, state.fullTotal)}</p></>}{state.mode === "quiz-only" && <p>4択問題累積 {state.miniCorrect}/{state.miniTotal}問 · {pct(state.miniCorrect, state.miniTotal)}</p>}{state.mode !== "quiz-only" && <p>苦手復習 {state.weakTotal ? `${state.weakCorrect}/${state.weakTotal} · ${pct(state.weakCorrect, state.weakTotal)}` : "誤答なし"}</p>}<p>一度でも誤答 {state.wrongNumbers.length}語 · 延べ誤答 {totalWrong}回</p>{cardList(state.wrongNumbers)}<p>学習時間 約{elapsed}分 · 4択練習の完了は記述式の定着判定とは別です。</p><button className="quiet" onClick={onClose}>ホームに戻る</button></>}
    </section>;
  }

  const studyPace = pace === 5 || pace === 10 || pace === 15 ? pace : 20;
  const plan = preview ? previewTraining(preview.words.length, studyPace) : null;
  const quizOnlyBatches = preview ? splitIntoBatches(preview.words.map((word) => word.number), pace) : [];
  const previousForMode = saved.find((item) => item.mode === mode);
  return <section className="card study-trainer">
    <div className="test-head"><div><h2>{mode === "weak" ? "苦手を克服する" : mode === "quiz-only" ? "単語トレーニング（4択問題）" : "単語トレーニング"}</h2><p className="muted">{mode === "weak" ? "過去の誤答を確認し、正解できるまで繰り返します。" : mode === "quiz-only" ? "選んだ範囲からランダムに4択問題を出題します。" : "解説・暗記と、直近2セットの小テストを繰り返します。"}</p></div><button className="quiet" onClick={onClose}>ホームに戻る</button></div>
    {error && <p className="alert" role="alert">{error}</p>}
    {previousForMode && <section className="study-resumable"><h3>このモードの前回の記録</h3><div className="history" key={previousForMode.id}><span>{ranges(previousForMode.scope_numbers)} · {previousForMode.scope_numbers.length}語 · {previousForMode.batch_size}{mode === "quiz-only" ? "問" : "語"}ずつ · {previousForMode.status === "complete" ? "完了" : "進行中"}</span><button className="secondary" disabled={busy} onClick={() => void resume(previousForMode.id)}>{previousForMode.status === "complete" ? "結果を見る" : "途中から再開"}</button></div></section>}
    {mode !== "weak" ? <form onSubmit={(event) => { event.preventDefault(); if (preview && !preview.missing.length) void start(); }}>
      <label>学習範囲<select value={source} onChange={(event) => { setSource(event.target.value as StudySource); setPreview(null); }}><option value="today">今日の学習範囲（初期選択）</option><option value="range">任意の番号範囲</option><option value="weak">苦手単語</option><option value="unlearned">未学習単語</option></select></label>
      {source === "range" && <label>単語帳番号（例：201-300, 451-500）<input value={range} onChange={(event) => { setRange(event.target.value); setPreview(null); }} placeholder="201-300, 451-500" /></label>}
      <label>{mode === "quiz-only" ? "1セットに連続して出題する問題数" : "1セットで覚える単語数"}<select value={pace} onChange={(event) => { const value = Number(event.target.value) as StudyBatchSize; setPace(value); try { localStorage.setItem(mode === "quiz-only" ? "ryo-quiz-batch-size" : "ryo-study-batch-size", String(value)); } catch { /* Session stores this setting. */ } }}>
        {(mode === "quiz-only" ? [5, 10, 20, 30, 50, 100] : [5, 10, 15, 20]).map((value) => <option key={value} value={value}>{value}問ずつ</option>)}
      </select></label>
      <button type="button" className="secondary" disabled={busy || (source === "range" && !range.trim())} onClick={() => void fetchPreview(source, range)}>範囲を確認</button>
      {preview && <div className="study-preview"><h3>開始前の確認</h3><p>範囲：{source === "range" ? ranges(preview.requested) : `${preview.sourceLabel} · ${ranges(preview.requested)}`}</p><p>合計語数 {preview.words.length}語 · セット数 {mode === "quiz-only" ? quizOnlyBatches.length : plan?.batchCount}</p>{mode === "quiz-only" ? <p>4択問題 {preview.words.length}問を、1セット{pace}問ずつランダムに出題します。</p> : <><p>小テスト合計 {plan?.quizQuestions}問 · 全範囲総復習 {plan?.finalReviewQuestions}問</p></>}{preview.missing.length > 0 && <p className="alert">未登録番号：{preview.missing.join("、")}</p>}{preview.words.length > 0 && !preview.missing.length && <button disabled={busy}>{mode === "quiz-only" ? "4択トレーニングを開始" : "学習を開始する"}</button>}</div>}
    </form> : <div className="study-preview">
      {allWeakWords.length > 0 && <details className="study-weak-list"><summary>苦手単語一覧（{allWeakWords.length}語）</summary><ol>{allWeakWords.map((word) => { const stat = weakStatsByNumber.get(word.number); return <li key={word.number}>#{word.number} <strong>{word.word}</strong>{word.kana ? ` · ${word.kana}` : ""} — {word.answers.join("、")}{stat && <span className="muted">（誤答 {stat.error_count}回：紙 {stat.paper_count}回・6択 {stat.six_choice_count}回／最終記録日 {stat.last_error_date ?? "記録なし"}）</span>}</li>; })}</ol></details>}
      <label>単語帳番号の範囲（空欄なら全苦手単語）<input value={range} onChange={(event) => { setRange(event.target.value); setPreview(null); }} placeholder="例：1-100 または 1-100, 301-350" /></label>
      <label>1セットの出題数<select value={pace} onChange={(event) => { const value = Number(event.target.value) as 5 | 10; setPace(value); try { localStorage.setItem("ryo-weak-batch-size", String(value)); } catch { /* Session stores this setting. */ } }}><option value={5}>5問ずつ</option><option value={10}>10問ずつ</option></select></label>
      <button type="button" className="secondary" disabled={busy} onClick={() => void fetchPreview("weak", range)}>対象を確認</button>
      {preview && <><h3>苦手単語の確認</h3><p>対象 {preview.words.length}語 · {ranges(preview.words.map((word) => word.number))}</p><p>{preview.words.length ? `${Math.ceil(preview.words.length / pace)}セット · 1セット${pace}問まで` : "この範囲に苦手単語はありません。"}</p>{preview.words.length > 0 && !preview.missing.length && <button disabled={busy} onClick={() => void start()}>苦手復習を開始する</button>}</>}
    </div>}
    {busy && <p role="status">準備しています…</p>}
  </section>;
}
