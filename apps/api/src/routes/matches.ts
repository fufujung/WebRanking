import { Router } from "express";
import { syncBlacklist } from "../lib/blacklist.js";
import { syncPredictions } from "../lib/predict.js";
import { adoptGame } from "../lib/games.js";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { recomputeRatings } from "../lib/elo.js";
import { matchInput, pagination } from "../lib/validate.js";
import { requireAdmin } from "../lib/apiKeys.js";
import { matchInclude, matchOrder } from "../lib/selects.js";
import { getMatch, saveMatch } from "../lib/matchWrite.js";
import { recordResult, slotOfMatch } from "../lib/competition.js";
import { fail } from "../lib/errors.js";
import { keepMatchPicture } from "../lib/matchPictures.js";

export const matches = Router();

matches.get("/", async (req, res) => {
  const q = pagination
    .extend({
      tournamentId: z.string().optional(),
      teamId: z.string().optional(),
      /** played = newest game date first (default); created = most recently recorded first. */
      sort: z.enum(["played", "created"]).default("played"),
    })
    .parse(req.query);
  const where = {
    ...(q.tournamentId ? { tournamentId: q.tournamentId } : {}),
    ...(q.teamId ? { OR: [{ teamAId: q.teamId }, { teamBId: q.teamId }] } : {}),
  };
  const [data, total] = await Promise.all([
    prisma.match.findMany({ where, include: matchInclude, orderBy: q.sort === "created" ? { createdAt: "desc" } : matchOrder, take: q.limit, skip: q.offset }),
    prisma.match.count({ where }),
  ]);
  res.json({ data, total, limit: q.limit, offset: q.offset });
});

/** Finds the series recorded from a source reference (e.g. a Discord message id): ?ref=... */
matches.get("/by-source", async (req, res) => {
  const q = z.object({ ref: z.string().min(1) }).parse(req.query);
  const found = await prisma.match.findUnique({ where: { sourceRef: q.ref }, select: { id: true } });
  res.json({ matchId: found?.id ?? null });
});

matches.get("/:id", async (req, res) => {
  res.json(await getMatch(String(req.params.id)));
});

matches.post("/", requireAdmin, async (req, res) => {
  const input = matchInput.parse(req.body);
  const match = await saveMatch(input);
  await adoptGame(input.tournamentId);
  res.status(201).json(match);
});

/** Replaces a series (its games and scoreboards) in full. */
matches.put("/:id", requireAdmin, async (req, res) => {
  const id = String(req.params.id);
  const input = matchInput.parse(req.body);
  const slot = await slotOfMatch(id);
  if (!slot) {
    const match = await saveMatch(input, id);
    await adoptGame(input.tournamentId);
    return void res.json(match);
  }
  // A bracket series: the teams are fixed by the bracket, and a new winner moves the bracket.
  if (input.teamAId !== slot.teamAId || input.teamBId !== slot.teamBId || input.tournamentId !== slot.tournamentId) {
    throw fail(409, "This series is part of a bracket; its teams and tournament cannot change", "แมตช์นี้อยู่ในสายการแข่ง เปลี่ยนทีมหรือรายการไม่ได้");
  }
  const { scoreA, scoreB, notes, imageUrl, playedAt, source, sourceRef, games } = input;
  await recordResult(slot.tournamentId, slot.id, { scoreA, scoreB, notes, imageUrl, playedAt, source, sourceRef, games, replace: true, force: req.query.force === "true" });
  await syncBlacklist(slot.tournamentId);
  await syncPredictions(slot.tournamentId);
  res.json(await getMatch(id));
});

/**
 * Keeps a picture already uploaded to /uploads as evidence of this series (the bot sends each picture of the
 * match room before deleting it). The same picture (by content) is kept once: a duplicate's new upload is removed.
 */
matches.post("/:id/pictures", requireAdmin, async (req, res) => {
  const id = String(req.params.id);
  const { url } = z.object({ url: z.string().regex(/^\/uploads\/[\w.-]+$/) }).parse(req.body);
  res.json(await keepMatchPicture(id, url));
});

matches.delete("/:id", requireAdmin, async (req, res) => {
  if (await slotOfMatch(String(req.params.id))) {
    throw fail(409, "This series is part of a bracket; reopen the bracket match instead", "แมตช์นี้อยู่ในสายการแข่ง ให้กด “ยกเลิกผล” ที่แมตช์ในสายแทน");
  }
  await prisma.match.delete({ where: { id: String(req.params.id) } });
  await recomputeRatings();
  res.status(204).end();
});
