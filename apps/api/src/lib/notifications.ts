/**
 * Website alerts about a player's matches (กระดิ่งแจ้งเตือนบนเว็บ). The API writes one row per Discord
 * account where the event happens: a new match time, the 10-minute reminder, the solo team draw, and
 * a match room ready (the bot reports that one, as it makes the rooms). Discord keeps its own messages;
 * these are only for the website. Read alerts are removed after 7 days.
 */
import type { BracketMatch, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./db.js";
import { fail } from "./errors.js";
import { writesHeld } from "./lifecycle.js";

type Db = Prisma.TransactionClient | typeof prisma;

export type NotificationKind = "MATCH_TIME" | "MATCH_REMINDER" | "TEAM_DRAWN" | "RESERVE" | "ROOM_READY" | "FACEBOOK_ASK" | "FACEBOOK_ADDED";

/** The one "add your Facebook" alert per account; it is removed when they save a link. */
export const FACEBOOK_ASK_KEY = "facebook:ask";
/** How often the poller looks for athletes who still have no Facebook link (a read; it writes only for new ones). */
export const FACEBOOK_ASK_EVERY_MS = 5 * 60_000;

export const REMIND_BEFORE_MS = 10 * 60_000;
export const KEEP_READ_MS = 7 * 24 * 60 * 60_000;

interface Alert {
  kind: NotificationKind;
  tournamentId: string;
  matchId?: string | null;
  title: string;
  body: string;
  link?: string | null;
  dedupeKey: string;
}

const fmt = new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const thaiWhen = (d: Date) => `${fmt.format(d)} น.`;

const tournamentLink = (id: string) => `/tournaments/${id}`;
export const competitionLink = (id: string, gameId: string | null) => `/me?${new URLSearchParams({ game: gameId ?? "unassigned", tournament: id })}#competition-${encodeURIComponent(id)}`;

function parseIds(json: string | null | undefined): string[] {
  try {
    const v = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** The Discord accounts of each team in a tournament: captain, roster and the extra members let into match rooms. */
export async function teamRecipients(db: Db, tournamentId: string, teamIds: string[]) {
  const entries = await db.tournamentEntry.findMany({
    where: { tournamentId, teamId: { in: teamIds } },
    select: { teamId: true, captainDiscordId: true, memberDiscordIds: true, roster: { select: { discordId: true } }, team: { select: { name: true } } },
  });
  const out = new Map<string, { name: string; ids: string[] }>();
  for (const e of entries) {
    const ids = new Set<string>();
    if (e.captainDiscordId) ids.add(e.captainDiscordId);
    for (const id of parseIds(e.memberDiscordIds)) ids.add(id);
    for (const r of e.roster) if (r.discordId) ids.add(r.discordId);
    out.set(e.teamId, { name: e.team.name, ids: [...ids] });
  }
  return out;
}

/** Saves one alert per account; an event already sent to that account is skipped. */
export async function notify(db: Db, discordIds: Iterable<string>, alert: Alert) {
  let made = 0;
  for (const discordId of new Set(discordIds)) {
    const data = { discordId, ...alert, matchId: alert.matchId ?? null, link: alert.link ?? null };
    const existing = await db.notification.findUnique({ where: { discordId_dedupeKey: { discordId, dedupeKey: alert.dedupeKey } }, select: { id: true } });
    if (existing) continue;
    await db.notification.create({ data });
    made++;
  }
  return made;
}

/** Alerts never stop the action they describe: a failure is logged and the action goes on. */
export async function safely(what: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    console.error(`Notification (${what}) failed:`, e instanceof Error ? e.message : e);
  }
}

/** The teams of these matches learn their (new) match time, or that it was cleared. */
export async function notifyMatchTimes(db: Db, tournamentId: string, rows: Pick<BracketMatch, "id" | "number" | "teamAId" | "teamBId" | "status" | "scheduledAt">[]) {
  const open = rows.filter((r) => r.status !== "DONE" && r.status !== "SKIPPED" && (r.teamAId || r.teamBId));
  if (!open.length) return 0;
  const t = await db.tournament.findUnique({ where: { id: tournamentId }, select: { name: true } });
  if (!t) return 0;
  const teams = await teamRecipients(db, tournamentId, open.flatMap((r) => [r.teamAId, r.teamBId]).filter((x): x is string => Boolean(x)));
  let made = 0;
  for (const r of open) {
    const a = r.teamAId ? teams.get(r.teamAId) : undefined;
    const b = r.teamBId ? teams.get(r.teamBId) : undefined;
    const pair = `${a?.name ?? "รอทีม"} พบ ${b?.name ?? "รอทีม"}`;
    made += await notify(db, [...(a?.ids ?? []), ...(b?.ids ?? [])], {
      kind: "MATCH_TIME",
      tournamentId,
      matchId: r.id,
      title: r.scheduledAt ? `เวลาแข่ง M${r.number}: ${thaiWhen(r.scheduledAt)}` : `ยกเลิกเวลาแข่ง M${r.number}`,
      body: r.scheduledAt ? `${t.name} · ${pair}` : `${t.name} · ${pair} · รอผู้จัดตั้งเวลาใหม่`,
      link: tournamentLink(tournamentId),
      dedupeKey: `time:${r.id}:${r.scheduledAt?.toISOString() ?? "none"}`,
    });
  }
  return made;
}

/** After a solo draw is confirmed: each player learns their team, and the reserves that they wait. */
export async function notifyDraw(db: Db, tournamentId: string) {
  const t = await db.tournament.findUnique({ where: { id: tournamentId }, select: { name: true, gameId: true, entryMode: true } });
  if (!t || t.entryMode !== "SOLO") return 0;
  const entries = await db.tournamentEntry.findMany({ where: { tournamentId }, select: { id: true, team: { select: { name: true } }, roster: { select: { playerId: true, discordId: true, player: { select: { discordId: true } } } } } });
  if (!entries.length) return 0; // Previewing a draw does not create entries or alerts.
  const assigned = new Set(entries.flatMap((e) => e.roster.map((r) => r.playerId)));
  const signups = await db.soloSignup.findMany({ where: { tournamentId }, select: { playerId: true, discordId: true, player: { select: { discordId: true } } } });
  const recipients = (rows: { discordId: string | null; player: { discordId: string | null } }[]) => [...new Set(rows.map((r) => r.discordId ?? r.player.discordId).filter((id): id is string => Boolean(id)))];
  const assignedAccounts = new Set(entries.flatMap((e) => recipients(e.roster)));
  const reserves = recipients(signups.filter((s) => !assigned.has(s.playerId))).filter((id) => !assignedAccounts.has(id));
  const link = competitionLink(tournamentId, t.gameId);
  // Remove superseded announcements on a re-draw, but preserve an unchanged reserve alert.
  await db.notification.deleteMany({ where: { tournamentId, kind: "TEAM_DRAWN", dedupeKey: { notIn: entries.map((e) => `draw:${e.id}`) } } });
  await db.notification.deleteMany({ where: { tournamentId, kind: "RESERVE", discordId: { notIn: reserves } } });
  let made = 0;
  for (const e of entries) {
    const ids = recipients(e.roster);
    const announcement: Alert = {
      kind: "TEAM_DRAWN",
      tournamentId,
      title: "ประกาศผลการจัดทีมแล้ว",
      body: `คุณได้รับการจัดให้อยู่ ${e.team.name} ในการแข่งขัน ${t.name} · หัวหน้าทีมตั้งชื่อทีมได้ก่อนแมตช์แรก`,
      link,
      dedupeKey: `draw:${e.id}`,
    };
    await db.notification.deleteMany({ where: { tournamentId, kind: "TEAM_DRAWN", dedupeKey: announcement.dedupeKey, discordId: { notIn: ids } } });
    // Refresh PR #68 alerts in place, retaining their read status and original timestamp.
    await db.notification.updateMany({ where: { tournamentId, kind: "TEAM_DRAWN", dedupeKey: announcement.dedupeKey }, data: { title: announcement.title, body: announcement.body, link } });
    made += await notify(db, ids, announcement);
  }
  made += await notify(db, reserves, {
    kind: "RESERVE",
    tournamentId,
    title: "สุ่มทีมแล้ว: คุณเป็นตัวสำรอง",
    body: `${t.name} · ผู้จัดจะติดต่อถ้ามีที่ว่าง`,
    link,
    // Reserves are the last to sign up, so a new draw of the same people keeps them reserves: told once.
    dedupeKey: `reserve:${tournamentId}`,
  });
  return made;
}

/** One-time backfill for active, already confirmed solo events. Never recreate pruned alerts every restart. */
export async function backfillSoloDrawAlerts() {
  const key = "solo-draw-profile-alerts-v1";
  if (await prisma.siteSetting.findUnique({ where: { key } })) return;
  const tournaments = await prisma.tournament.findMany({ where: { entryMode: "SOLO", status: { not: "COMPLETED" }, entries: { some: {} } }, select: { id: true } });
  for (const t of tournaments) await prisma.$transaction((tx) => notifyDraw(tx, t.id), { timeout: 15000 });
  await prisma.siteSetting.upsert({ where: { key }, create: { key, value: "done" }, update: { value: "done" } });
}

/** Reminds both teams of every live match that starts within the next 10 minutes, once per start time. */
export async function remindDueMatches(now = new Date()) {
  const rows = await prisma.bracketMatch.findMany({
    where: { status: "READY", scheduledAt: { gt: now, lte: new Date(now.getTime() + REMIND_BEFORE_MS) }, tournament: { bracketStatus: "LIVE" } },
    include: { tournament: { select: { name: true } } },
  });
  let made = 0;
  for (const r of rows) {
    const teams = await teamRecipients(prisma, r.tournamentId, [r.teamAId, r.teamBId].filter((x): x is string => Boolean(x)));
    const a = r.teamAId ? teams.get(r.teamAId) : undefined;
    const b = r.teamBId ? teams.get(r.teamBId) : undefined;
    made += await notify(prisma, [...(a?.ids ?? []), ...(b?.ids ?? [])], {
      kind: "MATCH_REMINDER",
      tournamentId: r.tournamentId,
      matchId: r.id,
      title: `อีกไม่ถึง 10 นาทีแข่ง M${r.number} (${thaiWhen(r.scheduledAt!)})`,
      body: `${r.tournament.name} · ${a?.name ?? "-"} พบ ${b?.name ?? "-"} · เข้าห้องแข่งใน Discord แล้วกดเช็คอิน`,
      link: tournamentLink(r.tournamentId),
      dedupeKey: `remind:${r.id}:${r.scheduledAt!.toISOString()}`,
    });
  }
  return made;
}

/**
 * Every athlete in a tournament that is not over, with no Facebook link of their own, is asked once to add it
 * (the alert opens /me#contact). The alert is kept when read (not pruned), so nobody is asked twice; saving a
 * link removes it. Only accounts not asked yet are written.
 */
export async function askForFacebook() {
  const active = { tournament: { status: { not: "COMPLETED" } } };
  const [entries, signups] = await Promise.all([
    prisma.tournamentEntry.findMany({ where: active, select: { captainDiscordId: true, memberDiscordIds: true, roster: { select: { discordId: true, player: { select: { discordId: true } } } } } }),
    prisma.soloSignup.findMany({ where: active, select: { discordId: true, player: { select: { discordId: true } } } }),
  ]);
  const ids = new Set<string>();
  for (const e of entries) {
    if (e.captainDiscordId) ids.add(e.captainDiscordId);
    for (const id of parseIds(e.memberDiscordIds)) ids.add(id);
    for (const r of e.roster) {
      const id = r.discordId ?? r.player.discordId;
      if (id) ids.add(id);
    }
  }
  for (const s of signups) {
    const id = s.discordId ?? s.player.discordId;
    if (id) ids.add(id);
  }
  if (!ids.size) return 0;
  const all = [...ids];
  const [linked, asked] = await Promise.all([
    prisma.memberContact.findMany({ where: { discordId: { in: all }, facebook: { not: null } }, select: { discordId: true } }),
    prisma.notification.findMany({ where: { discordId: { in: all }, dedupeKey: FACEBOOK_ASK_KEY }, select: { discordId: true } }),
  ]);
  const skip = new Set([...linked, ...asked].map((r) => r.discordId));
  const todo = all.filter((id) => !skip.has(id));
  if (!todo.length) return 0;
  const { count } = await prisma.notification.createMany({
    data: todo.map((discordId) => ({
      discordId,
      kind: "FACEBOOK_ASK",
      title: "ใส่ลิงก์ Facebook ให้เพื่อนร่วมทีมทักได้",
      body: "เห็นเฉพาะเพื่อนร่วมทีมกับผู้จัด · ใส่ครั้งเดียวใช้ได้ทุกรายการ",
      link: "/me#contact",
      dedupeKey: FACEBOOK_ASK_KEY,
    })),
  });
  return count;
}

/** Read alerts older than 7 days go (the Facebook ask stays until a link is saved). */
export async function pruneRead(now = new Date()) {
  const { count } = await prisma.notification.deleteMany({ where: { readAt: { lt: new Date(now.getTime() - KEEP_READ_MS) }, kind: { not: "FACEBOOK_ASK" } } });
  return count;
}

export function startNotificationPoller(everyMs = 30_000) {
  let busy = false;
  let askedAt = 0;
  const timer = setInterval(async () => {
    if (busy || writesHeld()) return;
    busy = true;
    try {
      await remindDueMatches();
      await pruneRead();
      if (Date.now() - askedAt >= FACEBOOK_ASK_EVERY_MS) {
        askedAt = Date.now();
        await askForFacebook();
      }
    } catch (error) {
      console.error("Match reminders failed:", error);
    } finally {
      busy = false;
    }
  }, everyMs);
  timer.unref();
  return timer;
}

// ---------- The bot reports a match room ----------

const roomInput = z.object({ url: z.string().url().regex(/^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/\d+\/\d+$/, "A Discord channel link").optional() });

export async function roomReady(tournamentId: string, matchRef: string, body: unknown) {
  const input = roomInput.parse(body ?? {});
  const byNumber = /^m?(\d+)$/i.exec(matchRef.trim());
  const row = await prisma.bracketMatch.findFirst({
    where: { tournamentId, OR: [{ id: matchRef }, { code: matchRef }, ...(byNumber ? [{ number: Number(byNumber[1]) }] : [])] },
    include: { tournament: { select: { name: true } } },
  });
  if (!row) throw fail(404, "Bracket match not found", "ไม่พบแมตช์นี้ในสาย");
  const teams = await teamRecipients(prisma, tournamentId, [row.teamAId, row.teamBId].filter((x): x is string => Boolean(x)));
  const a = row.teamAId ? teams.get(row.teamAId) : undefined;
  const b = row.teamBId ? teams.get(row.teamBId) : undefined;
  // A room made again for the same match (after a retry, or the old one was removed) is a new alert with
  // the new link; the alerts for the old room go, so nobody is sent to a deleted channel.
  const channel = input.url ? /\/(\d+)$/.exec(input.url)?.[1] : undefined;
  const dedupeKey = `room:${row.id}:${row.teamAId ?? "-"}:${row.teamBId ?? "-"}:${channel ?? "site"}`;
  await prisma.notification.deleteMany({ where: { matchId: row.id, kind: "ROOM_READY", dedupeKey: { not: dedupeKey } } });
  const sent = await notify(prisma, [...(a?.ids ?? []), ...(b?.ids ?? [])], {
    kind: "ROOM_READY",
    tournamentId,
    matchId: row.id,
    title: `ห้องแข่ง M${row.number} พร้อมแล้ว`,
    body: `${row.tournament.name} · ${a?.name ?? "-"} พบ ${b?.name ?? "-"}${row.scheduledAt ? ` · เริ่ม ${thaiWhen(row.scheduledAt)}` : ""}`,
    link: input.url ?? tournamentLink(tournamentId),
    dedupeKey,
  });
  return { sent };
}

// ---------- A member's own alerts ----------

export async function listFor(discordId: string) {
  const data = await prisma.notification.findMany({
    where: { discordId },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { id: true, kind: true, tournamentId: true, matchId: true, title: true, body: true, link: true, createdAt: true, readAt: true, tournament: { select: { gameId: true } } },
  });
  const unread = await prisma.notification.count({ where: { discordId, readAt: null } });
  return { data: data.map(({ tournament, ...a }) => ({ ...a, link: (a.kind === "TEAM_DRAWN" || a.kind === "RESERVE" || a.kind === "FACEBOOK_ADDED") && a.tournamentId && tournament ? competitionLink(a.tournamentId, tournament.gameId) : a.link })), unread };
}

export async function unreadCount(discordId: string) {
  return { unread: await prisma.notification.count({ where: { discordId, readAt: null } }) };
}

const readInput = z.object({ ids: z.array(z.string().min(1).max(40)).max(100).optional() });

/** Marks the given alerts (or all) of this account as read; another account's ids are ignored. */
export async function markRead(discordId: string, body: unknown) {
  const { ids } = readInput.parse(body ?? {});
  const { count } = await prisma.notification.updateMany({ where: { discordId, readAt: null, ...(ids ? { id: { in: ids } } : {}) }, data: { readAt: new Date() } });
  return { updated: count, ...(await unreadCount(discordId)) };
}
