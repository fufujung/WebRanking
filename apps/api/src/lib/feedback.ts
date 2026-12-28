/**
 * Feedback after a tournament (แบบฟอร์มฟีดแบ็ก): players and viewers score the event and say what to keep
 * and what to fix for the next season. The form opens by itself once the event is over and stays open until
 * the organizer closes it. The website and the bot send answers with the admin key, for a Discord member or
 * for a visitor without a login (then limited per address, which the website passes as an opaque hash).
 */
import { z } from "zod";
import { prisma } from "./db.js";
import { fail, notFound } from "./errors.js";
import { discordId } from "./members.js";
import { Limiter } from "./rateLimit.js";

/** Scores only players are asked for, then only viewers. Keys are stored; labels live on the website and in the bot. */
export const PLAYER_RATINGS = ["signup", "teamDraw", "schedule", "rooms", "results", "rules", "staff"] as const;
export const VIEWER_RATINGS = ["stream", "commentary", "followWeb", "predict", "schedule"] as const;
export const CHANNELS = ["YOUTUBE", "FACEBOOK", "TIKTOK", "DISCORD", "WEBSITE"] as const;
export const ROLES = ["PLAYER", "VIEWER"] as const;
export const NEXT_SEASON = ["YES", "MAYBE", "NO"] as const;

const score = z.coerce.number().int().min(1, "ให้คะแนน 1–5").max(5, "ให้คะแนน 1–5");
const longText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `เขียนได้ไม่เกิน ${max} ตัวอักษร`)
    .nullish()
    .transform((v) => v || null);

export const feedbackInput = z
  .object({
    role: z.enum(ROLES, { message: "เลือกว่าเป็นนักกีฬาหรือคนดู" }),
    overall: score,
    nextSeason: z.enum(NEXT_SEASON).nullish().transform((v) => v ?? null),
    ratings: z.record(z.string(), score.nullish()).default({}),
    channels: z.array(z.enum(CHANNELS)).max(CHANNELS.length).default([]),
    liked: longText(1000),
    improve: longText(1000),
    idea: longText(1000),
    name: longText(60),
    discordId: discordId.nullish(),
    discordName: z.string().trim().max(60).nullish(),
    /** Who a visitor without a login is (a hash the website makes from the address), only for the limit. */
    visitor: z.string().trim().max(100).nullish(),
    source: z.enum(["WEB", "DISCORD"]).default("WEB"),
  })
  .transform((v) => {
    const allowed: readonly string[] = v.role === "PLAYER" ? PLAYER_RATINGS : VIEWER_RATINGS;
    const ratings: Record<string, number> = {};
    for (const [k, n] of Object.entries(v.ratings)) if (allowed.includes(k) && typeof n === "number") ratings[k] = n;
    return { ...v, ratings, channels: v.role === "VIEWER" ? [...new Set(v.channels)] : [] };
  });

/** Visitors without a login: a few answers per address per event per day (a shared Wi-Fi may have several people). */
const anonymous = new Limiter(5, 24 * 60 * 60 * 1000);
/** Any one Discord member or address: no more than this many saves in 10 minutes. */
const bursts = new Limiter(10, 10 * 60 * 1000);

const isOver = (t: { status: string; bracketStatus: string }) => t.status === "COMPLETED" || t.bracketStatus === "DONE";

export function feedbackOpen(t: { status: string; bracketStatus: string; feedbackClosed: boolean }) {
  return isOver(t) && !t.feedbackClosed;
}

async function tournamentOr404(id: string) {
  const t = await prisma.tournament.findUnique({
    where: { id },
    select: { id: true, name: true, status: true, bracketStatus: true, feedbackClosed: true, entryMode: true },
  });
  if (!t) throw notFound("Tournament");
  return t;
}

type Row = Awaited<ReturnType<typeof prisma.tournamentFeedback.findFirst>> & {};

function parseJson<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function view(r: Row) {
  return {
    id: r.id,
    role: r.role,
    overall: r.overall,
    nextSeason: r.nextSeason,
    ratings: parseJson<Record<string, number>>(r.ratings, {}),
    channels: parseJson<string[]>(r.channels, []),
    liked: r.liked,
    improve: r.improve,
    idea: r.idea,
    name: r.name,
    discordName: r.discordName,
    loggedIn: Boolean(r.discordId),
    source: r.source,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** What a visitor needs to show the form: whether it is open, and how many have answered. */
export async function feedbackStatus(tournamentId: string) {
  const t = await tournamentOr404(tournamentId);
  const responses = await prisma.tournamentFeedback.count({ where: { tournamentId } });
  return { tournament: { id: t.id, name: t.name, status: t.status, entryMode: t.entryMode }, open: feedbackOpen(t), closed: t.feedbackClosed, over: isOver(t), responses };
}

/** A member's own answer, to fill the form again. */
export async function myFeedback(tournamentId: string, member: string) {
  const r = await prisma.tournamentFeedback.findUnique({ where: { tournamentId_discordId: { tournamentId, discordId: discordId.parse(member) } } });
  return r ? view(r) : null;
}

export async function submitFeedback(tournamentId: string, body: unknown) {
  const parsed = feedbackInput.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw fail(400, "Validation failed", issue?.message ?? "ข้อมูลไม่ถูกต้อง", { issues: parsed.error.issues });
  }
  const v = parsed.data;
  const t = await tournamentOr404(tournamentId);
  if (!feedbackOpen(t)) throw fail(409, "Feedback is closed", isOver(t) ? "ผู้จัดปิดรับฟีดแบ็กของทัวร์นี้แล้ว" : "รับฟีดแบ็กหลังจบการแข่งขัน");

  const who = v.discordId ? `d:${v.discordId}` : v.visitor ? `v:${v.visitor}` : null;
  if (!who) throw fail(400, "discordId or visitor is required", "ส่งไม่ได้ ลองใหม่อีกครั้ง");
  const wait = bursts.hit(`${tournamentId}:${who}`);
  if (wait) throw fail(429, "Too many answers", `ส่งบ่อยเกินไป รอ ${Math.ceil(wait / 60)} นาทีแล้วลองใหม่`);

  const data = {
    role: v.role,
    overall: v.overall,
    nextSeason: v.nextSeason,
    ratings: JSON.stringify(v.ratings),
    channels: JSON.stringify(v.channels),
    liked: v.liked,
    improve: v.improve,
    idea: v.idea,
    name: v.name,
    source: v.source,
  };
  if (v.discordId) {
    const key = { tournamentId_discordId: { tournamentId, discordId: v.discordId } };
    const existed = await prisma.tournamentFeedback.findUnique({ where: key, select: { id: true } });
    const r = await prisma.tournamentFeedback.upsert({
      where: key,
      create: { ...data, tournamentId, discordId: v.discordId, discordName: v.discordName ?? null },
      update: { ...data, discordName: v.discordName ?? undefined },
    });
    return { feedback: view(r), updated: Boolean(existed) };
  }
  const over = anonymous.hit(`${tournamentId}:${who}`);
  if (over) throw fail(429, "Too many answers", "ส่งจากเครื่องนี้ครบจำนวนแล้ว เข้าสู่ระบบด้วย Discord เพื่อส่งเพิ่ม");
  const r = await prisma.tournamentFeedback.create({ data: { ...data, tournamentId } });
  return { feedback: view(r), updated: false };
}

const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);

/** Everything for the organizer: totals, averages per question, and every answer (newest first). */
export async function feedbackReport(tournamentId: string) {
  const status = await feedbackStatus(tournamentId);
  const rows = (await prisma.tournamentFeedback.findMany({ where: { tournamentId }, orderBy: { createdAt: "desc" } })).map(view);
  const byRole = (role: string) => rows.filter((r) => r.role === role);
  const part = (role: "PLAYER" | "VIEWER") => {
    const list = byRole(role);
    const keys = role === "PLAYER" ? PLAYER_RATINGS : VIEWER_RATINGS;
    return {
      count: list.length,
      overall: avg(list.map((r) => r.overall)),
      ratings: Object.fromEntries(keys.map((k) => {
        const xs = list.map((r) => r.ratings[k]).filter((n): n is number => typeof n === "number");
        return [k, { average: avg(xs), count: xs.length }];
      })),
    };
  };
  const nextSeason = Object.fromEntries(NEXT_SEASON.map((k) => [k, rows.filter((r) => r.nextSeason === k).length]));
  const channels = Object.fromEntries(CHANNELS.map((k) => [k, rows.filter((r) => r.channels.includes(k)).length]));
  const stars = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, rows.filter((r) => r.overall === n).length]));
  return {
    ...status,
    summary: { total: rows.length, overall: avg(rows.map((r) => r.overall)), stars, player: part("PLAYER"), viewer: part("VIEWER"), nextSeason, channels },
    data: rows,
  };
}

export async function setFeedbackClosed(tournamentId: string, body: unknown) {
  const { closed } = z.object({ closed: z.boolean() }).parse(body);
  await tournamentOr404(tournamentId);
  await prisma.tournament.update({ where: { id: tournamentId }, data: { feedbackClosed: closed } });
  return feedbackStatus(tournamentId);
}

export async function deleteFeedback(tournamentId: string, id: string) {
  const r = await prisma.tournamentFeedback.deleteMany({ where: { id, tournamentId } });
  if (!r.count) throw notFound("Feedback");
}
