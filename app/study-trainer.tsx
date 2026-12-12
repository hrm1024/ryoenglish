"use client";

import { useEffect, useState } from "react";
import type { Assignment } from "../lib/quiz";

type StudyEntry = { number: number; page?: number | null; word: string; kana: string; answers: string[] };
type StudyData = { assignment: Assignment; entries: StudyEntry[] };
type BatchSize = 5 | 10;

export function StudyTrainer({ assignment, onClose }: { assignment: Assignment; onClose: () => void }) {
  const [entries, setEntries] = useState<StudyEntry[]>([]);
  const [size, setSize] = useState<BatchSize>(5);
  const [batch, setBatch] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/study?assignment=${encodeURIComponent(assignment.id)}`, { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error ?? "単語を読み込めませんでした。");
        return body as StudyData;
      })
      .then((data) => { if (!cancelled) setEntries(data.entries); })
      .catch((issue: Error) => { if (!cancelled) setError(issue.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [assignment.id]);

  function changeSize(value: BatchSize) {
    setSize(value);
    setBatch(0);
  }

  const start = batch * size;
  const current = entries.slice(start, start + size);
  const totalBatches = Math.ceil(entries.length / size);
  const lastBatch = entries.length > 0 && batch === totalBatches - 1;

  return <section className="card study-trainer">
    <div className="test-head">
      <div>
        <h2>単語トレーニング（暗記）</h2>
        <p className="muted">意味を思い出してから「意味を見る」を開き、次の語群へ進みます。</p>
      </div>
      <button className="quiet" onClick={onClose}>ホームに戻る</button>
    </div>

    <label className="study-pace">進むペース
      <select value={size} onChange={(event) => changeSize(Number(event.target.value) as BatchSize)}>
        <option value={5}>5語ずつ</option>
        <option value={10}>10語ずつ</option>
      </select>
    </label>

    {loading && <p role="status">単語を読み込んでいます…</p>}
    {error && <p className="alert" role="alert">{error}</p>}
    {!loading && !error && <>
      <p className="study-progress">{entries.length}語中 {Math.min(start + 1, entries.length)}〜{Math.min(start + current.length, entries.length)}語 · 語群 {batch + 1} / {totalBatches}</p>
      <progress max={entries.length} value={Math.min(start + current.length, entries.length)} />
      <div className="study-words">
        {current.map((entry) => <article className="study-word" key={entry.number}>
          <div>
            <span className="muted">#{entry.number}{entry.page ? ` · p.${entry.page}` : ""}</span>
            <h3>{entry.word}</h3>
            {entry.kana && <p className="kana">{entry.kana}</p>}
          </div>
          <details>
            <summary>意味を見る</summary>
            <p>{entry.answers.join("、")}</p>
          </details>
        </article>)}
      </div>
      <p className="muted">この暗記トレーニングは受験履歴や採点には記録されません。</p>
      <div className="row study-navigation">
        <button className="secondary" disabled={batch === 0} onClick={() => setBatch((value) => value - 1)}>前の語群</button>
        {lastBatch
          ? <button onClick={() => setBatch(0)}>最初から見る</button>
          : <button onClick={() => setBatch((value) => value + 1)}>次の語群</button>}
      </div>
    </>}
  </section>;
}
