/**
 * A Discord account's Facebook, for teammates to reach each other (ช่องทางติดต่อเพื่อนร่วมทีม).
 * The athlete enters it once (website /me or Discord /facebook). Someone who gave their Facebook when
 * signing up as a "เล่นเก่งปากเก่ง" substitute sees that one filled in, but it was given for the
 * organizers only, so teammates see it only once the athlete saves it here (their consent).
 * It is shown only to teammates of the same tournament team, and to organizers. Never on public pages.
 * The athlete can hide it from teammates.
 */
import { z } from "zod";
import { prisma } from "./db.js";
import { fail, notFound } from "./errors.js";
import { FACEBOOK_ASK_KEY, competitionLink, notify, safely } from "./notifications.js";

const FACEBOOK_HOSTS = /^(?:[a-z0-9-]+\.)*(?:facebook\.com|fb\.com|fb\.me|m\.me)$/i;

/** The value as a safe https Facebook link, or null when it is a plain name or anything else. */
export function facebookUrl(value: string | null | undefined): string | null {
  const v = value?.trim();
  if (!v || /\s/.test(v)) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || !FACEBOOK_HOSTS.test(url.hostname)) return null;
    if (url.username || url.password || url.port) return null;
    url.protocol = "https:";
    return url.toString();
  } catch {
    return null;
  }
}

export const contactInput = z.object({
  /** A Facebook profile link; empty removes it. */
  facebook: z
    .string()
    .trim()
    .max(300)
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      if (!v) return null;
      const url = facebookUrl(v);
      if (!url) {
        ctx.addIssue({ code: "custom", message: "ใส่ลิงก์โปรไฟล์ Facebook (https://www.facebook.com/…)" });
        return z.NEVER;
      }
      return url;
    }),
  hideFacebook: z.boolean().optional(),
  /** A phone number; empty removes it. Kept as digits (0XXXXXXXXX). */
  phone: z
    .string()
    .trim()
    .max(30)
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      if (!v) return null;
      const phone = phoneNumber(v);
      if (!phone) {
        ctx.addIssue({ code: "custom", message: "ใส่เบอร์โทร 9–10 หลัก เช่น 0812345678" });
        return z.NEVER;
      }
      return phone;
    }),
});

/** A Thai phone number as 0XXXXXXXX(X), from "081-234-5678", "+66 81 234 5678" and the like; null otherwise. */
export function phoneNumber(value: string | null | undefined): string | null {
  const v = value?.trim();
  if (!v || !/^[+\d][\d\s().-]*$/.test(v)) return null;
  let digits = v.replace(/\D/g, "");
  if (v.startsWith("+")) {
    if (!digits.startsWith("66")) return null;
    digits = `0${digits.slice(2)}`;
  } else if (digits.startsWith("66") && digits.length === 11) digits = `0${digits.slice(2)}`;
  return /^0\d{8,9}$/.test(digits) ? digits : null;
}

export interface Contact {
  facebook: string | null;
  facebookUrl: string | null;
  hideFacebook: boolean;
  /** own: entered by the athlete; reserve: taken from the substitute sign-up; null: none. */
  source: "own" | "reserve" | null;
  /** Only for the member and organizers; always null for teammates. */
  phone: string | null;
  /** The member saved a way to reach them (their own Facebook link or a phone): what the site asks for when required. */
  reachable: boolean;
}

/** The Facebook each account gave as a substitute, newest first: the starting value before they enter their own. */
async function reserveFacebook(ids: string[]) {
  const rows = await prisma.reservePlayer.findMany({
    where: { discordId: { in: ids }, facebook: { not: null } },
    select: { discordId: true, facebook: true },
    orderBy: { updatedAt: "desc" },
  });
  const out = new Map<string, string>();
  for (const r of rows) if (r.discordId && r.facebook?.trim() && !out.has(r.discordId)) out.set(r.discordId, r.facebook.trim());
  return out;
}

/** Contacts of many accounts at once. forTeammates leaves out the ones the athlete hid. */
export async function contactsOf(ids: string[], forTeammates: boolean) {
  const unique = [...new Set(ids.filter(Boolean))];
  const out = new Map<string, Contact>();
  if (!unique.length) return out;
  const [own, reserve] = await Promise.all([prisma.memberContact.findMany({ where: { discordId: { in: unique } } }), reserveFacebook(unique)]);
  const byId = new Map(own.map((c) => [c.discordId, c]));
  for (const id of unique) {
    const c = byId.get(id);
    const hidden = c?.hideFacebook ?? false;
    // A row with no Facebook means the athlete removed it: the old substitute value is not used again.
    const facebook = c ? c.facebook : (reserve.get(id) ?? null);
    const source = c ? (c.facebook ? "own" : null) : facebook ? "reserve" : null;
    // Teammates see only what the athlete saved for them and did not hide.
    const phone = c?.phone ?? null;
    const reachable = Boolean((source === "own" && facebook) || phone);
    if (forTeammates) {
      if (hidden || source !== "own") out.set(id, { facebook: null, facebookUrl: null, hideFacebook: hidden, source: null, phone: null, reachable });
      else out.set(id, { facebook, facebookUrl: facebookUrl(facebook), hideFacebook: hidden, source, phone: null, reachable });
      continue;
    }
    out.set(id, { facebook, facebookUrl: facebookUrl(facebook), hideFacebook: hidden, source, phone, reachable });
  }
  return out;
}

export async function myContact(discordId: string): Promise<Contact> {
  return (await contactsOf([discordId], false)).get(discordId)!;
}

export async function saveContact(discordId: string, body: unknown): Promise<Contact> {
  const parsed = contactInput.safeParse(body ?? {});
  if (!parsed.success) throw fail(400, "Validation failed", parsed.error.issues[0]?.message || "ข้อมูลไม่ถูกต้อง", { field: String(parsed.error.issues[0]?.path[0] ?? "") });
  const input = parsed.data;
  const current = await prisma.memberContact.findUnique({ where: { discordId } });
  // Leaving facebook out keeps what is there (also the substitute value, which becomes the athlete's own).
  const facebook = input.facebook !== undefined ? input.facebook : current ? current.facebook : facebookUrl((await reserveFacebook([discordId])).get(discordId));
  const hideFacebook = input.hideFacebook ?? current?.hideFacebook ?? false;
  const phone = input.phone !== undefined ? input.phone : (current?.phone ?? null);
  await prisma.memberContact.upsert({ where: { discordId }, create: { discordId, facebook, hideFacebook, phone }, update: { facebook, hideFacebook, phone } });
  await safely("facebook alerts", () => facebookAlerts(discordId, facebook, hideFacebook));
  return myContact(discordId);
}

/**
 * Website alerts that follow a saved Facebook: the "add your Facebook" ask goes once there is a link, and
 * teammates in each team still playing are told once that this athlete added theirs (it opens their team
 * card, which shows the link only while it is visible). Hiding or removing it takes those alerts back.
 */
async function facebookAlerts(discordId: string, facebook: string | null, hidden: boolean) {
  if (facebook) await prisma.notification.deleteMany({ where: { discordId, dedupeKey: FACEBOOK_ASK_KEY } });
  const prefix = `fb-added:${discordId}:`;
  if (!facebook || hidden) {
    await prisma.notification.deleteMany({ where: { kind: "FACEBOOK_ADDED", dedupeKey: { startsWith: prefix } } });
    return;
  }
  for (const t of await myTeams(discordId)) {
    const me = t.members.find((m) => m.isMe);
    const others = t.members.filter((m) => !m.isMe && m.discordId).map((m) => m.discordId!);
    if (!others.length) continue;
    await notify(prisma, others, {
      kind: "FACEBOOK_ADDED",
      tournamentId: t.tournament.id,
      title: `${me?.name ?? "เพื่อนร่วมทีม"} ใส่ Facebook แล้ว`,
      body: `${t.team.name} · ${t.tournament.name} · กดเพื่อทักทาง Facebook`,
      link: competitionLink(t.tournament.id, t.tournament.gameId),
      dedupeKey: `${prefix}${t.tournament.id}`,
    });
  }
}

function parseIds(json: string | null | undefined): string[] {
  try {
    const v = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * The caller's team in one tournament, with each teammate's Facebook. Only someone on that team gets it:
 * a player on the roster, or, in a team tournament, the captain and the extra room members.
 */
export async function teammates(discordId: string, tournamentId: string) {
  const tournament = await prisma.tournament.findUnique({ where: { id: tournamentId }, select: { id: true, name: true, entryMode: true, gameId: true } });
  if (!tournament) throw notFound("Tournament");
  const entries = await prisma.tournamentEntry.findMany({
    where: { tournamentId },
    select: {
      captainDiscordId: true,
      memberDiscordIds: true,
      team: { select: { id: true, name: true } },
      roster: { orderBy: { order: "asc" }, select: { discordId: true, player: { select: { id: true, name: true, discordId: true } } } },
    },
  });
  const solo = tournament.entryMode === "SOLO";
  const entry = entries.find((e) =>
    e.roster.some((r) => (r.discordId ?? r.player.discordId) === discordId) ||
    (!solo && (e.captainDiscordId === discordId || parseIds(e.memberDiscordIds).includes(discordId))),
  );
  if (!entry) throw fail(403, "Not on a team in this tournament", "คุณไม่ได้อยู่ในทีมของรายการนี้");
  return { tournament: tournament, team: entry.team, members: await withFacebook(entry.roster, discordId) };
}

/** Roster rows with the Facebook each teammate allows; isMe marks the caller. */
export async function withFacebook(roster: { discordId: string | null; player: { id: string; name: string; discordId: string | null } }[], me: string) {
  const ids = roster.map((r) => r.discordId ?? r.player.discordId).filter((x): x is string => Boolean(x));
  const contacts = await contactsOf(ids, true);
  return roster.map((r) => {
    const id = r.discordId ?? r.player.discordId;
    const c = id ? contacts.get(id) : undefined;
    return { playerId: r.player.id, name: r.player.name, discordId: id, isMe: id === me, facebook: c?.facebook ?? null, facebookUrl: c?.facebookUrl ?? null };
  });
}

/** Every tournament where the caller is on a team that is still playing or about to play, newest first (for Discord). */
export async function myTeams(discordId: string) {
  const entries = await prisma.tournamentEntry.findMany({
    where: {
      tournament: { status: { not: "COMPLETED" } },
      OR: [{ captainDiscordId: discordId }, { memberDiscordIds: { contains: discordId } }, { roster: { some: { OR: [{ discordId }, { player: { discordId } }] } } }],
    },
    select: { tournamentId: true, tournament: { select: { startDate: true } } },
    orderBy: { tournament: { startDate: "desc" } },
    take: 10,
  });
  const out = [];
  for (const e of entries) {
    try {
      out.push(await teammates(discordId, e.tournamentId));
    } catch {
      // A captain reference alone in a solo tournament is not a team.
    }
  }
  return out;
}

/** Organizers only: every team of a tournament with each player's Facebook, hidden ones too (marked). */
export async function tournamentContacts(tournamentId: string) {
  const entries = await prisma.tournamentEntry.findMany({
    where: { tournamentId },
    orderBy: [{ seed: "asc" }, { createdAt: "asc" }],
    select: { team: { select: { id: true, name: true } }, roster: { orderBy: { order: "asc" }, select: { discordId: true, player: { select: { id: true, name: true, discordId: true } } } } },
  });
  const ids = entries.flatMap((e) => e.roster.map((r) => r.discordId ?? r.player.discordId)).filter((x): x is string => Boolean(x));
  const contacts = await contactsOf(ids, false);
  return entries.map((e) => ({
    team: e.team,
    members: e.roster.map((r) => {
      const id = r.discordId ?? r.player.discordId;
      const c = id ? contacts.get(id) : undefined;
      return { playerId: r.player.id, name: r.player.name, discordId: id, facebook: c?.facebook ?? null, facebookUrl: c?.facebookUrl ?? null, hideFacebook: c?.hideFacebook ?? false, phone: c?.phone ?? null };
    }),
  }));
}
