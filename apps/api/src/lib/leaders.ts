import { prisma } from "./db.js";
import { notFound } from "./errors.js";

/** The stats a tournament names a leader for, in the order they are shown. */
export const leaderStats = ["pts", "reb", "ast", "blk", "stl"] as const;
export type LeaderStat = (typeof leaderStats)[number];

export interface PlayerTotals {
  player: { id: string; name: string; nickname: string | null; avatarUrl: string | null };
  team: { id: string; name: string; tag: string | null; logoUrl: string | null } | null;
  games: number;
  pts: number;
  reb: number;
  blk: number;
  stl: number;
  ast: number;
  lbr: number;
  avgRating: number | null;
  mvp: number;
  svp: number;
}

/**
 * Every player's totals over all the games recorded in one tournament, and the top
 * players of each stat. Ties share a place; the one with fewer games goes first.
 */
export async function tournamentLeaders(tournamentId: string, top = 5) {
  const t = await prisma.tournament.findUnique({ where: { id: tournamentId }, select: { id: true } });
  if (!t) throw notFound("Tournament");
  const rows = await prisma.matchPlayerStat.findMany({
    where: { match: { tournamentId } },
    select: {
      pts: true, reb: true, blk: true, stl: true, ast: true, lbr: true, rating: true, award: true, teamId: true, playerId: true,
      player: { select: { id: true, name: true, nickname: true, avatarUrl: true } },
      team: { select: { id: true, name: true, tag: true, logoUrl: true } },
      match: { select: { playedAt: true } },
    },
  });
  const totals = new Map<string, PlayerTotals & { ratingSum: number; rated: number; lastPlayed: number }>();
  for (const r of rows) {
    let p = totals.get(r.playerId);
    if (!p) {
      p = { player: r.player, team: r.team, games: 0, pts: 0, reb: 0, blk: 0, stl: 0, ast: 0, lbr: 0, avgRating: null, mvp: 0, svp: 0, ratingSum: 0, rated: 0, lastPlayed: 0 };
      totals.set(r.playerId, p);
    }
    // The team a player most recently played for in this tournament.
    const played = r.match.playedAt.getTime();
    if (played >= p.lastPlayed) {
      p.team = r.team;
      p.lastPlayed = played;
    }
    p.games++;
    p.pts += r.pts;
    p.reb += r.reb;
    p.blk += r.blk;
    p.stl += r.stl;
    p.ast += r.ast;
    p.lbr += r.lbr;
    if (r.rating !== null) {
      p.ratingSum += r.rating;
      p.rated++;
    }
    if (r.award === "MVP") p.mvp++;
    if (r.award === "SVP") p.svp++;
  }
  const players: PlayerTotals[] = [...totals.values()]
    .map(({ ratingSum, rated, lastPlayed: _l, ...p }) => ({ ...p, avgRating: rated ? Math.round((ratingSum / rated) * 10) / 10 : null }))
    .sort((a, b) => b.pts - a.pts || a.games - b.games || a.player.name.localeCompare(b.player.name));
  const leaders = Object.fromEntries(
    leaderStats.map((stat) => {
      const ranked = players
        .filter((p) => p[stat] > 0)
        .sort((a, b) => b[stat] - a[stat] || a.games - b.games || a.player.name.localeCompare(b.player.name));
      let place = 0;
      const list = ranked.slice(0, top).map((p, i) => {
        if (i === 0 || ranked[i - 1][stat] !== p[stat]) place = i + 1;
        return { place, value: p[stat], perGame: Math.round((p[stat] / p.games) * 10) / 10, player: p.player, team: p.team, games: p.games };
      });
      return [stat, list];
    }),
  ) as Record<LeaderStat, { place: number; value: number; perGame: number; player: PlayerTotals["player"]; team: PlayerTotals["team"]; games: number }[]>;
  return { tournamentId, players, leaders };
}
