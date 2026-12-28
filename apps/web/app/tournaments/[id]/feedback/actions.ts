"use server";

import { createHmac } from "node:crypto";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { api } from "@/lib/api";
import { explain } from "@/lib/explain";
import { getMember } from "@/lib/member";

export type FeedbackState = { error?: string; ok?: string } | undefined;

const text = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v.trim() : "";
};

/** Who a visitor without a login is, for the per-address limit only: a keyed hash, never the address itself. */
async function visitorKey() {
  const h = await headers();
  const ip = h.get("cf-connecting-ip")?.trim() || h.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const ua = (h.get("user-agent") ?? "").slice(0, 200);
  return createHmac("sha256", `feedback:${process.env.SESSION_SECRET ?? "dev"}`).update(`${ip}|${ua}`).digest("base64url").slice(0, 32);
}

/** Sends the feedback form. A Discord member's answer replaces their earlier one. */
export async function sendFeedback(tournamentId: string, _: FeedbackState, form: FormData): Promise<FeedbackState> {
  const role = text(form, "role");
  if (role !== "PLAYER" && role !== "VIEWER") return { error: "เลือกก่อนว่าเป็นนักกีฬาหรือคนดู" };
  const overall = Number(text(form, "overall"));
  if (!overall) return { error: "ให้คะแนนภาพรวมก่อน (1–5 ดาว)" };
  const ratings: Record<string, number> = {};
  for (const [k, v] of form.entries()) {
    if (k.startsWith("r_") && typeof v === "string" && v) ratings[k.slice(2)] = Number(v);
  }
  const m = await getMember();
  try {
    await api(`/tournaments/${encodeURIComponent(tournamentId)}/feedback`, {
      method: "POST",
      json: {
        role,
        overall,
        nextSeason: text(form, "nextSeason") || null,
        ratings,
        channels: form.getAll("channels").filter((c): c is string => typeof c === "string"),
        liked: text(form, "liked") || null,
        improve: text(form, "improve") || null,
        idea: text(form, "idea") || null,
        name: text(form, "name") || null,
        ...(m ? { discordId: m.id, discordName: m.name } : { visitor: await visitorKey() }),
        source: "WEB",
      },
    });
  } catch (e) {
    return { error: explain(e) };
  }
  revalidatePath(`/tournaments/${tournamentId}/feedback`);
  return { ok: m ? "ขอบคุณสำหรับฟีดแบ็ก! ส่งใหม่ได้ตลอด คำตอบล่าสุดจะแทนอันเดิม" : "ขอบคุณสำหรับฟีดแบ็ก! ทีมงานจะเอาไปปรับปรุงซีซั่นหน้า" };
}
