import test from "node:test";
import assert from "node:assert/strict";
import { sortPlayers, statValue, type PlayerTotals } from "../lib/leaderSort";

const p = (name: string, games: number, pts: number, reb: number, ast: number, avgRating: number | null = null): PlayerTotals => ({
  player: { id: name, name, nickname: null, avatarUrl: null }, team: null, games, pts, reb, blk: 0, stl: 0, ast, lbr: 0, avgRating, mvp: 0, svp: 0,
});
const list = [p("A", 6, 120, 10, 30, 18), p("B", 3, 90, 40, 5, null), p("C", 8, 100, 40, 50, 15)];
const names = (xs: PlayerTotals[]) => xs.map((x) => x.player.name).join("");

test("the stats table sorts by any column, most first, and flips", () => {
  assert.equal(names(sortPlayers(list, "pts")), "ACB");
  assert.equal(names(sortPlayers(list, "ast")), "CAB");
  assert.equal(names(sortPlayers(list, "reb")), "BCA", "a tie keeps the order the API gave");
  assert.equal(names(sortPlayers(list, "pts", { asc: true })), "BCA");
  assert.equal(names(sortPlayers(list, "avgRating")), "ACB", "no rating goes last");
});

test("per game divides the totals by games played, but not rating or MVP", () => {
  assert.equal(statValue(list[1], "pts", true), 30);
  assert.equal(names(sortPlayers(list, "pts", { perGame: true })), "BAC");
  assert.equal(statValue(list[0], "avgRating", true), 18);
  assert.equal(statValue(list[0], "games", true), 6);
});
