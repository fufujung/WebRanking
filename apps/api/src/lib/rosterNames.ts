import { prisma } from "./db.js";
import type { RosterName } from "./draft.js";

/**
 * The players a team is registered with in a tournament (that tournament's entry, else the
 * team's latest), with their UIDs; a team with no roster falls back to its own members.
 */
const playerFields = {
  id: true,
  name: true,
  uid: true,
  nickname: true,
  names: { select: { name: true }, orderBy: { lastSeen: "desc" as const }, take: 10 },
  readNames: { select: { text: true }, orderBy: { createdAt: "desc" as const }, take: 20 },
};

export async function rosterOf(teamId: string, tournamentId?: string): Promise<RosterName[]> {
  const entry = await prisma.tournamentEntry.findFirst({
    where: { teamId, ...(tournamentId ? { tournamentId } : {}) },
    orderBy: { createdAt: "desc" },
    select: { roster: { orderBy: { order: "asc" }, select: { uid: true, player: { select: playerFields } } } },
  });
  const named = (p: { id: string; name: string; uid: string | null; nickname: string | null; names: { name: string }[]; readNames: { text: string }[] }, uid: string | null) => ({
    playerId: p.id,
    name: p.name,
    uid,
    // Earlier in-game names and how the reader read them before (picked by a person) also count.
    aliases: [...new Set([p.nickname, ...p.names.map((n) => n.name), ...p.readNames.map((n) => n.text)].filter((n): n is string => Boolean(n)))],
  });
  if (entry?.roster.length) return entry.roster.map((r) => named(r.player, r.uid ?? r.player.uid));
  const members = await prisma.player.findMany({ where: { teamId }, select: playerFields });
  return members.map((p) => named(p, p.uid));
}
