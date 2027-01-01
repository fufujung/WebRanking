import "server-only";
import { readCookie, safeEqual, sign } from "./adminCookie";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

const COOKIE = "tr_admin";
const MAX_AGE = 60 * 60 * 24 * 7;

export function passwordMatches(input: string) {
  const expected = process.env.ADMIN_PASSWORD;
  return Boolean(expected) && safeEqual(sign(input.trim()), sign(expected!.trim()));
}

/** Who is logged in to the back office: Bank himself, or one of his helpers (ผู้ช่วย). */
export type AdminUser = { owner: true } | { owner: false; id: string; name: string; username: string };

type StaffSession = { id: string; name: string; username: string; active: boolean; sessionVersion: number };

/**
 * The cookie is "<expires>.<who>.<signature>", where who is "owner" or "s_<helperId>_<version>".
 * Bank's logins from before helpers existed ("<expires>.<signature>") still count as Bank's.
 */
export async function startSession(who: { staffId: string; version: number } | null = null) {
  const expires = String(Date.now() + MAX_AGE * 1000);
  const tag = who ? `s_${who.staffId}_${who.version}` : "owner";
  const payload = `${expires}.${tag}`;
  (await cookies()).set(COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true,
    sameSite: "lax",
    // Set COOKIE_SECURE=false only if the site is served over plain http (not recommended).
    secure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === "true" : process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export async function endSession() {
  (await cookies()).delete(COOKIE);
}

/**
 * A helper's login is checked against the API (turned off or given a new password = logged out),
 * remembered for a few seconds so one page's many checks cost one call.
 */
const STAFF_CHECK_MS = 5_000;
const staffChecks = new Map<string, { at: number; session: StaffSession | null }>();

async function staffSession(id: string): Promise<StaffSession | null> {
  const hit = staffChecks.get(id);
  if (hit && Date.now() - hit.at < STAFF_CHECK_MS) return hit.session;
  // Loaded lazily: lib/api asks this module who is logged in.
  const { apiOrNull } = await import("./api");
  const session = await apiOrNull<StaffSession>(`/staff/${encodeURIComponent(id)}/session`).catch(() => null);
  staffChecks.set(id, { at: Date.now(), session });
  if (staffChecks.size > 500) staffChecks.clear();
  return session;
}

/** Forget a helper's cached check (after Bank turns them off or resets their password). */
export function forgetStaffCheck(id: string) {
  staffChecks.delete(id);
}

export async function currentAdmin(): Promise<AdminUser | null> {
  const found = readCookie((await cookies()).get(COOKIE)?.value);
  if (!found) return null;
  if (found.owner) return { owner: true };
  const s = await staffSession(found.staffId);
  if (!s || !s.active || s.sessionVersion !== found.version) return null;
  return { owner: false, id: s.id, name: s.name, username: s.username };
}

export async function isAdmin() {
  return Boolean(await currentAdmin());
}

/** The helper id to send with API writes, or null when Bank (or nobody) is logged in. */
export async function staffIdForApi(): Promise<string | null> {
  const found = readCookie((await cookies()).get(COOKIE)?.value);
  return found && !found.owner ? found.staffId : null;
}

/**
 * Secret address of the login page, e.g. ADMIN_PATH=bank-7f3a9c opens it at /bank-7f3a9c.
 * When it is set, /admin/login and every admin page answer "not found" to anyone not logged in,
 * so visitors can't tell the back office exists. Unset = the login page stays at /admin/login.
 */
export function adminPath() {
  const p = process.env.ADMIN_PATH?.trim().replace(/^\/+|\/+$/g, "");
  return p && /^[A-Za-z0-9_-]+$/.test(p) ? p : null;
}

/** Use at the top of every admin page and server action. */
export async function requireAdmin(): Promise<AdminUser> {
  const who = await currentAdmin();
  if (who) return who;
  if (adminPath()) notFound();
  redirect("/admin/login");
}

/** Bank's own parts (ads, API keys, settings, games, trash, helpers): helpers get "not found". */
export async function requireOwner() {
  const who = await requireAdmin();
  if (!who.owner) notFound();
}
