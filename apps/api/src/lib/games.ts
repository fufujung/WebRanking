/** Games: every player, team and tournament belongs to one, so MMR and rankings are per game. */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./db.js";
import { fail } from "./errors.js";
import { imageUrl, normaliseName } from "./validate.js";
import { createHash, randomUUID } from "node:crypto";

type Db = Prisma.TransactionClient | typeof prisma;

export const gameInput = z.object({ name: z.string().trim().min(1).max(100) });

/** One in-game rank: its name and, if uploaded, its icon. */
export const rankInput = z.object({ name: z.string().trim().min(1).max(30), iconUrl: imageUrl });
export type GameRank = { name: string; iconUrl: string | null };
export type ConfiguredRank = GameRank & { id: string; archived: boolean; aliases: string[] };
export const DEFAULT_SOLO_RANKS: GameRank[] = ["แม่ทัพไร้มงกุฎ", "ซูเปอร์สตาร์ ม.ปลาย", "รุ่นแห่งปาฏิหาริย์", "เจ้าแห่ง ZONE"].map((name) => ({ name, iconUrl: null }));
export const DEFAULT_POSITIONS = [
  { id: "GUARD", label: "Guard (การ์ด บอลหลัก)", flexible: false },
  { id: "FORWARD", label: "Forward (ฟอร์เวิร์ด บอลรอง)", flexible: false },
  { id: "CENTER", label: "Center (เซ็นเตอร์)", flexible: false },
  { id: "ALL", label: "All Around (ได้ทุกตำแหน่ง)", flexible: true },
];
export const positionInput = z.object({ id: z.string().trim().min(1).max(60).regex(/^[A-Za-z0-9_-]+$/), label: z.string().trim().min(1).max(60), flexible: z.boolean().default(false) });
export type GamePosition = z.infer<typeof positionInput>;
export type GameConfig = { ranks: ConfiguredRank[]; positions: GamePosition[]; logoUrl: string | null; active: boolean; showTeams: boolean; showGuilds: boolean; showReserve: boolean; allowSolo: boolean };
const rankId = (name: string) => createHash("sha256").update(name).digest("hex").slice(0, 24);
const asRank = (rank: GameRank & Partial<ConfiguredRank>): ConfiguredRank => ({ name: rank.name, iconUrl: rank.iconUrl ?? null, id: rank.id || rankId(rank.name), archived: Boolean(rank.archived), aliases: Array.isArray(rank.aliases) ? rank.aliases.filter((a) => typeof a === "string") : [] });

/** Accept the original rank array and the versioned configuration stored in the same column. */
export function readGameConfig(raw: string | null | undefined, name?: string): GameConfig {
  let value: any;
  try { value = JSON.parse(raw ?? "[]"); } catch { value = []; }
  const legacy = Array.isArray(value);
  const list = legacy ? value : value?.ranks;
  const ranks = (Array.isArray(list) ? list.filter((r) => r && typeof r.name === "string") : []).map(asRank);
  // The built-in ranks are only a legacy compatibility default for the original game.
  if (legacy && !ranks.length && (!name || /kuroko/i.test(name))) ranks.push(...DEFAULT_SOLO_RANKS.map(asRank));
  const positions = !legacy && Array.isArray(value?.positions) ? value.positions : DEFAULT_POSITIONS;
  return { ranks, positions, logoUrl: typeof value?.logoUrl === "string" ? value.logoUrl : null, active: value?.active !== false, showTeams: value?.showTeams !== false, showGuilds: value?.showGuilds !== false, showReserve: value?.showReserve !== false, allowSolo: value?.allowSolo !== false };
}

export function activeRanks(config: GameConfig): GameRank[] {
  return config.ranks.filter((r) => !r.archived).map(({ name, iconUrl }) => ({ name, iconUrl }));
}

export function gameView<T extends { name: string; ranks: string }>(game: T) {
  const config = readGameConfig(game.ranks, game.name);
  return { ...game, ...config, rankSettings: config.ranks, ranks: activeRanks(config) };
}

export async function configFor(gameId: string | null, db: Db = prisma): Promise<GameConfig> {
  const game = gameId ? await db.game.findUnique({ where: { id: gameId }, select: { name: true, ranks: true } }) : null;
  if (gameId && !game) throw fail(400, "Unknown game", "ไม่พบเกมนี้");
  return readGameConfig(game?.ranks, game?.name);
}

/** An empty position list means rank/MMR-only balancing; ALL is the internal neutral value. */
export function positionAllowed(config: GameConfig, position: string | null | undefined) {
  return config.positions.length ? config.positions.some((p) => p.id === position) : position === "ALL";
}

/** Resolve a historical name to its stable rank, even after a rename or archive. */
export function rankForName(config: GameConfig, name: string) {
  return config.ranks.find((r) => r.name === name || r.aliases.includes(name));
}

export const configuredRankInput = rankInput.extend({ id: z.string().max(80).optional(), archived: z.boolean().optional() });
export function reviseRanks(previous: ConfiguredRank[], input: z.infer<typeof configuredRankInput>[]): ConfiguredRank[] {
  const seen = new Set<string>();
  const next = input.map((r) => {
    const old = r.id ? previous.find((p) => p.id === r.id) : previous.find((p) => normaliseName(p.name) === normaliseName(r.name));
    if (r.id && !old) throw fail(400, "Unknown rank ID", "ไม่พบแรงค์นี้ กรุณาโหลดหน้าใหม่");
    const result = { name: r.name, iconUrl: r.iconUrl, id: old?.id ?? randomUUID(), archived: r.archived ?? old?.archived ?? false, aliases: old ? [...new Set([...old.aliases, ...(old.name !== r.name ? [old.name] : [])])].filter((n) => n !== r.name) : [] };
    if (seen.has(result.id)) throw fail(400, "Duplicate rank ID", "แรงค์ซ้ำกัน");
    seen.add(result.id);
    return result;
  });
  // Omitted ranks are retained as archived; old signups and profiles remain resolvable.
  next.push(...previous.filter((r) => !seen.has(r.id)).map((r) => ({ ...r, archived: true })));
  const names = new Map<string, string>();
  for (const r of next) for (const name of [r.name, ...r.aliases]) {
    const key = normaliseName(name);
    if (!key || (names.has(key) && names.get(key) !== r.id)) throw fail(400, "Rank names must differ", "ชื่อแรงค์ซ้ำกับแรงค์เดิมหรือชื่อที่เคยใช้");
    names.set(key, r.id);
  }
  return next;
}

/** The ranks stored on a game; [] when none were set. */
export function parseRanks(raw: string | null | undefined): GameRank[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    const list = Array.isArray(v) ? v : v?.ranks;
    if (Array.isArray(list)) return list.filter((r) => r && typeof r.name === "string" && !r.archived).map((r) => ({ name: r.name, iconUrl: typeof r.iconUrl === "string" ? r.iconUrl : null }));
  } catch {}
  return [];
}

/** The game with this name (ignoring case, spaces and punctuation), created when new. */
export async function gameByName(db: Db, name: string) {
  const key = normaliseName(name);
  if (!key) throw fail(400, "Game names must contain letters or numbers", "ชื่อเกมต้องมีตัวอักษรหรือตัวเลข");
  const all = await db.game.findMany();
  return all.find((g) => normaliseName(g.name) === key) ?? db.game.create({ data: { name: name.trim() } });
}

/**
 * Turns a tournament's game (an id, or a name from older clients) into both fields:
 * gameId for the link and game for the name API clients read.
 */
export async function tournamentGame(db: Db, input: { gameId?: string | null; game?: string | null }) {
  if (input.gameId) {
    const g = await db.game.findUnique({ where: { id: input.gameId } });
    if (!g) throw fail(400, "Unknown game", "ไม่พบเกมนี้");
    return { gameId: g.id, game: g.name };
  }
  if (input.game) {
    const g = await gameByName(db, input.game);
    return { gameId: g.id, game: g.name };
  }
  return { gameId: null, game: null };
}

/** Checks a game id from a form or the API; blank means "no game". */
export async function gameIdOrNull(db: Db, id: string | null | undefined) {
  if (!id) return null;
  if (!(await db.game.findUnique({ where: { id }, select: { id: true } }))) throw fail(400, "Unknown game", "ไม่พบเกมนี้");
  return id;
}

/**
 * Teams and players that play in a tournament take its game, if they have none yet.
 * Called after sign-ups, roster changes and results.
 */
export async function adoptGame(tournamentId: string | null | undefined) {
  if (!tournamentId) return;
  const t = await prisma.tournament.findUnique({ where: { id: tournamentId }, select: { gameId: true } });
  if (!t?.gameId) return;
  const [entries, matches, rosters, lines] = await Promise.all([
    prisma.tournamentEntry.findMany({ where: { tournamentId }, select: { teamId: true } }),
    prisma.match.findMany({ where: { tournamentId }, select: { teamAId: true, teamBId: true } }),
    prisma.rosterPlayer.findMany({ where: { entry: { tournamentId } }, select: { playerId: true } }),
    prisma.matchPlayerStat.findMany({ where: { match: { tournamentId } }, select: { playerId: true } }),
  ]);
  const teamIds = [...new Set([...entries.map((e) => e.teamId), ...matches.flatMap((m) => [m.teamAId, m.teamBId])])];
  const playerIds = [...new Set([...rosters, ...lines].map((r) => r.playerId))];
  await prisma.$transaction([
    prisma.team.updateMany({ where: { id: { in: teamIds }, gameId: null }, data: { gameId: t.gameId } }),
    prisma.player.updateMany({ where: { id: { in: playerIds }, gameId: null }, data: { gameId: t.gameId } }),
  ]);
}

/**
 * Data saved before games existed: each tournament's game name becomes a game, its teams and
 * players join it, and when there is only one game everyone else joins it too. Safe to run on every start.
 */
export async function backfillGames() {
  const loose = await prisma.tournament.findMany({ where: { gameId: null, game: { not: null } }, select: { id: true, game: true } });
  for (const t of loose) {
    if (!t.game?.trim()) continue;
    const g = await gameByName(prisma, t.game);
    await prisma.tournament.update({ where: { id: t.id }, data: { gameId: g.id, game: g.name } });
  }
  for (const t of await prisma.tournament.findMany({ where: { gameId: { not: null } }, select: { id: true } })) await adoptGame(t.id);
  const games = await prisma.game.findMany({ select: { id: true } });
  if (games.length === 1) {
    await prisma.$transaction([
      prisma.team.updateMany({ where: { gameId: null }, data: { gameId: games[0].id } }),
      prisma.player.updateMany({ where: { gameId: null }, data: { gameId: games[0].id } }),
      prisma.tournament.updateMany({ where: { gameId: null }, data: { gameId: games[0].id } }),
    ]);
  }
  return games.length;
}
