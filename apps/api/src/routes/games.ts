import { Router } from "express";
import { prisma } from "../lib/db.js";
import { requireAdmin } from "../lib/apiKeys.js";
import { fail, notFound } from "../lib/errors.js";
import { z } from "zod";
import { gameInput, gameView, readGameConfig, reviseRanks, configuredRankInput, positionInput } from "../lib/games.js";
import { imageUrl, normaliseName } from "../lib/validate.js";

export const games = Router();

/** Every game with how many players, teams and tournaments it has. */
games.get("/", async (_req, res) => {
  const rows = await prisma.game.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { players: true, teams: true, tournaments: true } } } });
  res.json({ data: rows.map(({ _count, ...g }) => ({ ...gameView(g), ..._count })) });
});

games.get("/:id", async (req, res) => {
  const g = await prisma.game.findUnique({ where: { id: String(req.params.id) } });
  if (!g) throw notFound("Game");
  res.json(gameView(g));
});

async function nameFree(name: string, except?: string) {
  const key = normaliseName(name);
  if (!key) throw fail(400, "Game names must contain letters or numbers", "ชื่อเกมต้องมีตัวอักษรหรือตัวเลข");
  const clash = (await prisma.game.findMany()).find((g) => g.id !== except && normaliseName(g.name) === key);
  if (clash) throw fail(409, "This game exists", `มีเกม ${clash.name} อยู่แล้ว`);
}

games.post("/", requireAdmin, async (req, res) => {
  const { name, positions } = gameInput.extend({ positions: z.array(positionInput).max(25).optional() }).parse(req.body);
  await nameFree(name);
  const config = readGameConfig("[]", name);
  const g = await prisma.game.create({ data: { name, ranks: JSON.stringify({ ...config, ranks: [], positions: positions ?? config.positions }) } });
  res.status(201).json(gameView(g));
});

const gamePatch = gameInput.partial().extend({ ranks: z.array(configuredRankInput).max(100).optional(), positions: z.array(positionInput).max(25).optional(), logoUrl: imageUrl.optional(), active: z.boolean().optional(), showTeams: z.boolean().optional(), showGuilds: z.boolean().optional(), showReserve: z.boolean().optional(), allowSolo: z.boolean().optional() });

/**
 * Renames the game (its tournaments' `game` name follows, which API clients read) and/or
 * replaces its in-game ranks, lowest first.
 */
games.patch("/:id", requireAdmin, async (req, res) => {
  const { name, ranks, positions, ...settings } = gamePatch.parse(req.body);
  const id = String(req.params.id);
  if (name !== undefined) await nameFree(name, id);
  if (positions && (new Set(positions.map((p) => p.id)).size !== positions.length || new Set(positions.map((p) => normaliseName(p.label))).size !== positions.length)) throw fail(400, "Duplicate position", "ชื่อตำแหน่งซ้ำกัน");
  const game = await prisma.$transaction(async (tx) => {
    const previous = await tx.game.findUnique({ where: { id } });
    if (!previous) throw notFound("Game");
    const old = readGameConfig(previous.ranks, previous.name);
    const config = { ...old, ...settings, ...(ranks ? { ranks: reviseRanks(old.ranks, ranks) } : {}), ...(positions ? { positions } : {}) };
    // Keep saved player and standing reserve ranks current without touching historical solo signups.
    for (const before of old.ranks) {
      const after = config.ranks.find((r) => r.id === before.id);
      if (!after || after.name === before.name) continue;
      await tx.player.updateMany({ where: { gameId: id, inGameRank: before.name }, data: { inGameRank: after.name } });
      await tx.reservePlayer.updateMany({ where: { player: { gameId: id }, rank: before.name }, data: { rank: after.name } });
    }
    if (name !== undefined) await tx.tournament.updateMany({ where: { gameId: id }, data: { game: name } });
    return tx.game.update({ where: { id }, data: { ...(name !== undefined ? { name } : {}), ranks: JSON.stringify(config) } });
  });
  res.json(gameView(game));
});

/** Only a game nothing uses yet can be deleted, so no ranking loses its game by accident. */
games.delete("/:id", requireAdmin, async (req, res) => {
  const id = String(req.params.id);
  const g = await prisma.game.findUnique({ where: { id }, include: { _count: { select: { players: true, teams: true, tournaments: true, guilds: true, specialSeasons: true } } } });
  if (!g) throw notFound("Game");
  const used = g._count.players + g._count.teams + g._count.tournaments + g._count.guilds + g._count.specialSeasons;
  if (used) throw fail(409, "This game is in use", "เกมนี้มีข้อมูลผู้เล่น ทีม กิลด์ ซีซัน หรือทัวร์นาเมนต์อยู่ ลบไม่ได้");
  await prisma.game.delete({ where: { id } });
  res.status(204).end();
});
