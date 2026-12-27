/**
 * Game results sent live by the broadcast bot (vMix): each game's team score, every player's line and the
 * scoreboard picture, sent with the same "draft" API key the bot uses for pick/ban drafts.
 *
 * A game never moves ratings by itself. While its series is played it shows as a live score on the bracket.
 * Bank (2026-12-28) chose "ออโต้เมื่อข้อมูลครบและชัวร์": once the games finish the series for its best of, and
 * every game has every player's line, each a sure player of the team's roster, the series is recorded as the
 * bracket match's result by itself. Anything else waits for an organizer, who confirms (or discards) it.
 */
import { z } from "zod";
import { prisma } from "./db.js";
import { fail, notFound } from "./errors.js";
import { awards, normaliseName } from "./validate.js";
import { assignRoster, DOUBTFUL, rowDistance, type RosterName } from "./draft.js";
import { rosterOf } from "./rosterNames.js";
import { bracketView, recordResult } from "./competition.js";
import { noteAutomaticChange } from "./revision.js";

const side = z.enum(["A", "B"]);
const stat = z.coerce.number().int().min(0).max(100000).default(0);
const optionalText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);

export const botPlayerInput = z.object({
  side,
  name: z.string().trim().min(1).max(100),
  uid: optionalText(40),
  pts: stat,
  reb: stat,
  blk: stat,
  stl: stat,
  ast: stat,
  lbr: stat,
  rating: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().min(0).max(1000).nullish()).transform((v) => v ?? null),
  award: z.preprocess((v) => (v === "" || v === "none" ? null : v), z.enum(awards).nullish()).transform((v) => v ?? null),
});

export const botGameInput = z.object({
  teamA: z.string().trim().min(1).max(100),
  teamB: z.string().trim().min(1).max(100),
  gameNo: z.coerce.number().int().min(1).max(15).default(1),
  scoreA: z.coerce.number().int().min(0).max(1000),
  scoreB: z.coerce.number().int().min(0).max(1000),
  /** The bracket match number (M3 = 3), when the bot knows it; otherwise it is found by the two teams. */
  match: z.coerce.number().int().min(1).max(1000).nullish().transform((v) => v ?? null),
  players: z.array(botPlayerInput).max(20).default([]),
  /** A public https picture of the scoreboard (or one already uploaded to this site); a file may be sent instead. */
  imageUrl: z
    .string()
    .trim()
    .max(500)
    .nullish()
    .transform((v) => v || null)
    .refine((v) => v === null || /^https:\/\//.test(v) || /^\/uploads\/[\w.-]+$/.test(v), { message: "Must be an https URL" }),
  playedAt: z.coerce.date().optional(),
});

/** The bot's game id: letters, digits and a few separators, so it is safe in a URL. */
export const botGameRef = z.string().trim().regex(/^[\w.:-]{1,80}$/, "ref must be 1-80 letters, digits, . _ : or -");

type BotPlayer = z.infer<typeof botPlayerInput> & { playerId: string | null; unsure: boolean };
type Row = Awaited<ReturnType<typeof prisma.botGame.findFirstOrThrow>>;
type BracketInfo = Awaited<ReturnType<typeof bracketView>>;
type SlotInfo = BracketInfo["matches"][number];

const players = (r: Pick<Row, "players">) => JSON.parse(r.players) as BotPlayer[];
const view = (r: Row) => ({ ...r, players: players(r) });

/** Teams named as the bot names them: the entry's name or tag, case and spacing ignored. */
const isTeam = (name: string, t: { name: string; tag: string | null } | null) =>
  Boolean(t) && (normaliseName(name) === normaliseName(t!.name) || (t!.tag !== null && normaliseName(name) === normaliseName(t!.tag)));

/** The bracket match a game belongs to, and whether the bot's sides are the other way round. */
function findSlot(b: BracketInfo, d: { teamA: string; teamB: string; match: number | null }): { slot: SlotInfo; flipped: boolean } | null {
  const candidates = d.match ? b.matches.filter((m) => m.number === d.match) : b.matches.filter((m) => m.status === "READY");
  for (const m of candidates) {
    if (isTeam(d.teamA, m.teamA) && isTeam(d.teamB, m.teamB)) return { slot: m, flipped: false };
    if (isTeam(d.teamA, m.teamB) && isTeam(d.teamB, m.teamA)) return { slot: m, flipped: true };
  }
  return null;
}

/** Which roster player each row is: by UID first, then by the most alike names. */
function matchRows(rows: z.infer<typeof botPlayerInput>[], roster: RosterName[]): BotPlayer[] {
  const out: BotPlayer[] = rows.map((p) => ({ ...p, playerId: null, unsure: true }));
  const taken = new Set<string>();
  rows.forEach((p, i) => {
    const byUid = p.uid ? roster.find((r) => r.uid && r.uid.trim() === p.uid!.trim() && !taken.has(r.playerId)) : undefined;
    if (byUid) {
      taken.add(byUid.playerId);
      out[i] = { ...p, playerId: byUid.playerId, unsure: false };
    }
  });
  const rest = rows.map((p, i) => ({ p, i })).filter(({ i }) => !out[i].playerId);
  const free = roster.filter((r) => !taken.has(r.playerId));
  const { picks } = assignRoster(rest.map(({ p }) => p.name), free);
  rest.forEach(({ p, i }, k) => {
    const who = picks[k] >= 0 ? free[picks[k]] : null;
    if (who) out[i] = { ...p, playerId: who.playerId, unsure: rowDistance(p.name, who) > DOUBTFUL };
  });
  return out;
}

async function tournamentExists(id: string) {
  if (!(await prisma.tournament.findUnique({ where: { id }, select: { id: true } }))) throw notFound("Tournament");
}

/** Creates or replaces the game with this ref, then records its series when it is finished and sure. */
export async function saveBotGame(tournamentId: string, ref: string, body: unknown, uploadedImage?: string | null) {
  await tournamentExists(tournamentId);
  const parsed = botGameInput.safeParse(body);
  if (!parsed.success) throw fail(400, "Validation failed", "ข้อมูลผลเกมไม่ถูกต้อง", { issues: parsed.error.issues });
  const d = parsed.data;
  const existing = await prisma.botGame.findUnique({ where: { tournamentId_ref: { tournamentId, ref } } });
  if (existing?.status === "SAVED") throw fail(409, "This game is already part of a recorded result", "เกมนี้ถูกบันทึกเป็นผลแมตช์แล้ว ถ้าจะแก้ ให้ผู้จัดแก้บนเว็บ");

  const b = await bracketView(tournamentId);
  const found = findSlot(b, d);
  const slot = found?.slot ?? null;
  const teamOf = (name: string) => b.teams.find((t) => isTeam(name, t))?.id ?? null;
  // Each side's rows are matched against that team's tournament roster.
  const sideTeam = (s: "A" | "B") => (slot ? ((s === "A") !== found!.flipped ? slot.teamA?.id : slot.teamB?.id) : teamOf(s === "A" ? d.teamA : d.teamB)) ?? null;
  const matched: BotPlayer[] = [];
  for (const s of ["A", "B"] as const) {
    const teamId = sideTeam(s);
    const rows = d.players.filter((p) => p.side === s);
    matched.push(...(teamId ? matchRows(rows, await rosterOf(teamId, tournamentId)) : rows.map((p) => ({ ...p, playerId: null, unsure: true }))));
  }
  const data = {
    teamA: d.teamA,
    teamB: d.teamB,
    teamAId: sideTeam("A"),
    teamBId: sideTeam("B"),
    slotId: slot?.id ?? null,
    flipped: found?.flipped ?? false,
    gameNo: d.gameNo,
    scoreA: d.scoreA,
    scoreB: d.scoreB,
    players: JSON.stringify(matched),
    imageUrl: uploadedImage ?? d.imageUrl ?? existing?.imageUrl ?? null,
    status: "PENDING",
    note: slot ? null : "ไม่พบแมตช์ในสายที่มีสองทีมนี้ (ตรวจชื่อทีมในบอท หรือส่งเลขแมตช์มาด้วย)",
    ...(d.playedAt ? { playedAt: d.playedAt } : {}),
  };
  const row = await prisma.botGame.upsert({
    where: { tournamentId_ref: { tournamentId, ref } },
    create: { tournamentId, ref, ...data },
    update: data,
  });
  // A game that moved to another match leaves the old one to be looked at again.
  if (existing?.slotId && existing.slotId !== row.slotId) await settle(tournamentId, existing.slotId);
  const saved = row.slotId ? await settle(tournamentId, row.slotId) : null;
  const latest = await prisma.botGame.findUniqueOrThrow({ where: { id: row.id } });
  return { ...view(latest), series: saved };
}

/** A series as the bot's games add up, in the bracket match's own sides. */
export function seriesOf(rows: Pick<Row, "gameNo" | "scoreA" | "scoreB" | "flipped" | "updatedAt">[]) {
  // The same game number sent twice (a correction under a new id): the latest counts.
  const byNo = new Map<number, (typeof rows)[number]>();
  for (const r of [...rows].sort((a, b) => +a.updatedAt - +b.updatedAt)) byNo.set(r.gameNo, r);
  const games = [...byNo.values()]
    .sort((a, b) => a.gameNo - b.gameNo)
    .map((r) => ({ number: r.gameNo, scoreA: r.flipped ? r.scoreB : r.scoreA, scoreB: r.flipped ? r.scoreA : r.scoreB }));
  return {
    scoreA: games.filter((g) => g.scoreA > g.scoreB).length,
    scoreB: games.filter((g) => g.scoreB > g.scoreA).length,
    games,
  };
}

/** The live score of every bracket match with games from the bot that are not recorded yet, by match id. */
export async function liveScores(tournamentId: string) {
  const rows = await prisma.botGame.findMany({
    where: { tournamentId, status: "PENDING", slotId: { not: null } },
    select: { slotId: true, gameNo: true, scoreA: true, scoreB: true, flipped: true, updatedAt: true },
  });
  const bySlot = new Map<string, typeof rows>();
  for (const r of rows) bySlot.set(r.slotId!, [...(bySlot.get(r.slotId!) ?? []), r]);
  return new Map([...bySlot].map(([id, rs]) => [id, seriesOf(rs)]));
}

/** Why a match's games can't become its result by themselves yet, in Thai; empty = they can. */
export function waitingReasons(slot: Pick<SlotInfo, "bestOf" | "status" | "teamA" | "teamB">, rows: Pick<Row, "gameNo" | "scoreA" | "scoreB" | "flipped" | "updatedAt" | "players">[]) {
  const out: string[] = [];
  if (slot.status !== "READY") out.push(slot.status === "DONE" ? "แมตช์นี้มีผลแล้ว" : "แมตช์นี้ยังไม่พร้อมแข่ง");
  const s = seriesOf(rows);
  const need = Math.ceil(slot.bestOf / 2);
  const numbers = s.games.map((g) => g.number);
  if (numbers.some((n, i) => n !== i + 1)) out.push(`เลขเกมไม่ต่อกัน (${numbers.join(", ")})`);
  if (s.games.some((g) => g.scoreA === g.scoreB)) out.push("มีเกมที่เสมอ");
  if (Math.max(s.scoreA, s.scoreB) < need) return [...out, `ยังแข่งไม่จบ BO${slot.bestOf} (${s.scoreA}-${s.scoreB})`];
  if (Math.min(s.scoreA, s.scoreB) >= need || s.scoreA + s.scoreB > slot.bestOf) out.push(`ผล ${s.scoreA}-${s.scoreB} เกิน BO${slot.bestOf}`);
  const size = (t: SlotInfo["teamA"]) => Math.min(3, t?.roster.length || 3);
  const latest = new Map<number, (typeof rows)[number]>();
  for (const r of [...rows].sort((a, b) => +a.updatedAt - +b.updatedAt)) latest.set(r.gameNo, r);
  for (const r of [...latest.values()].sort((a, b) => a.gameNo - b.gameNo)) {
    const ps = players(r);
    for (const [botSide, team] of [["A", r.flipped ? slot.teamB : slot.teamA], ["B", r.flipped ? slot.teamA : slot.teamB]] as const) {
      const n = ps.filter((p) => p.side === botSide).length;
      if (n < size(team)) out.push(`เกม ${r.gameNo}: ทีม ${team?.name ?? botSide} มีสถิติ ${n} จาก ${size(team)} คน`);
    }
    const doubtful = ps.filter((p) => !p.playerId || p.unsure).map((p) => p.name);
    if (doubtful.length) out.push(`เกม ${r.gameNo}: ชื่อไม่ตรงรายชื่อทีม ${doubtful.join(", ")}`);
  }
  return out;
}

/** Turns a match's games into the bracket result body, in the match's sides. Rows with no roster player are left out. */
function resultBody(slotId: string, rows: Row[]) {
  const latest = new Map<number, Row>();
  for (const r of [...rows].sort((a, b) => +a.updatedAt - +b.updatedAt)) latest.set(r.gameNo, r);
  const games = [...latest.values()].sort((a, b) => a.gameNo - b.gameNo);
  return {
    games: games.map((r) => ({
      scoreA: r.flipped ? r.scoreB : r.scoreA,
      scoreB: r.flipped ? r.scoreA : r.scoreB,
      imageUrl: r.imageUrl,
      players: players(r)
        .filter((p) => p.playerId)
        .map((p) => ({
          playerId: p.playerId,
          side: (p.side === "A") !== r.flipped ? "A" : "B",
          pts: p.pts, reb: p.reb, blk: p.blk, stl: p.stl, ast: p.ast, lbr: p.lbr, rating: p.rating, award: p.award,
        })),
    })),
    source: "vmix",
    sourceRef: `vmix:${slotId}:${games.map((g) => g.id).join(",")}`.slice(0, 200),
    playedAt: games[0]?.playedAt,
    used: [...latest.values()].map((r) => r.id),
    all: rows.map((r) => r.id),
  };
}

async function record(tournamentId: string, slotId: string, rows: Row[], replace = false) {
  const { used, all, ...body } = resultBody(slotId, rows);
  const slot = await recordResult(tournamentId, slotId, { ...body, replace });
  await prisma.botGame.updateMany({ where: { id: { in: used } }, data: { status: "SAVED", matchId: slot.matchId, note: null } });
  // Earlier sends of a game number that a later one replaced are not part of the result.
  await prisma.botGame.updateMany({ where: { id: { in: all.filter((id) => !used.includes(id)) } }, data: { status: "DISCARDED", note: "ถูกแทนด้วยเกมเลขเดียวกันที่ส่งทีหลัง" } });
  return slot;
}

/** Records a match's games as its result when they are finished and sure; otherwise notes why they wait. */
async function settle(tournamentId: string, slotId: string) {
  const rows = await prisma.botGame.findMany({ where: { tournamentId, slotId, status: "PENDING" } });
  if (!rows.length) return null;
  const b = await bracketView(tournamentId);
  const slot = b.matches.find((m) => m.id === slotId);
  if (!slot) return null;
  const reasons = waitingReasons(slot, rows);
  if (reasons.length) {
    await prisma.botGame.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { note: reasons.join(" · ") } });
    return null;
  }
  try {
    const saved = await record(tournamentId, slotId, rows);
    noteAutomaticChange();
    return saved;
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    await prisma.botGame.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { note: `บันทึกอัตโนมัติไม่สำเร็จ: ${why}` } });
    return null;
  }
}

/** The tournament's games from the bot, newest first, grouped by bracket match, with why each match waits. */
export async function tournamentBotGames(tournamentId: string, status?: string) {
  await tournamentExists(tournamentId);
  const rows = await prisma.botGame.findMany({
    where: { tournamentId, ...(status ? { status } : {}) },
    orderBy: [{ playedAt: "desc" }, { gameNo: "desc" }],
  });
  const b = await bracketView(tournamentId);
  const groups = new Map<string, Row[]>();
  for (const r of rows) groups.set(r.slotId ?? "", [...(groups.get(r.slotId ?? "") ?? []), r]);
  const matches = [...groups].map(([slotId, rs]) => {
    const slot = b.matches.find((m) => m.id === slotId) ?? null;
    const pending = rs.filter((r) => r.status === "PENDING");
    return {
      slot: slot && { id: slot.id, number: slot.number, label: slot.label, bestOf: slot.bestOf, status: slot.status, teamA: slot.teamA?.name ?? null, teamB: slot.teamB?.name ?? null, matchId: slot.matchId },
      live: pending.length ? seriesOf(pending) : null,
      waiting: slot && pending.length ? waitingReasons(slot, pending) : [],
      games: rs.map(view),
    };
  });
  return { data: matches, pending: rows.filter((r) => r.status === "PENDING").length };
}

/**
 * An organizer turns a match's waiting games into its result (rows not matched to a roster player are left out;
 * stats can be fixed on the match's page afterwards). `replace` corrects a match that already has a result.
 */
export async function confirmBotGames(tournamentId: string, body: unknown) {
  const input = z.object({ slotId: z.string().min(1), replace: z.boolean().default(false) }).parse(body);
  const rows = await prisma.botGame.findMany({ where: { tournamentId, slotId: input.slotId, status: "PENDING" } });
  if (!rows.length) throw fail(404, "No games from the bot are waiting for this match", "ไม่มีผลเกมจากบอทที่รอยืนยันในแมตช์นี้");
  const slot = (await bracketView(tournamentId)).matches.find((m) => m.id === input.slotId);
  const s = seriesOf(rows);
  const need = Math.ceil((slot?.bestOf ?? 1) / 2);
  if (slot && (Math.max(s.scoreA, s.scoreB) !== need || Math.min(s.scoreA, s.scoreB) >= need)) {
    throw fail(409, "The series is not finished", `ผลจากบอท ${s.scoreA}-${s.scoreB} ยังไม่จบ BO${slot.bestOf} (รอเกมที่เหลือ หรือบันทึกผลเองบนหน้าแมตช์)`);
  }
  return record(tournamentId, input.slotId, rows, input.replace);
}

/** Leaves a game out (the bot sent it by mistake). A game already in a recorded result can't be removed here. */
export async function discardBotGame(tournamentId: string, ref: string) {
  const row = await prisma.botGame.findUnique({ where: { tournamentId_ref: { tournamentId, ref } } });
  if (!row) throw notFound("Game");
  if (row.status === "SAVED") throw fail(409, "This game is already part of a recorded result", "เกมนี้ถูกบันทึกเป็นผลแมตช์แล้ว ถ้าจะแก้ ให้ผู้จัดแก้บนเว็บ");
  await prisma.botGame.update({ where: { id: row.id }, data: { status: "DISCARDED", note: "ถูกลบออก" } });
  if (row.slotId) await settle(tournamentId, row.slotId);
}
