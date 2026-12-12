import { mkdir, writeFile } from "node:fs/promises";

const adjectives = [
  ["new", "ニュー", "新しい"], ["old", "オールド", "古い"], ["large", "ラージ", "大きい"],
  ["small", "スモール", "小さい"], ["light", "ライト", "軽い"], ["heavy", "ヘビー", "重い"],
  ["red", "レッド", "赤い"], ["blue", "ブルー", "青い"], ["green", "グリーン", "緑色の"],
  ["expensive", "イクスペンシヴ", "高価な"], ["cheap", "チープ", "安価な"],
  ["damaged", "ダメジド", "傷んだ"], ["clean", "クリーン", "清潔な"],
  ["unusual", "アンユージュアル", "珍しい"], ["useful", "ユースフル", "役に立つ"],
];
const nouns = [
  ["bag", "バッグ", "かばん", "カバン"], ["notebook", "ノートブック", "ノート"],
  ["cup", "カップ", "カップ"], ["chair", "チェア", "いす", "椅子"], ["blanket", "ブランケット", "毛布"],
  ["shelf", "シェルフ", "棚", "たな"], ["basket", "バスケット", "かご", "籠"],
  ["jacket", "ジャケット", "上着", "ジャケット"], ["box", "ボックス", "箱", "はこ"],
  ["bottle", "ボトル", "ボトル", "びん"],
];
const numbers = [...Array.from({ length: 100 }, (_, i) => 101 + i), ...Array.from({ length: 50 }, (_, i) => 451 + i)];
const entries = adjectives.flatMap(([adj, adjKana, meaning]) => nouns.map(([noun, nounKana, translation, alias]) => {
  const word = `${adj} ${noun}`;
  const article = adj !== "useful" && /^[aeiou]/.test(adj) ? "an" : "a";
  return { word, kana: `${adjKana} ${nounKana}`, answers: [`${meaning}${translation}`],
    aliases: alias ? [`${meaning}${alias}`] : [], example: `She picked ${article} ${word} for the show.`,
    target: word, explanation: `${adj}は「${meaning}」、${noun}は「${translation}」です。` };
})).map((entry, index) => ({ number: numbers[index], ...entry }));

const directory = new URL("../private/", import.meta.url);
await mkdir(directory, { recursive: true });
await writeFile(new URL("sample-150.json", directory), JSON.stringify(entries, null, 2), "utf8");
console.log("自作の練習教材150件を private/sample-150.json に生成しました。教材の番号対応を再現するデータではありません。");
