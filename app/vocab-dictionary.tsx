"use client";

import { useEffect, useMemo, useState } from "react";

type Word = {
  number: number;
  page?: number | null;
  word: string;
  kana: string;
  answers: string[];
  example: string;
  example_translation: string;
  example_translation_targets: string[];
  contextual_meaning: string;
};

const pageSize = 50;
const rangeSeparator = /[-〜～–]/u;

function parseNumberRanges(value: string) {
  const input = value.trim();
  if (!input) return { ranges: [] as Array<[number, number]>, error: "" };
  const ranges: Array<[number, number]> = [];
  for (const part of input.split(/[、,]/u).map((item) => item.trim())) {
    const pieces = part.split(rangeSeparator).map((item) => item.trim());
    if (pieces.length !== 2 || pieces.some((item) => !/^\d+$/u.test(item))) {
      return { ranges: [] as Array<[number, number]>, error: "範囲は「1-100, 301-500」の形式で入力してください。" };
    }
    const [start, end] = pieces.map(Number);
    if (start < 1 || end > 2020 || start > end) {
      return { ranges: [] as Array<[number, number]>, error: "番号は1〜2020の範囲で、開始番号から終了番号の順に入力してください。" };
    }
    ranges.push([start, end]);
  }
  return { ranges, error: "" };
}

function targetForm(word: string, sentence: string) {
  const forms = [word, `${word}s`, `${word}es`, `${word}ed`, `${word}ing`, `${word}d`];
  for (const form of forms.sort((a, b) => b.length - a.length)) {
    const match = sentence.match(new RegExp(`\\b${form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"));
    if (match) return match[0];
  }
  return "";
}

function emphasized(text: string, target: string | string[]) {
  const targets = [...new Set((Array.isArray(target) ? target : [target]).map((value) => value.trim()).filter(Boolean))];
  const lowerText = text.toLocaleLowerCase();
  const ranges: Array<{ start: number; end: number }> = [];
  for (const value of targets) {
    const needle = value.toLocaleLowerCase();
    let from = 0;
    while (needle && from < text.length) {
      const start = lowerText.indexOf(needle, from);
      if (start < 0) break;
      ranges.push({ start, end: start + value.length });
      from = start + value.length;
    }
  }
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = ranges.reduce<Array<{ start: number; end: number }>>((result, range) => {
    const previous = result.at(-1);
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else result.push({ ...range });
    return result;
  }, []);
  if (!merged.length) return text;
  return <>{merged.map((range, index) => <span key={`${range.start}-${range.end}`}>
    {index === 0 ? text.slice(0, range.start) : text.slice(merged[index - 1].end, range.start)}
    <mark>{text.slice(range.start, range.end)}</mark>
    {index === merged.length - 1 ? text.slice(range.end) : null}
  </span>)}</>;
}

export function VocabDictionary({ onClose }: { onClose: () => void }) {
  const [words, setWords] = useState<Word[]>([]);
  const [query, setQuery] = useState("");
  const [numberRange, setNumberRange] = useState("");
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void fetch("/api/learning?source=range&range=1-2020", { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "単語一覧を読み込めませんでした。");
        if (active) setWords(data.words as Word[]);
      })
      .catch((issue: Error) => { if (active) setError(issue.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const parsedRange = parseNumberRanges(numberRange);
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return words.filter((word) => {
      const matchesRange = !parsedRange.error && (!parsedRange.ranges.length || parsedRange.ranges.some(([start, end]) => word.number >= start && word.number <= end));
      const matchesQuery = !needle || `${word.number} ${word.word} ${word.kana} ${word.answers.join(" ")} ${word.example} ${word.example_translation}`.toLocaleLowerCase().includes(needle);
      return matchesRange && matchesQuery;
    });
  }, [parsedRange.ranges, query, words]);
  const pageCount = Math.ceil(filtered.length / pageSize);
  const visible = filtered.slice(page * pageSize, (page + 1) * pageSize);

  return <section className="card dictionary">
    <div className="test-head"><h2>単語一覧</h2><button className="quiet" onClick={onClose}>ホームに戻る</button></div>
    <label>番号・英単語・意味で検索<input value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} placeholder="例：101、qualify、資格" /></label>
    <label>単語番号の範囲で絞り込み<input value={numberRange} onChange={(event) => { setNumberRange(event.target.value); setPage(0); }} placeholder="例：1-100, 301-500" aria-describedby="dictionary-range-hint dictionary-range-error" /></label>
    <p className="muted" id="dictionary-range-hint">複数の範囲はカンマで区切ってください。空欄なら全単語を表示します。</p>
    {parsedRange.error && <p className="alert" id="dictionary-range-error" role="alert">{parsedRange.error}</p>}
    {error && <p className="alert" role="alert">{error}</p>}
    {!loading && !error && <>
      <p className="muted">{filtered.length ? `${page * pageSize + 1}〜${Math.min((page + 1) * pageSize, filtered.length)} / ${filtered.length}語` : "該当する単語がありません。"}</p>
      <div className="dictionary-list">{visible.map((item) => {
        const target = targetForm(item.word, item.example);
        return <article className="study-word" key={item.number}>
          <span className="muted">単語帳 #{item.number}{item.page ? ` · p.${item.page}` : ""}</span>
          <h3>{item.word}</h3>
          {item.kana && <p className="kana">{item.kana}</p>}
          <button type="button" className="secondary study-audio" onClick={() => {
            if (!("speechSynthesis" in window)) return;
            window.speechSynthesis.cancel(); const speech = new SpeechSynthesisUtterance(item.word); speech.lang = "en-US"; window.speechSynthesis.speak(speech);
          }}>🔊 発音を聞く</button>
          <dl className="study-details">
            <dt>日本語の意味</dt><dd>{item.answers.join("、")}</dd>
            <dt>原本の例文</dt><dd>{item.example ? emphasized(item.example, target) : <span className="muted">未登録</span>}</dd>
            <dt>例文の日本語訳</dt><dd>{item.example_translation ? emphasized(item.example_translation, item.example_translation_targets) : <span className="muted">未登録</span>}</dd>
          </dl>
        </article>;
      })}</div>
      {pageCount > 1 && <nav className="dictionary-pages" aria-label="単語一覧ページ">
        <button className="secondary" disabled={page === 0} onClick={() => setPage((value) => value - 1)}>前へ</button>
        <span>{page + 1} / {pageCount}</span>
        <button className="secondary" disabled={page + 1 >= pageCount} onClick={() => setPage((value) => value + 1)}>次へ</button>
      </nav>}
    </>}
    {loading && <p role="status">読み込み中…</p>}
  </section>;
}
