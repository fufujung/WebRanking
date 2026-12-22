/**
 * SOLO tournaments: players sign up alone with the position they play and their in-game rank,
 * then the organizer draws them into teams that mix strong and weaker ranks and cover
 * Guard, Forward and Center (All Around fills any spot). The drawn teams then play a normal bracket.
 */
import { assertOnSeason } from "./seasons.js";
import { createHash, randomInt } from "node:crypto";
import type { Prisma, Tournament } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./db.js";
import { fail, notFound } from "./errors.js";
import { normaliseName, POSITIONS, type Position } from "./validate.js";
import { activeRanks, configFor, DEFAULT_POSITIONS, DEFAULT_SOLO_RANKS, positionAllowed, rankForName, type GameConfig, type GamePosition, type GameRank } from "./games.js";
import { serial } from "./competition.js";
import { assertOneCharacterPerGame } from "./members.js";
import { renamePlayer } from "./players.js";
import { notifyDraw, safely } from "./notifications.js";

/** Used while the tournament's game has no ranks set: Kuroko's season ranks, lowest first. */
export { DEFAULT_SOLO_RANKS };
export { POSITIONS, type Position };

/** The ranks players of this tournament pick from: its game's ranks, lowest first. */
export async function ranksOf(t: { gameId: string | null }, db: Prisma.TransactionClient = prisma): Promise<GameRank[]> {
  return activeRanks(await configFor(t.gameId, db));
}

export const signupInput = z.object({
  playerId: z.string().trim().min(1),
  position: z.string().trim().min(1).max(60),
  rank: z.string().trim().min(1).max(30),
  /** The in-game name, when the member keeps the same character and the name changed in the game. */
  name: z.string().trim().min(1).max(100).optional(),
});

const confirmInput = z.object({
  teams: z.array(z.array(z.string().min(1)).min(1)).min(1),
  revision: z.string().length(64),
  /** Replace teams drawn earlier (only before any match is played). */
  replace: z.boolean().default(false),
});

async function soloTournament(id: string, db: Prisma.TransactionClient = prisma) {
  const t = await db.tournament.findUnique({ where: { id } });
  if (!t) throw notFound("Tournament");
  if (t.entryMode !== "SOLO") throw fail(409, "This tournament takes teams, not solo sign-ups", "ทัวร์นี้สมัครเป็นทีม ไม่ใช่ลงเดี่ยว");
  return t;
}

/** Everyone signed up, oldest first, with what the draw needs. */
export async function soloView(tournamentId: string) {
  const t = await prisma.tournament.findUnique({ where: { id: tournamentId } });
  if (!t) throw notFound("Tournament");
  const [rows, teams] = await Promise.all([
    prisma.soloSignup.findMany({
      where: { tournamentId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: { player: { select: { id: true, name: true, nickname: true, avatarUrl: true, uid: true, server: true, mmr: true } } },
    }),
    prisma.tournamentEntry.count({ where: { tournamentId } }),
  ]);
  const config = await configFor(t.gameId);
  return {
    entryMode: t.entryMode,
    teamSize: t.teamSize,
    maxTeams: soloTeamLimit(t),
    ranks: activeRanks(config),
    positions: config.positions,
    registrationOpen: config.allowSolo && t.registrationOpen && teams === 0 && t.status !== "COMPLETED" && t.bracketStatus !== "LIVE" && t.bracketStatus !== "DONE",
    /** Teams have been drawn: sign-ups are closed. */
    drawn: teams > 0,
    signups: rows.map((r) => ({ ...r.player, playerId: r.player.id, discordId: r.discordId, position: r.position, rank: r.rank, signedUpAt: r.createdAt })),
  };
}

/** A member signs up (or changes position, rank or character). One character per Discord account. */
export async function signUp(discordId: string, tournamentId: string, body: unknown, savedProfileOnly = false) {
  const { playerId } = z.object({ playerId: z.string().min(1) }).parse(body);
  await serial(() => prisma.$transaction(async (tx) => {
    const t = await tx.tournament.findUnique({ where: { id: tournamentId } });
    if (!t) throw notFound("Tournament");
    if (t.entryMode !== "SOLO") throw fail(409, "Not solo", "รายการนี้สมัครเป็นทีม");
    const player = await tx.player.findUnique({ where: { id: playerId } });
    if (!player || player.discordId !== discordId) throw fail(403, "Not your character", "ตัวละครนี้ไม่ใช่ของคุณ");
    const current = await tx.soloSignup.findFirst({ where: { tournamentId, discordId } });
    if (savedProfileOnly && current) return;
    const config = await configFor(t.gameId, tx);
    if (!config.allowSolo) throw fail(409, "Solo disabled for this game", "เกมนี้ปิดรับสมัครเดี่ยว");
    const input = signupInput.parse(savedProfileOnly ? { playerId, position: config.positions.length ? player.role : "ALL", rank: player.inGameRank } : body);
    if (t.status === "COMPLETED") throw fail(409, "Tournament completed", "รายการนี้สิ้นสุดแล้ว");
    if (!t.registrationOpen) throw fail(409, "Registration is closed", "ปิดรับสมัครแล้ว");
    if (t.bracketStatus === "LIVE" || t.bracketStatus === "DONE") throw fail(409, "The tournament has started", "ทัวร์นาเมนต์เริ่มแข่งแล้ว");
    if (await tx.tournamentEntry.count({ where: { tournamentId } })) throw fail(409, "Teams have been drawn", "ผู้จัดสุ่มทีมไปแล้ว ลงทะเบียนเพิ่มไม่ได้ (ติดต่อผู้จัด)");
    // maxTeams limits the draw, not the number of solo registrations.
    if (!activeRanks(config).some((r) => r.name === input.rank)) throw fail(400, "Unknown rank", "เลือกแรงค์จากรายการของเกมนี้");
    if (!positionAllowed(config, input.position)) throw fail(400, "Unknown position", "เลือกตำแหน่งจากรายการของเกมนี้");
    if (t.gameId && player.gameId && player.gameId !== t.gameId) throw fail(400, "This character plays another game", "ตัวละครนี้อยู่คนละเกมกับทัวร์นาเมนต์");
    if (!player.gameId && t.gameId) await assertOneCharacterPerGame(tx, discordId, t.gameId, player.id);
    await assertOnSeason(tx, t, [player.id]);
    // Switching character replaces the earlier sign-up of this account.
    await tx.soloSignup.deleteMany({ where: { tournamentId, discordId, playerId: { not: player.id } } });
    const data = { position: input.position, rank: input.rank, discordId };
    await tx.soloSignup.upsert({
      where: { tournamentId_playerId: { tournamentId, playerId: player.id } },
      create: { tournamentId, playerId: player.id, ...data },
      update: data,
    });
    // A new in-game name for the character already signed up: the old one stays in its name history.
    if (!savedProfileOnly && input.name && current?.playerId === player.id && input.name !== player.name) {
      const key = normaliseName(input.name);
      if (!key) throw fail(400, "Player names must contain letters or numbers", "ชื่อผู้เล่นต้องมีตัวอักษรหรือตัวเลข");
      const taken = (await tx.player.findMany({ where: { id: { not: player.id }, ...(player.gameId ? { gameId: player.gameId } : {}) }, select: { name: true } })).some((p) => normaliseName(p.name) === key);
      if (taken) throw fail(409, "Another player already uses this name", "ชื่อนี้มีผู้เล่นคนอื่นใช้แล้ว ติดต่อผู้จัดถ้าเป็นชื่อของคุณ");
      await renamePlayer(tx, player, input.name);
    }
    // The position picked here is the player's position on the website too.
    await tx.player.update({ where: { id: player.id }, data: { role: input.position, inGameRank: input.rank, ...(t.gameId && !player.gameId ? { gameId: t.gameId } : {}) } });
  }, { timeout: 15000 }));
  return soloView(tournamentId);
}

/** A member or organizer can remove a signup until teams are confirmed. */
async function deleteSignup(tournamentId: string, where: { discordId: string } | { playerId: string }) {
  await serial(() => prisma.$transaction(async (tx) => {
    const t = await soloTournament(tournamentId, tx);
    assertDrawAllowed(t);
    if (await tx.tournamentEntry.count({ where: { tournamentId } })) {
      throw fail(409, "Teams have been drawn", "ผู้จัดยืนยันทีมแล้ว ถอนชื่อไม่ได้ (ติดต่อผู้จัด)");
    }
    await tx.soloSignup.deleteMany({ where: { tournamentId, ...where } });
  }));
  return soloView(tournamentId);
}
export function leaveSolo(discordId: string, tournamentId: string) {
  return deleteSignup(tournamentId, { discordId });
}
export function removeSignup(tournamentId: string, playerId: string) {
  return deleteSignup(tournamentId, { playerId });
}
function assertDrawAllowed(t: Tournament) {
  if (t.status === "COMPLETED" || t.bracketStatus === "LIVE" || t.bracketStatus === "DONE") {
    throw fail(409, "The tournament has started or finished", "รายการเริ่มแข่งหรือจบแล้ว เปลี่ยนผู้สมัครหรือทีมไม่ได้");
  }
}

// ---------- The draw ----------

export interface DrawPlayer {
  id: string;
  /** Index in the rank list: higher is stronger. */
  rank: number;
  mmr: number;
  position: string;
}

/** How many of Guard / Forward / Center a team is missing that its All Around players can't fill. */
export function positionGap(team: DrawPlayer[], positions: GamePosition[] = DEFAULT_POSITIONS) {
  const roles = positions.filter((p) => !p.flexible);
  const needed = Math.min(team.length, roles.length);
  const covered = roles.filter((r) => team.some((p) => p.position === r.id)).length;
  const flexible = team.filter((p) => positions.some((r) => r.flexible && r.id === p.position)).length;
  return Math.max(0, needed - covered - flexible);
}

function cost(teams: DrawPlayer[][], positions: GamePosition[]) {
  const ranks = teams.map((t) => t.reduce((n, p) => n + p.rank, 0));
  const mmrs = teams.map((t) => t.reduce((n, p) => n + p.mmr, 0));
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const mr = mean(ranks);
  const mm = mean(mmrs);
  return (
    1000 * teams.reduce((n, t) => n + positionGap(t, positions), 0) +
    10 * ranks.reduce((n, r) => n + (r - mr) ** 2, 0) +
    mmrs.reduce((n, m) => n + (m - mm) ** 2, 0) / 2500
  );
}

function shuffle<T>(list: T[], rand: (n: number) => number) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Splits players into teams of `size`: first every team covers the three positions where it can,
 * then rank totals (and MMR) are as even as possible. Random restarts make each draw different.
 */
export function balanceTeams(players: DrawPlayer[], size: number, rand: (n: number) => number = randomInt, positions: GamePosition[] = DEFAULT_POSITIONS) {
  const count = Math.floor(players.length / size);
  if (count < 1) return [];
  let best: DrawPlayer[][] = [];
  let bestCost = Infinity;
  for (let restart = 0; restart < 24; restart++) {
    const order = shuffle(players, rand);
    const teams = Array.from({ length: count }, (_, i) => order.slice(i * size, (i + 1) * size));
    let current = cost(teams, positions);
    // Swap players between teams while it helps.
    for (let improved = true; improved; ) {
      improved = false;
      for (let a = 0; a < count; a++) {
        for (let b = a + 1; b < count; b++) {
          for (let i = 0; i < size; i++) {
            for (let j = 0; j < size; j++) {
              [teams[a][i], teams[b][j]] = [teams[b][j], teams[a][i]];
              const next = cost(teams, positions);
              if (next < current - 1e-9) {
                current = next;
                improved = true;
              } else {
                [teams[a][i], teams[b][j]] = [teams[b][j], teams[a][i]];
              }
            }
          }
        }
      }
    }
    if (current < bestCost - 1e-9 || (Math.abs(current - bestCost) < 1e-9 && rand(2) === 0)) {
      best = teams.map((t) => [...t]);
      bestCost = current;
    }
  }
  // Strongest player first in each team; strongest team first.
  return best
    .map((t) => [...t].sort((x, y) => y.rank - x.rank || y.mmr - x.mmr))
    .sort((x, y) => y.reduce((n, p) => n + p.rank, 0) - x.reduce((n, p) => n + p.rank, 0));
}

/** Special events always draw two teams; ordinary solo events may have no limit. */
function soloTeamLimit(t: Tournament) {
  return t.special ? 2 : t.maxTeams;
}

/** Snapshot all inputs so a preview cannot silently become stale. */
async function drawSnapshot(tournamentId: string, tx: Prisma.TransactionClient) {
  const t = await soloTournament(tournamentId, tx);
  assertDrawAllowed(t);
  const signups = await tx.soloSignup.findMany({
    where: { tournamentId }, include: { player: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const config = await configFor(t.gameId, tx);
  const ranks = config.ranks;
  const entries = await tx.tournamentEntry.findMany({ where: { tournamentId }, select: { id: true }, orderBy: { id: "asc" } });
  const count = Math.min(Math.floor(signups.length / t.teamSize), soloTeamLimit(t) ?? Infinity);
  const playing = count * t.teamSize;
  const revision = createHash("sha256").update(JSON.stringify([
    t.id, t.teamSize, t.maxTeams, t.special, t.gameId, t.seasonId, ranks, config.positions,
    entries.map((e) => e.id),
    signups.map((s) => [s.id, s.playerId, s.discordId, s.position, s.rank, s.player.mmr]),
  ])).digest("hex");
  return { t, signups, config, playing, revision };
}

/** Proposes teams without saving them. Confirmation checks the revision. */
export async function drawTeams(tournamentId: string) {
  const { t, signups, config, playing, revision } = await prisma.$transaction((tx) => drawSnapshot(tournamentId, tx));
  if (playing < t.teamSize * 2) {
    throw fail(409, "Not enough players for two teams", `ต้องมีผู้ลงทะเบียนอย่างน้อย ${t.teamSize * 2} คน (ตอนนี้ ${signups.length} คน)`);
  }
  const rows = signups.map((s) => ({
    playerId: s.playerId, id: s.playerId, name: s.player.name, nickname: s.player.nickname,
    avatarUrl: s.player.avatarUrl, uid: s.player.uid, server: s.player.server, mmr: s.player.mmr,
    discordId: s.discordId, position: s.position, rank: s.rank, signedUpAt: s.createdAt,
  }));
  const pool = rows.slice(0, playing);
  const reserves = rows.slice(playing);
  const byId = new Map(rows.map((s) => [s.playerId, s]));
  const teams = balanceTeams(
    pool.map((s) => ({ id: s.playerId, rank: Math.max(0, config.ranks.findIndex((r) => r.id === rankForName(config, s.rank)?.id)), mmr: s.mmr, position: s.position })),
    t.teamSize, randomInt, config.positions,
  );
  return {
    revision,
    teams: teams.map((team) => ({
      players: team.map((p) => byId.get(p.id)!),
      rankTotal: team.reduce((n, p) => n + p.rank + 1, 0),
      mmrAverage: Math.round(team.reduce((n, p) => n + p.mmr, 0) / team.length),
      positionsOk: positionGap(team, config.positions) === 0,
    })),
    reserves,
  };
}

/** Saves drawn teams: each becomes a team registered in the tournament with its roster. */
export async function confirmTeams(tournamentId: string, body: unknown) {
  const input = confirmInput.parse(body);
  await serial(async () => {
    await prisma.$transaction(async (tx) => {
      const { t, signups, playing, revision } = await drawSnapshot(tournamentId, tx);
      const byId = new Map(signups.map((s) => [s.playerId, s]));
      const existing = await tx.tournamentEntry.findMany({ where: { tournamentId } });
      if (existing.length && !input.replace) throw fail(409, "Teams were drawn already", "สุ่มทีมไว้แล้ว ต้องการแทนที่ทีมเดิมไหม", { needsReplace: true });
      if (revision !== input.revision) throw fail(409, "The draw is outdated", "รายชื่อหรือข้อมูลผู้เล่นเปลี่ยนแล้ว กรุณาสุ่มทีมใหม่", { staleDraw: true });
      const all = input.teams.flat();
      if (new Set(all).size !== all.length) throw fail(400, "A player is in two teams", "มีผู้เล่นอยู่สองทีม");
      if (input.teams.some((team) => team.length !== t.teamSize)) throw fail(400, `Every team needs ${t.teamSize} players`, `ทุกทีมต้องมี ${t.teamSize} คน`);
      if (input.teams.length < 2 || all.length !== playing || signups.slice(0, playing).some((s) => !all.includes(s.playerId))) {
        throw fail(400, "Teams must contain the complete eligible draw pool", "ทีมต้องมีผู้สมัครที่มีสิทธิ์ครบทุกคน ไม่รวมตัวสำรอง");
      }
      await assertOnSeason(tx, t, all);
      if (existing.length) {
        if (await tx.match.count({ where: { tournamentId } })) throw fail(409, "Matches have been played", "มีผลการแข่งแล้ว เปลี่ยนทีมไม่ได้");
        await tx.bracketMatch.deleteMany({ where: { tournamentId } });
        await tx.tournamentEntry.deleteMany({ where: { tournamentId } });
        // Teams made only for this draw go too.
        for (const e of existing) {
          const used = (await tx.tournamentEntry.count({ where: { teamId: e.teamId } })) + (await tx.player.count({ where: { teamId: e.teamId } })) + (await tx.match.count({ where: { OR: [{ teamAId: e.teamId }, { teamBId: e.teamId }] } }));
          if (!used) await tx.team.delete({ where: { id: e.teamId } });
        }
        await tx.tournament.update({ where: { id: tournamentId }, data: { bracketStatus: "NONE" } });
      }
      const taken = new Set((await tx.team.findMany({ select: { name: true } })).map((x) => normaliseName(x.name)));
      for (const [i, team] of input.teams.entries()) {
        let name = `${t.name} ทีม ${i + 1}`;
        for (let n = 2; taken.has(normaliseName(name)); n++) name = `${t.name} ทีม ${i + 1} (${n})`;
        taken.add(normaliseName(name));
        const created = await tx.team.create({ data: { name, gameId: t.gameId } });
        const rows = team.map((id) => byId.get(id)!);
        const entry = await tx.tournamentEntry.create({
          data: { tournamentId, teamId: created.id, captainDiscordId: rows.find((r) => r.discordId)?.discordId ?? null },
        });
        for (const [order, r] of rows.entries()) {
          await tx.rosterPlayer.create({ data: { entryId: entry.id, playerId: r.playerId, discordId: r.discordId, uid: r.player.uid, server: r.player.server, order } });
        }
      }
      await tx.tournament.update({ where: { id: tournamentId }, data: { registrationOpen: false } });
    }, { timeout: 15000 });
    // Announcements after the teams are saved, still inside serial() so a re-draw can't interleave.
    // Their own transaction keeps a re-draw's clean-up and new alerts together; a failure is logged
    // and never undoes the teams the organizer confirmed (from Discord or the website).
    await safely("draw", () => prisma.$transaction((tx) => notifyDraw(tx, tournamentId), { timeout: 15000 }));
  });
  return soloView(tournamentId);
}
