import { Router } from "express";
import { z } from "zod";
import { requireAdmin } from "../lib/apiKeys.js";
import { discordId } from "../lib/members.js";
import { notFound } from "../lib/errors.js";
import { leaveSolo, nameOwnTeam, signUp, ranksOf } from "../lib/solo.js";
import { setOwnPosition } from "../lib/players.js";
import { saveRegistrationProfile } from "../lib/playerRegistration.js";
import { register, rosterLock } from "../lib/competition.js";
import { adoptGame } from "../lib/games.js";
import { syncPredictions } from "../lib/predict.js";
import { checkReserve, joinReserve, leaveReserve, myReserve, myReserves } from "../lib/special.js";
import { acceptInvite, cancelInvite, createGuild, declineInvite, editGuild, inviteToGuild, kickFromGuild, leaveGuild, passLeader } from "../lib/guilds.js";
import { createTeam, inviteInfo, joinTeam, kickMember, leaveTeam, makeCaptain, memberView, resetInvite } from "../lib/teamSelf.js";
import { prisma } from "../lib/db.js";
import { listFor, markRead, unreadCount } from "../lib/notifications.js";
import { contactsOf, myContact, myTeams, saveContact, teammates, withFacebook } from "../lib/contacts.js";

/**
 * A logged-in player's own page and team, on behalf of their Discord account.
 * Admin key only: the website (or the bot) checks who the visitor is, these routes check what they own.
 */
export const members = Router();
members.use(requireAdmin);

const who = (id: unknown) => discordId.parse(String(id));

members.get("/invites/:code", async (req, res) => {
  res.json(await inviteInfo(String(req.params.code)));
});
members.get("/:discordId", async (req, res) => {
  res.json({ data: await memberView(who(req.params.discordId)) });
});
members.get("/:discordId/registrations", async (req, res) => {
  const id = who(req.params.discordId);
  const { gameId } = z.object({ gameId: z.string().min(1).max(40).optional() }).parse(req.query);
  const tournament = gameId ? { gameId: gameId === "unassigned" ? null : gameId } : {};
  const select = { id: true, name: true, status: true, startDate: true, gameId: true, entryMode: true } as const;
  const [signups, entries] = await Promise.all([
    prisma.soloSignup.findMany({ where: { tournament, OR: [{ discordId: id }, { player: { discordId: id } }] }, select: { tournament: { select: { ...select, _count: { select: { entries: true } } } } } }),
    prisma.tournamentEntry.findMany({ where: { tournament, OR: [{ captainDiscordId: id }, { roster: { some: { OR: [{ discordId: id }, { player: { discordId: id } }] } } }] }, select: { tournament: { select: { ...select, bracketStatus: true } }, team: { select: { name: true } }, placement: true, captainDiscordId: true, roster: { orderBy: { order: "asc" }, select: { discordId: true, player: { select: { id: true, name: true, nickname: true, avatarUrl: true, role: true, inGameRank: true, discordId: true } } } } } }),
  ]);
  type RosterMember = { id: string; name: string; nickname: string | null; avatarUrl: string | null; role: string | null; inGameRank: string | null; discordId: string | null; isMe: boolean; facebook: string | null; facebookUrl: string | null };
  type Registration = Omit<(typeof entries)[number]["tournament"], "bracketStatus"> & { isCaptain: boolean; canNameTeam: boolean; teamName: string | null; placement: number | null; assignment: "WAITING" | "ASSIGNED" | "RESERVE" | null; roster: RosterMember[] };
  const data = new Map<string, Registration>();
  for (const { tournament: { _count, ...t } } of signups) {
    data.set(t.id, { ...t, isCaptain: false, canNameTeam: false, teamName: null, placement: null, assignment: _count.entries ? "RESERVE" : "WAITING", roster: [] });
  }
  // Solo signups are the competition-specific position/rank snapshots, not the mutable profile.
  const soloIds = entries.filter((e) => e.tournament.entryMode === "SOLO").map((e) => e.tournament.id);
  const snapshots = soloIds.length ? await prisma.soloSignup.findMany({ where: { tournamentId: { in: soloIds } }, select: { tournamentId: true, playerId: true, position: true, rank: true } }) : [];
  const byPlayer = new Map(snapshots.map((s) => [`${s.tournamentId}:${s.playerId}`, s]));
  for (const entry of entries) {
    const t = entry.tournament;
    const solo = t.entryMode === "SOLO";
    const isTeammate = entry.roster.some((r) => r.discordId === id || r.player.discordId === id);
    if (solo && !isTeammate) continue; // A captain reference alone must not expose private contacts.
    // Teammates see each other's Facebook (unless hidden), so the team can talk outside Discord too.
    const contacts = new Map((await withFacebook(entry.roster, id)).map((c) => [c.playerId, c]));
    const roster = entry.roster.map((r) => {
      const snapshot = solo ? byPlayer.get(`${t.id}:${r.player.id}`) : undefined;
      const c = contacts.get(r.player.id);
      return { ...r.player, role: snapshot?.position ?? r.player.role, inGameRank: snapshot?.rank ?? r.player.inGameRank, discordId: r.discordId ?? r.player.discordId, isMe: r.discordId === id || r.player.discordId === id, facebook: c?.facebook ?? null, facebookUrl: c?.facebookUrl ?? null };
    });
    const { bracketStatus, ...shown } = t;
    const isCaptain = entry.captainDiscordId === id;
    // Drawn SOLO teams are named by their captain until the first match starts (the roster lock).
    const canNameTeam = solo && isCaptain && !rosterLock({ bracketStatus }, await prisma.bracketMatch.findMany({ where: { tournamentId: t.id }, select: { scheduledAt: true, outcome: true } })).locked;
    data.set(t.id, { ...shown, isCaptain, canNameTeam, teamName: entry.team.name, placement: entry.placement, assignment: solo ? "ASSIGNED" : null, roster });
  }
  res.json({ data: [...data.values()].sort((a, b) => b.startDate.getTime() - a.startDate.getTime()) });
});
members.post("/:discordId/teams", async (req, res) => {
  res.status(201).json(await createTeam(who(req.params.discordId), req.body));
});
members.post("/:discordId/join", async (req, res) => {
  res.json(await joinTeam(who(req.params.discordId), req.body));
});
members.post("/:discordId/leave", async (req, res) => {
  res.json(await leaveTeam(who(req.params.discordId), req.body));
});
members.post("/:discordId/kick", async (req, res) => {
  res.json(await kickMember(who(req.params.discordId), req.body));
});
members.post("/:discordId/captain", async (req, res) => {
  res.json(await makeCaptain(who(req.params.discordId), req.body));
});
members.post("/:discordId/invite", async (req, res) => {
  res.json(await resetInvite(who(req.params.discordId), req.body));
});

/** Sets the position (GUARD, FORWARD, CENTER or ALL) of the member's characters, or of one with playerId. */
members.post("/:discordId/position", async (req, res) => {
  res.json(await setOwnPosition(who(req.params.discordId), req.body));
});

members.post("/:discordId/player-profile", async (req, res) => {
  res.json(await saveRegistrationProfile(who(req.params.discordId), req.body));
});

members.get("/:discordId/player-ranks", async (req, res) => {
  who(req.params.discordId);
  const { gameId } = z.object({ gameId: z.string().min(1).optional() }).parse(req.query);
  res.json({ data: await ranksOf({ gameId: gameId ?? null }) });
});

members.post("/:discordId/tournaments/:tournamentId/join", async (req, res) => {
  const id = String(req.params.tournamentId);
  const entry = await register(id, req.body, who(req.params.discordId));
  await adoptGame(id);
  await syncPredictions(id);
  res.json(entry);
});

members.post("/:discordId/solo/:tournamentId/join", async (req, res) => {
  const discordId = who(req.params.discordId);
  res.json(await signUp(discordId, String(req.params.tournamentId), req.body, true));
});

/** Organizers: the contacts (own or substitute Facebook, phone) of many Discord accounts at once, e.g. for the substitute list. A read only. */
const contactIds = z.object({ ids: z.array(discordId).max(500) });
members.post("/contacts", async (req, res) => {
  const { ids } = contactIds.parse(req.body ?? {});
  const contacts = await contactsOf(ids, false);
  res.json({ data: Object.fromEntries(contacts) });
});

/**
 * The member's own Facebook for teammates (เพื่อนร่วมทีมเห็น, ซ่อนได้). Teammates of a tournament team
 * get it through /registrations and /teams; it never appears on public routes.
 */
members.get("/:discordId/contact", async (req, res) => {
  res.json({ data: await myContact(who(req.params.discordId)) });
});
members.put("/:discordId/contact", async (req, res) => {
  res.json({ data: await saveContact(who(req.params.discordId), req.body) });
});
/** The member's teams in tournaments not finished yet, with each teammate's Facebook (for Discord). */
members.get("/:discordId/teams", async (req, res) => {
  res.json({ data: await myTeams(who(req.params.discordId)) });
});
/** The member's team in one tournament with teammates' Facebook; 403 when they are not on a team there. */
members.get("/:discordId/tournaments/:tournamentId/team", async (req, res) => {
  res.json({ data: await teammates(who(req.params.discordId), String(req.params.tournamentId)) });
});

/** The member's website alerts about their matches (newest first, at most 50) and the unread count. */
/** The captain of a drawn SOLO team gives it a name, until the first match starts. */
members.put("/:discordId/tournaments/:tournamentId/team-name", async (req, res) => {
  res.json({ data: await nameOwnTeam(who(req.params.discordId), String(req.params.tournamentId), req.body) });
});

members.get("/:discordId/notifications", async (req, res) => {
  res.json(await listFor(who(req.params.discordId)));
});
members.get("/:discordId/notifications/unread", async (req, res) => {
  res.json(await unreadCount(who(req.params.discordId)));
});
/** Marks alerts read: { ids } for some, nothing for all. Only the member's own alerts change. */
members.post("/:discordId/notifications/read", async (req, res) => {
  res.json(await markRead(who(req.params.discordId), req.body));
});

/** Signs up alone for a SOLO tournament with position and rank (again to change them). */
members.post("/:discordId/solo/:tournamentId", async (req, res) => {
  res.json(await signUp(who(req.params.discordId), String(req.params.tournamentId), req.body));
});
members.delete("/:discordId/solo/:tournamentId", async (req, res) => {
  res.json(await leaveSolo(who(req.params.discordId), String(req.params.tournamentId)));
});

/** The "เล่นเก่งปากเก่ง" substitutes, season by season: the member's own sign-up (with their own contact details and seasons), join or edit, and leave. */
const gameQuery = z.object({ gameId: z.string().trim().min(1).max(40).optional() });
const leaveQuery = gameQuery.extend({ seasonId: z.string().trim().min(1).max(40).optional() });
/** The member's sign-up in one game (?gameId=, default: the busiest game). */
members.get("/:discordId/reserve", async (req, res) => {
  res.json({ data: await myReserve(who(req.params.discordId), gameQuery.parse(req.query).gameId) });
});
/** All the member's sign-ups, one per game. */
members.get("/:discordId/reserves", async (req, res) => {
  res.json({ data: await myReserves(who(req.params.discordId)) });
});
members.post("/:discordId/reserve", async (req, res) => {
  res.json({ data: await joinReserve(who(req.params.discordId), req.body) });
});
/** Checks the form without saving it, rank optional: the bot asks for the rank after the form. */
members.post("/:discordId/reserve/check", async (req, res) => {
  await checkReserve(who(req.params.discordId), req.body);
  res.status(204).end();
});
/** ?seasonId= leaves one season and keeps the details; without it the member leaves the list altogether. */
members.delete("/:discordId/reserve", async (req, res) => {
  const q = leaveQuery.parse(req.query);
  await leaveReserve(who(req.params.discordId), q.gameId, q.seasonId);
  res.status(204).end();
});

/** Guilds: anyone starts one; the leader invites by UID, edits, kicks and hands over; invited players accept or decline. */
const guildActions = {
  create: createGuild,
  edit: editGuild,
  invite: inviteToGuild,
  "cancel-invite": cancelInvite,
  accept: acceptInvite,
  decline: declineInvite,
  leave: leaveGuild,
  kick: kickFromGuild,
  leader: passLeader,
} as const;
members.post("/:discordId/guild/:action", async (req, res) => {
  const action = guildActions[String(req.params.action) as keyof typeof guildActions];
  if (!action) throw notFound("Guild action");
  res.status(req.params.action === "create" ? 201 : 200).json(await action(who(req.params.discordId), req.body));
});
