import fs from "node:fs";
import type { RequestHandler } from "express";
import { botGameRef, confirmBotGames, discardBotGame, saveBotGame, tournamentBotGames } from "../lib/botGames.js";
import { imageUpload } from "../lib/uploads.js";
import { Router } from "express";
import { adoptGame, tournamentGame } from "../lib/games.js";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { fail, HttpError, notFound } from "../lib/errors.js";
import { recomputeRatings } from "../lib/elo.js";
import { standings } from "../lib/stats.js";
import { datesInOrder, entryInput, rosterSizeOk, searchQuery, tournamentInput, tournamentStatus } from "../lib/validate.js";
import * as comp from "../lib/competition.js";
import { requireAdmin } from "../lib/apiKeys.js";
import { tournamentContacts } from "../lib/contacts.js";
import { matchInclude, matchOrder } from "../lib/selects.js";
import { syncBlacklist } from "../lib/blacklist.js";
import { syncPredictions } from "../lib/predict.js";
import { trashTournament } from "../lib/trash.js";
import { addSubstitute, confirmTeams, drawTeams, removeSignup, soloView } from "../lib/solo.js";
import { addToSeason, tournamentSeason } from "../lib/seasons.js";
import { setStories, tournamentStories } from "../lib/stories.js";
import { deleteDraft, draftRef, saveDraft, tournamentDrafts } from "../lib/drafts.js";
import { assertTwoTeamCapacity, saveSpecialTeams, specialTeamsView } from "../lib/specialTeams.js";
import { roomReady } from "../lib/notifications.js";
import { tournamentLeaders } from "../lib/leaders.js";

export const tournaments = Router();

const badDates = () => fail(400, "endDate must be on or after startDate", "วันจบต้องไม่อยู่ก่อนวันเวลาเริ่ม");
const badRoster = () => fail(400, "rosterMin must not be more than rosterMax", "จำนวนผู้เล่นขั้นต่ำต้องไม่มากกว่าขั้นสูงสุด");

tournaments.get("/", async (req, res) => {
  const q = searchQuery.extend({ status: tournamentStatus.optional(), gameId: z.string().min(1).optional(), category: z.enum(["normal", "special", "all"]).default("all") }).parse(req.query);
  const where = {
    ...(q.category === "all" ? {} : { special: q.category === "special" }),
    ...(q.status ? { status: q.status } : {}),
    ...(q.gameId ? { gameId: q.gameId } : {}),
    ...(q.search
      ? { OR: [{ name: { contains: q.search } }, { game: { contains: q.search } }, { location: { contains: q.search } }] }
      : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.tournament.findMany({
      where,
      orderBy: { startDate: "desc" },
      take: q.limit,
      skip: q.offset,
      include: { _count: { select: { entries: true, matches: true } } },
    }),
    prisma.tournament.count({ where }),
  ]);
  const data = rows.map(({ _count, ...t }) => ({ ...t, maxTeams: t.special && _count.entries <= 2 ? 2 : t.maxTeams, teamCount: _count.entries, matchCount: _count.matches }));
  res.json({ data, total, limit: q.limit, offset: q.offset });
});

tournaments.post("/", requireAdmin, async (req, res) => {
  const input = tournamentInput.parse(req.body);
  if (!datesInOrder(input)) throw badDates();
  if (!rosterSizeOk(input)) throw badRoster();
  const game = await tournamentGame(prisma, input);
  const data = { ...input, ...game };
  if (data.special || data.seasonId) data.maxTeams = 2;
  res.status(201).json(await prisma.tournament.create({ data: { ...data, ...(await tournamentSeason(prisma, data)) }, include: { season: { select: { id: true, name: true } } } }));
});

tournaments.get("/:id", async (req, res) => {
  const t = await prisma.tournament.findUnique({
    where: { id: String(req.params.id) },
    include: {
      matches: { orderBy: matchOrder, include: matchInclude },
      season: { select: { id: true, name: true } },
    },
  });
  if (!t) throw notFound("Tournament");
  const entries = await comp.entriesView(t.id);

  const byId = new Map(entries.map((e) => [e.id, e]));
  const table = standings([...byId.keys()], t.matches).map((s, i) => {
    const e = byId.get(s.teamId);
    return {
      position: i + 1,
      ...s,
      placement: e?.placement ?? null,
      team: e ? { id: e.id, name: e.name, tag: e.tag, logoUrl: e.logoUrl, rating: e.rating } : null,
    };
  });
  res.json({
    ...t,
    maxTeams: t.special && entries.length <= 2 ? 2 : t.maxTeams,
    teams: entries.sort((a, b) => (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.name.localeCompare(b.name)),
    standings: table,
  });
});

tournaments.patch("/:id", requireAdmin, async (req, res) => {
  const input = tournamentInput.partial().parse(req.body);
  const { updated, specialChanged } = await prisma.$transaction(async (tx) => {
    const existing = await tx.tournament.findUnique({
      where: { id: String(req.params.id) },
      include: { entries: { include: { roster: true } }, soloSignups: true, _count: { select: { matches: true } } },
    });
    if (!existing) throw notFound("Tournament");
    if (!datesInOrder({ ...existing, ...input })) throw badDates();
    if (!rosterSizeOk({ ...existing, ...input })) throw badRoster();
    const shapeChanged = (["format", "thirdPlaceMatch", "grandFinalReset"] as const).some((k) => input[k] !== undefined && input[k] !== existing[k]);
    if (shapeChanged && (existing.bracketStatus === "LIVE" || existing.bracketStatus === "DONE")) {
      throw fail(409, "The bracket has started; its format can no longer change", "เริ่มแข่งแล้ว เปลี่ยนรูปแบบการแข่งไม่ได้ (ต้องรีเซ็ตสายก่อน)");
    }
    if (input.game !== undefined || input.gameId !== undefined) Object.assign(input, await tournamentGame(tx, input));
    Object.assign(input, await tournamentSeason(tx, input, existing));
    const next = { ...existing, ...input };
    if (next.special && !existing.special) { input.maxTeams = 2; next.maxTeams = 2; }
    const capacityChanged = next.maxTeams !== existing.maxTeams || (next.special && !existing.special);
    if (next.special && capacityChanged && next.maxTeams !== 2) {
      throw fail(409, "Special events have two teams", "เล่นเก่งปากเก่งกำหนดความจุใหม่ได้ 2 ทีมเท่านั้น");
    }
    const occupied = existing.entries.length > 0 || existing.soloSignups.length > 0 || existing._count.matches > 0 || existing.bracketStatus === "LIVE" || existing.bracketStatus === "DONE";
    if (occupied && (["gameId", "game", "entryMode", "teamSize"] as const).some((k) => next[k] !== existing[k])) {
      throw fail(409, "Tournament has participants or results", "มีทีม ผู้สมัคร หรือผลการแข่งขันแล้ว เปลี่ยนเกม โหมดสมัคร และขนาดทีมสุ่มไม่ได้");
    }
    const started = existing.bracketStatus === "LIVE" || existing.bracketStatus === "DONE";
    if (started && (["bestOf", "finalBestOf", "lateMinutes"] as const).some((k) => next[k] !== existing[k])) {
      throw fail(409, "Scoring rules are locked", "เริ่มแข่งแล้ว เปลี่ยนกติกาคะแนนและเวลาเลทไม่ได้ ต้องรีเซ็ตสายก่อน");
    }
    const allowedStatus = existing.bracketStatus === "LIVE" ? "ONGOING" : existing.bracketStatus === "DONE" ? "COMPLETED" :
      (existing.status === "ONGOING" || (next.startDate <= new Date() && next.status === "ONGOING")) ? "ONGOING" : "UPCOMING";
    const statusChanged = next.status !== existing.status;
    if (statusChanged && next.format && next.status !== allowedStatus) {
      throw fail(409, "Use bracket lifecycle actions", "รายการที่ใช้สายต้องเริ่มหรือจบผ่านเมนูสายการแข่งขัน");
    }
    // A SOLO tournament with drawn teams may open sign-ups again for substitutes until it ends: teams and bracket stay.
    const takesSubstitutes = next.entryMode === "SOLO" && existing.entries.length > 0 && existing.bracketStatus !== "DONE" && next.status !== "COMPLETED";
    if ((statusChanged || next.registrationOpen !== existing.registrationOpen) && next.registrationOpen && !takesSubstitutes && (started || next.status === "COMPLETED")) {
      throw fail(409, "Registration cannot reopen", "รายการที่เริ่มสายหรือจบแล้วเปิดรับสมัครไม่ได้");
    }
    // Solo capacity applies to the next draw only; never discard existing sign-ups or teams.
    if (capacityChanged && next.entryMode === "SOLO" && !next.special && (started || existing.status === "COMPLETED" || existing._count.matches > 0)) {
      throw fail(409, "Solo draw limit is locked after competition starts", "เริ่มแข่งขันแล้ว ไม่สามารถเปลี่ยนจำนวนทีมสุ่มได้");
    }
    if (capacityChanged && (next.entryMode !== "SOLO" || next.special) && next.maxTeams !== null && existing.entries.length > next.maxTeams) {
      throw fail(409, "Capacity is below participation", "จำนวนทีมสูงสุดน้อยกว่าทีมหรือผู้สมัครปัจจุบัน");
    }
    if ((input.rosterMin !== undefined || input.rosterMax !== undefined) && existing.entries.some((e) =>
      (next.rosterMin > existing.rosterMin && e.roster.length < next.rosterMin) ||
      (next.rosterMax < existing.rosterMax && e.roster.length > next.rosterMax))) {
      throw fail(409, "Roster limits conflict with participants", "จำนวนผู้เล่นขั้นต่ำหรือสูงสุดขัดกับรายชื่อทีมปัจจุบัน กรุณาปรับรายชื่อก่อน");
    }
    if (next.seasonId !== existing.seasonId && next.seasonId) {
      // The event moves into a season: everyone who plays in it goes onto that season's list.
      const players = [...existing.soloSignups.map((s) => s.playerId), ...existing.entries.flatMap((e) => e.roster.map((p) => p.playerId))];
      await addToSeason(tx, next.seasonId, players);
    }
    const specialChanged = next.special !== existing.special;
    // A seeded draft no longer fits a new format: drop it so it is seeded again.
    if (shapeChanged && existing.bracketStatus === "DRAFT") {
      await tx.bracketMatch.deleteMany({ where: { tournamentId: existing.id } });
      await tx.tournamentEntry.updateMany({ where: { tournamentId: existing.id }, data: { seed: null } });
      return { updated: await tx.tournament.update({ where: { id: existing.id }, data: { ...input, bracketStatus: "NONE" } }), specialChanged };
    }
    return { updated: await tx.tournament.update({ where: { id: existing.id }, data: input }), specialChanged };
  });
  await adoptGame(updated.id);
  // Moving an event in or out of the special list moves its results between the two ratings.
  if (specialChanged) await recomputeRatings();
  await syncPredictions(updated.id);
  res.json(updated);
});

tournaments.delete("/:id", requireAdmin, async (req, res) => {
  // Kept in the trash for 30 days (picks are refunded), see lib/trash.ts.
  await trashTournament(String(req.params.id));
  res.status(204).end();
});

tournaments.get("/:id/special-teams", requireAdmin, async (req, res) => {
  res.json(await specialTeamsView(String(req.params.id)));
});
tournaments.put("/:id/special-teams", requireAdmin, async (req, res) => {
  const id = String(req.params.id);
  const view = await saveSpecialTeams(id, req.body);
  await syncPredictions(id);
  res.json(view);
});

/** Registers a team in the tournament, or updates its final placement. */
tournaments.post("/:id/entries", requireAdmin, async (req, res) => {
  const input = entryInput.parse(req.body);
  const [tournament, team] = await Promise.all([
    prisma.tournament.findUnique({ where: { id: String(req.params.id) } }),
    prisma.team.findUnique({ where: { id: input.teamId } }),
  ]);
  if (!tournament) throw notFound("Tournament");
  if (!team) throw notFound("Team");
  const exists = await prisma.tournamentEntry.findUnique({ where: { tournamentId_teamId: { tournamentId: tournament.id, teamId: team.id } } });
  if (!exists && tournament.special && await prisma.tournamentEntry.count({ where: { tournamentId: tournament.id } }) >= 2) {
    throw fail(409, "Special events have two teams", "เล่นเก่งปากเก่งมีได้ 2 ทีมเท่านั้น");
  }
  if (!exists && (tournament.bracketStatus === "LIVE" || tournament.bracketStatus === "DONE")) {
    throw fail(409, "The bracket has started; new teams cannot join", "เริ่มแข่งแล้ว เพิ่มทีมใหม่ไม่ได้");
  }
  if (!exists && tournament.bracketStatus === "DRAFT") {
    // The seeded draft no longer has every team: it must be seeded again.
    await prisma.$transaction([
      prisma.bracketMatch.deleteMany({ where: { tournamentId: tournament.id } }),
      prisma.tournamentEntry.updateMany({ where: { tournamentId: tournament.id }, data: { seed: null } }),
      prisma.tournament.update({ where: { id: tournament.id }, data: { bracketStatus: "NONE" } }),
    ]);
  }
  const entry = await prisma.$transaction(async (tx) => {
    await assertTwoTeamCapacity(tx, tournament.id, [team.id]);
    return tx.tournamentEntry.upsert({
    where: { tournamentId_teamId: { tournamentId: tournament.id, teamId: team.id } },
    create: { tournamentId: tournament.id, teamId: team.id, placement: input.placement ?? null },
    update: input.placement === undefined ? {} : { placement: input.placement },
    });
  });
  await syncPredictions(tournament.id);
  res.status(201).json(entry);
});

tournaments.delete("/:id/entries/:teamId", requireAdmin, async (req, res) => {
  const { id, teamId } = z.object({ id: z.string(), teamId: z.string() }).parse(req.params);
  await comp.withdraw(id, teamId);
  await bracketChanged(id);
  res.status(204).end();
});

// ---------- Registration and rosters ----------

/** A team signs up with its roster. Needs registration to be open, unless override is true. */
tournaments.post("/:id/registrations", requireAdmin, async (req, res) => {
  const entry = await comp.register(String(req.params.id), req.body);
  await adoptGame(String(req.params.id));
  await syncPredictions(String(req.params.id));
  res.status(201).json(entry);
});

/** Replaces a team's roster (and optionally its captain). Locked once the first match starts, unless override is true. */
tournaments.put("/:id/entries/:teamId/roster", requireAdmin, async (req, res) => {
  const entry = await comp.setRoster(String(req.params.id), String(req.params.teamId), req.body);
  await adoptGame(String(req.params.id));
  res.json(entry);
});

// ---------- Solo sign-ups and the team draw ----------

/** Organizers: each team's players with their Facebook, also the ones hidden from teammates. Never public. */
tournaments.get("/:id/contacts", requireAdmin, async (req, res) => {
  res.json({ data: await tournamentContacts(String(req.params.id)) });
});
tournaments.get("/:id/solo", async (req, res) => {
  res.json(await soloView(String(req.params.id)));
});

/** Proposes balanced teams from the sign-ups (nothing is saved). */
tournaments.post("/:id/solo/draw", requireAdmin, async (req, res) => {
  res.json(await drawTeams(String(req.params.id)));
});

/** Saves the drawn teams as registered teams with rosters. */
tournaments.post("/:id/solo/teams", requireAdmin, async (req, res) => {
  const view = await confirmTeams(String(req.params.id), req.body);
  await adoptGame(String(req.params.id));
  await syncPredictions(String(req.params.id));
  res.json(view);
});

/** The organizer adds a player by name and UID: a sign-up before the draw, a substitute after it. */
tournaments.post("/:id/solo/substitutes", requireAdmin, async (req, res) => {
  res.status(201).json(await addSubstitute(String(req.params.id), req.body));
});

tournaments.delete("/:id/solo/:playerId", requireAdmin, async (req, res) => {
  res.json(await removeSignup(String(req.params.id), String(req.params.playerId)));
});

// ---------- Bracket ----------

/** After the bracket changes: the blacklist follows walkovers and the predictions follow results. */
async function bracketChanged(tid: string) {
  await syncBlacklist(tid);
  await syncPredictions(tid);
}

/** After a result changes: the slot is shown with its blacklist entries. */
async function slotAfter(tid: string, ref: string) {
  await bracketChanged(tid);
  const view = await comp.bracketView(tid);
  const n = /^m?(\d+)$/i.exec(ref);
  const m = view.matches.find((x) => x.id === ref || x.code === ref || (n && x.number === Number(n[1])))!;
  return comp.slotView(tid, m.id);
}

/** "ต้นเรื่อง": the event's Facebook posts, in order. */
/** Each player's totals over the tournament and the stat leaders (most points, rebounds, assists, blocks, steals). */
tournaments.get("/:id/leaders", async (req, res) => {
  const { top } = z.object({ top: z.coerce.number().int().min(1).max(50).default(5) }).parse(req.query);
  res.json(await tournamentLeaders(String(req.params.id), top));
});

tournaments.get("/:id/stories", async (req, res) => {
  res.json({ data: await tournamentStories(String(req.params.id)) });
});

/** Saves the whole list (add, remove and reorder in one go). */
tournaments.put("/:id/stories", requireAdmin, async (req, res) => {
  res.json({ data: await setStories({ tournamentId: String(req.params.id) }, req.body) });
});

/** Pick/ban drafts sent live by the broadcast bot, with the character stats they add up to. */
tournaments.get("/:id/drafts", async (req, res) => {
  res.json(await tournamentDrafts(String(req.params.id)));
});

/** Creates or replaces one game's draft. Admin keys and "draft" keys (the broadcast bot's) may send these. */
tournaments.put("/:id/drafts/:ref", async (req, res) => {
  res.json(await saveDraft(String(req.params.id), draftRef.parse(req.params.ref), req.body));
});

tournaments.delete("/:id/drafts/:ref", async (req, res) => {
  await deleteDraft(String(req.params.id), draftRef.parse(req.params.ref));
  res.status(204).end();
});

/** The broadcast bot's per-game results: admin keys and the bot's own "draft" key may read them. */
const adminOrBot: RequestHandler = (_req, res, next) => {
  const scope = res.locals.apiKey?.scope;
  if (scope !== "admin" && scope !== "draft") throw new HttpError(403, "Admin API key required");
  next();
};

tournaments.get("/:id/game-results", adminOrBot, async (req, res) => {
  const status = z.enum(["PENDING", "SAVED", "DISCARDED"]).optional().parse(req.query.status || undefined);
  res.json(await tournamentBotGames(String(req.params.id), status));
});

/**
 * One game's result from the broadcast bot (vMix): JSON, or multipart/form-data with the JSON in the field "data"
 * and the scoreboard picture in "image". Sending the same ref again updates it. Never moves ratings by itself.
 */
tournaments.put(
  "/:id/game-results/:ref",
  (req, res, next) => (req.is("multipart/form-data") ? imageUpload.single("image")(req, res, next) : next()),
  async (req, res) => {
    const ref = botGameRef.parse(req.params.ref);
    let body: unknown = req.body;
    if (req.is("multipart/form-data")) {
      try {
        body = JSON.parse(String(req.body?.data ?? "{}"));
      } catch {
        throw new HttpError(400, 'Send the game as JSON in the multipart field "data"');
      }
    }
    const saved = await saveBotGame(String(req.params.id), ref, body, req.file ? `/uploads/${req.file.filename}` : null).catch((e) => {
      // A refused game leaves no stray picture behind.
      if (req.file) fs.unlink(req.file.path, () => {});
      throw e;
    });
    if (saved.series) {
      // The series was finished and sure: it is now the bracket match's result.
      await adoptGame(String(req.params.id));
      await bracketChanged(String(req.params.id));
    }
    res.json(saved);
  },
);

tournaments.delete("/:id/game-results/:ref", async (req, res) => {
  await discardBotGame(String(req.params.id), botGameRef.parse(req.params.ref));
  res.status(204).end();
});

/** An organizer turns a match's waiting games from the bot into its result. */
tournaments.post("/:id/game-results-confirm", requireAdmin, async (req, res) => {
  const slot = await confirmBotGames(String(req.params.id), req.body);
  await adoptGame(String(req.params.id));
  await bracketChanged(String(req.params.id));
  res.json(slot);
});

tournaments.get("/:id/bracket", async (req, res) => {
  res.json(await comp.bracketView(String(req.params.id)));
});

/** Seeds the teams (by rating, at random, or by hand) and builds a bracket to review. */
tournaments.post("/:id/bracket/seed", requireAdmin, async (req, res) => {
  const b = await comp.seed(String(req.params.id), req.body);
  await bracketChanged(String(req.params.id));
  res.json(b);
});

/** Confirms the reviewed bracket: the tournament starts and registration closes. */
tournaments.post("/:id/bracket/start", requireAdmin, async (req, res) => {
  const started = await comp.start(String(req.params.id));
  await syncPredictions(String(req.params.id));
  res.json(started);
});

/** Ends a running tournament now, even with matches left unplayed. */
tournaments.post("/:id/bracket/end", requireAdmin, async (req, res) => {
  const ended = await comp.endBracket(String(req.params.id));
  await bracketChanged(String(req.params.id));
  res.json(ended);
});

tournaments.delete("/:id/bracket", requireAdmin, async (req, res) => {
  await comp.resetBracket(String(req.params.id), req.query.force === "true");
  await bracketChanged(String(req.params.id));
  res.status(204).end();
});

/** Sets the start time of a match ({ match }) or of a whole round ({ stage, round }). */
tournaments.post("/:id/bracket/schedule", requireAdmin, async (req, res) => {
  const scheduled = await comp.schedule(String(req.params.id), req.body);
  await syncPredictions(String(req.params.id));
  res.json(scheduled);
});

tournaments.get("/:id/bracket/matches/:match", async (req, res) => {
  const view = await comp.bracketView(String(req.params.id));
  const ref = String(req.params.match);
  const n = /^m?(\d+)$/i.exec(ref);
  const m = view.matches.find((x) => x.id === ref || x.code === ref || (n && x.number === Number(n[1])));
  if (!m) throw fail(404, "Bracket match not found", "ไม่พบแมตช์นี้ในสาย");
  res.json(await comp.slotView(view.tournamentId, m.id));
});

tournaments.post("/:id/bracket/matches/:match/result", requireAdmin, async (req, res) => {
  await comp.recordResult(String(req.params.id), String(req.params.match), req.body);
  await adoptGame(String(req.params.id));
  res.json(await slotAfter(String(req.params.id), String(req.params.match)));
});

tournaments.post("/:id/bracket/matches/:match/walkover", requireAdmin, async (req, res) => {
  await comp.walkover(String(req.params.id), String(req.params.match), req.body);
  res.json(await slotAfter(String(req.params.id), String(req.params.match)));
});

tournaments.post("/:id/bracket/matches/:match/reopen", requireAdmin, async (req, res) => {
  const { force } = z.object({ force: z.boolean().default(false) }).parse(req.body ?? {});
  await comp.reopenMatch(String(req.params.id), String(req.params.match), force);
  res.json(await slotAfter(String(req.params.id), String(req.params.match)));
});

tournaments.post("/:id/bracket/matches/:match/checkin", requireAdmin, async (req, res) => {
  res.json(await comp.checkIn(String(req.params.id), String(req.params.match), req.body));
});

/** The bot made the Discord room of a match: both teams get a website alert with its link. */
tournaments.post("/:id/bracket/matches/:match/room-ready", requireAdmin, async (req, res) => {
  res.json(await roomReady(String(req.params.id), String(req.params.match), req.body));
});

tournaments.post("/:id/bracket/matches/:match/dispute", requireAdmin, async (req, res) => {
  res.json(await comp.dispute(String(req.params.id), String(req.params.match), req.body ?? {}));
});
