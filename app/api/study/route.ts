import type { NextRequest } from "next/server";
import { z } from "zod";
import { todayJst, type Assignment, type Entry } from "../../../lib/quiz";
import { failure, identity, json, RequestError } from "../../../lib/supabase";

const uuid = z.uuid();

export async function GET(request: NextRequest) {
  try {
    const viewer = await identity();
    if (viewer.role !== "learner") throw new RequestError("学習者アカウントでログインしてください。", 403);
    const id = request.nextUrl.searchParams.get("assignment");
    if (!id || !uuid.safeParse(id).success) throw new RequestError("テスト範囲を確認できません。", 400);

    const { data: assignmentData, error: assignmentError } = await viewer.db
      .from("assignments").select("*").eq("id", id).maybeSingle();
    if (assignmentError) throw new RequestError("テスト範囲を読み込めませんでした。", 503);
    const assignment = assignmentData as Assignment | null;
    if (!assignment || assignment.withdrawn || assignment.date > todayJst()) {
      throw new RequestError("この範囲はまだ学習できません。", 404);
    }

    const { data, error } = await viewer.db.from("entries").select("number,page,word,kana,answers")
      .order("number").limit(2020);
    if (error) throw new RequestError("単語データを読み込めませんでした。", 503);
    const selected = new Set(assignment.numbers);
    const entries = (data as Entry[]).filter((entry) => selected.has(entry.number)).map(({ number, page, word, kana, answers }) => ({
      number, page, word, kana, answers,
    }));
    if (entries.length !== assignment.numbers.length) throw new RequestError("範囲内に未登録の単語があります。", 409);

    return json({ assignment: { id: assignment.id, date: assignment.date, numbers: assignment.numbers }, entries });
  } catch (error) {
    return failure(error);
  }
}
