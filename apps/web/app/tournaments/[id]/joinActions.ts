"use server";

import { revalidatePath } from "next/cache";
import { api } from "@/lib/api";
import { getMember } from "@/lib/member";
import { explain } from "@/lib/explain";

/** values: what was typed, so a refused edit keeps it (React clears the form after an action). */
export type JoinState = { error?: string; ok?: string; left?: boolean; values?: { name: string; position: string; rank: string } } | undefined;

export async function joinTournament(id: string, solo: boolean, _: JoinState, form: FormData): Promise<JoinState> {
  const member = await getMember();
  if (!member) return { error: "เข้าสู่ระบบด้วย Discord ก่อนสมัคร" };
  try {
    if (solo && form.get("intent") === "leave") {
      await api(`/members/${member.id}/solo/${encodeURIComponent(id)}`, { method: "DELETE" });
      revalidatePath("/", "layout");
      return { left: true };
    }
    // Teammates reach each other on Facebook: every new sign-up gives the athlete's own link (saved for next time).
    const facebook = String(form.get("facebook") ?? "").trim();
    if (!facebook) return { error: "ใส่ลิงก์ Facebook ของคุณก่อนสมัคร" };
    // Organizers reach athletes by phone too: asked once, then the saved number is used (only organizers and the athlete see it).
    const phone = String(form.get("phone") ?? "").trim();
    const saved = await api<{ data: { phone: string | null } }>(`/members/${member.id}/contact`, { method: "PUT", json: { facebook, ...(phone ? { phone } : {}) } });
    if (!saved.data.phone) return { error: "ใส่เบอร์โทรของคุณก่อนสมัคร" };
    await api(`/members/${member.id}/${solo ? `solo/${encodeURIComponent(id)}` : `tournaments/${encodeURIComponent(id)}`}/join`, {
      method: "POST",
      json: {
        playerId: String(form.get("playerId") ?? ""),
        ...(form.has("playerIds") ? { playerIds: form.getAll("playerIds").map(String) } : {}),
        // Solo: the rank is picked again with a screenshot on every sign-up, never taken from an old one.
        ...(solo ? { rank: String(form.get("rank") ?? ""), rankProofUrl: String(form.get("rankProofUrl") ?? "") || undefined, ...(form.get("position") ? { position: String(form.get("position")) } : {}) } : {}),
      },
    });
  } catch (e) {
    revalidatePath(`/tournaments/${id}`);
    return { error: explain(e) };
  }
  revalidatePath("/", "layout");
  return { ok: "Join success / สมัครสำเร็จแล้ว" };
}

/** A solo player changes their own sign-up: in-game name, position and rank (until the organizer draws the teams). */
export async function editSoloSignup(id: string, _: JoinState, form: FormData): Promise<JoinState> {
  const member = await getMember();
  if (!member) return { error: "เข้าสู่ระบบด้วย Discord ก่อน" };
  const text = (k: string) => String(form.get(k) ?? "").trim();
  try {
    await api(`/members/${member.id}/solo/${encodeURIComponent(id)}`, {
      method: "POST",
      json: { playerId: text("playerId"), position: text("position"), rank: text("rank"), name: text("name") || undefined, rankProofUrl: text("rankProofUrl") || undefined },
    });
  } catch (e) {
    return { error: explain(e), values: { name: text("name"), position: text("position"), rank: text("rank") } };
  }
  revalidatePath("/", "layout");
  return { ok: "บันทึกการแก้ไขแล้ว" };
}
