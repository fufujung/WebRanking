import type { TournamentLeaders } from "@/lib/types";

export type PlayerTotals = TournamentLeaders["players"][number];

export type SortKey = "games" | "pts" | "reb" | "ast" | "blk" | "stl" | "lbr" | "avgRating" | "mvp";
export const SORT_KEYS: SortKey[] = ["games", "pts", "reb", "ast", "blk", "stl", "lbr", "avgRating", "mvp"];

/** Totals can be shown as they are or per game played (rating and MVP count are never divided). */
export function statValue(p: PlayerTotals, key: SortKey, perGame: boolean): number {
  const raw = key === "avgRating" ? (p.avgRating ?? -1) : p[key];
  if (!perGame || key === "games" || key === "avgRating" || key === "mvp" || p.games === 0) return raw;
  return Math.round((raw / p.games) * 10) / 10;
}

/** Players sorted by one column, highest first unless `asc`; ties keep the points order the API gave. */
export function sortPlayers(players: PlayerTotals[], key: SortKey, opts: { asc?: boolean; perGame?: boolean } = {}): PlayerTotals[] {
  const dir = opts.asc ? 1 : -1;
  return players
    .map((p, i) => ({ p, i }))
    .sort((a, b) => dir * (statValue(a.p, key, Boolean(opts.perGame)) - statValue(b.p, key, Boolean(opts.perGame))) || a.i - b.i)
    .map((x) => x.p);
}
