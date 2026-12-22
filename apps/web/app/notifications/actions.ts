"use server";

import { api } from "@/lib/api";
import { explain } from "@/lib/explain";
import { getMember } from "@/lib/member";
import { redirect } from "next/navigation";
import type { MatchAlerts } from "@/lib/types";

/** The signed-in member's match alerts. The Discord id comes from the session, never from the browser. */
export async function getMatchAlerts(): Promise<MatchAlerts | { error: string }> {
  const m = await getMember();
  if (!m) return { error: "เข้าสู่ระบบด้วย Discord ก่อน" };
  try {
    return await api<MatchAlerts>(`/members/${m.id}/notifications`);
  } catch (e) {
    return { error: explain(e) };
  }
}

/** How many match alerts are unread, for the bell; 0 for visitors or when the API can't be reached. */
export async function getUnreadAlertCount(): Promise<number> {
  const m = await getMember();
  if (!m) return 0;
  try {
    return (await api<{ unread: number }>(`/members/${m.id}/notifications/unread`)).unread;
  } catch {
    return 0;
  }
}

/** Marks some (or, with no ids, all) of the member's own alerts read. */
export async function markAlertsRead(ids?: string[]): Promise<{ unread: number } | { error: string }> {
  const m = await getMember();
  if (!m) return { error: "เข้าสู่ระบบด้วย Discord ก่อน" };
  const list = Array.isArray(ids) ? ids.filter((x) => typeof x === "string").slice(0, 100) : undefined;
  try {
    const r = await api<{ unread: number }>(`/members/${m.id}/notifications/read`, { method: "POST", json: list ? { ids: list } : {} });
    return { unread: r.unread };
  } catch (e) {
    return { error: explain(e) };
  }
}

/** Read the current member's draw alert before leaving, so the bell is correct on /me. */
export async function openCompetitionAlert(form: FormData) {
  const id = String(form.get("id") ?? "");
  const alerts = await getMatchAlerts();
  const alert = "data" in alerts ? alerts.data.find((a) => a.id === id && (a.kind === "TEAM_DRAWN" || a.kind === "RESERVE" || a.kind === "FACEBOOK_ADDED")) : undefined;
  if (!alert?.link?.startsWith("/me?")) redirect("/notifications");
  const result = await markAlertsRead([id]);
  if ("error" in result) redirect("/notifications");
  redirect(alert.link);
}
