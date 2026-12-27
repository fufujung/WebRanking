import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

// Isolated database and upload folder for this test run.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tr-api-test-"));
fs.writeFileSync(path.join(tmp, "test.db"), "");
process.env.DATABASE_URL = `file:${path.join(tmp, "test.db").replaceAll("\\", "/")}`;
process.env.UPLOAD_DIR = path.join(tmp, "uploads");
process.env.CORS_ORIGINS = "https://my-site.example";
delete process.env.ANTHROPIC_API_KEY;
execSync("npx prisma db push --skip-generate", { stdio: "ignore", env: process.env });

const { createApp } = await import("./app.js");
const { createApiKey, noteUse } = await import("./lib/apiKeys.js");
const { prisma } = await import("./lib/db.js");
const { eloDelta } = await import("./lib/elo.js");
const { imageReader } = await import("./lib/extract.js");
const { closeReader } = await import("./lib/ocr.js");

let server: Server;
let base: string;
let admin: string;
let reader: string;

async function call(method: string, url: string, body?: unknown, key: string | null = admin) {
  const headers: Record<string, string> = {};
  if (key) headers["X-API-Key"] = key;
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (typeof body === "string") {
    headers["Content-Type"] = "application/json";
    payload = body;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + url, { method, headers, body: payload });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json, headers: res.headers };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = (await createApiKey("test admin", "admin")).key;
  reader = (await createApiKey("test reader", "read")).key;
});

after(async () => {
  await closeReader();
  server.close();
  await prisma.$disconnect();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("elo", () => {
  test("equal ratings: win gives +16, loss -16", () => {
    assert.deepEqual(eloDelta(1000, 1000, 1), [16, -16]);
  });
  test("draw between equal teams changes nothing", () => {
    assert.deepEqual(eloDelta(1000, 1000, 0.5), [0, -0]);
  });
  test("upset win pays more than an expected win", () => {
    assert.ok(eloDelta(900, 1100, 1)[0] > eloDelta(1100, 900, 1)[0]);
  });
});

describe("auth", () => {
  test("a key's last-used time is written at most once a minute, not on every request", () => {
    const t = 1_000_000_000_000;
    assert.equal(noteUse("throttle-test", t), true);
    assert.equal(noteUse("throttle-test", t + 59_000), false);
    assert.equal(noteUse("throttle-test", t + 60_000), true);
    assert.equal(noteUse("another-key", t + 1), true);
  });
  test("public endpoints need no key", async () => {
    assert.equal((await call("GET", "/health", undefined, null)).status, 200);
    assert.equal((await call("GET", "/openapi.json", undefined, null)).status, 200);
  });
  test("missing key is 401", async () => {
    assert.equal((await call("GET", "/api/v1/teams", undefined, null)).status, 401);
  });
  test("wrong key is 401", async () => {
    assert.equal((await call("GET", "/api/v1/teams", undefined, "trk_nope")).status, 401);
  });
  test("Bearer header works", async () => {
    const res = await fetch(`${base}/api/v1/teams`, { headers: { Authorization: `Bearer ${reader}` } });
    assert.equal(res.status, 200);
  });
  test("read key can read but not write", async () => {
    assert.equal((await call("GET", "/api/v1/teams", undefined, reader)).status, 200);
    assert.equal((await call("POST", "/api/v1/teams", { name: "X" }, reader)).status, 403);
  });
  test("read key cannot manage keys", async () => {
    assert.equal((await call("GET", "/api/v1/keys", undefined, reader)).status, 403);
  });
  test("CORS allows configured origin only", async () => {
    const ok = await fetch(`${base}/health`, { headers: { Origin: "https://my-site.example" } });
    assert.equal(ok.headers.get("access-control-allow-origin"), "https://my-site.example");
    const bad = await fetch(`${base}/health`, { headers: { Origin: "https://evil.example" } });
    assert.equal(bad.headers.get("access-control-allow-origin"), null);
  });
});

describe("tournament flow", () => {
  const ids: Record<string, string> = {};

  test("create teams, reject duplicates and bad input", async () => {
    for (const name of ["Alpha", "Bravo", "Charlie"]) {
      const res = await call("POST", "/api/v1/teams", { name, tag: name.slice(0, 3).toUpperCase() });
      assert.equal(res.status, 201);
      assert.equal(res.body.rating, 1000);
      ids[name] = res.body.id;
    }
    assert.equal((await call("POST", "/api/v1/teams", { name: "Alpha" })).status, 409);
    assert.equal((await call("POST", "/api/v1/teams", { name: "  " })).status, 400);
    assert.equal((await call("POST", "/api/v1/teams", { name: "Z", logoUrl: "javascript:alert(1)" })).status, 400);
    assert.equal((await call("POST", "/api/v1/teams", "{bad json")).status, 400);
  });

  test("search teams for the dropdown", async () => {
    const res = await call("GET", "/api/v1/teams?search=br");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.map((t: any) => t.name), ["Bravo"]);
    const lower = await call("GET", "/api/v1/teams?search=ALPHA");
    assert.equal(lower.body.data.length, 1, "search is case-insensitive");
  });

  test("create players on teams", async () => {
    for (const [name, team] of [["a1", "Alpha"], ["a2", "Alpha"], ["b1", "Bravo"], ["c1", "Charlie"], ["free", null]] as const) {
      const res = await call("POST", "/api/v1/players", { name, teamId: team ? ids[team] : null });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      ids[name] = res.body.id;
    }
    assert.equal((await call("POST", "/api/v1/players", { name: "x", teamId: "missing" })).status, 400);
    const roster = await call("GET", `/api/v1/players?teamId=${ids.Alpha}`);
    assert.equal(roster.body.total, 2);
  });

  test("create tournament and validate dates", async () => {
    assert.equal(
      (await call("POST", "/api/v1/tournaments", { name: "Bad", startDate: "2026-05-02", endDate: "2026-05-01" })).status,
      400,
    );
    assert.equal((await call("POST", "/api/v1/tournaments", { name: "No date" })).status, 400);
    const res = await call("POST", "/api/v1/tournaments", { name: "Cup", game: "Valorant", startDate: "2026-05-01" });
    assert.equal(res.status, 201);
    assert.equal(res.body.status, "UPCOMING");
    ids.cup = res.body.id;
    const patched = await call("PATCH", `/api/v1/tournaments/${ids.cup}`, { endDate: "2026-04-01" });
    assert.equal(patched.status, 400, "end before existing start is rejected on update too");
  });

  /** A scoreboard row with every stat set to n. */
  const row = (side: "A" | "B", who: Record<string, unknown>, n = 1, extra: Record<string, unknown> = {}) => ({
    side, pts: n, reb: n, blk: n, stl: n, ast: n, lbr: n, ...who, ...extra,
  });

  test("match validation", async () => {
    const base = { tournamentId: ids.cup, teamAId: ids.Alpha, teamBId: ids.Bravo, scoreA: 2, scoreB: 0 };
    const post = (body: unknown) => call("POST", "/api/v1/matches", body);
    assert.equal((await post({ ...base, teamBId: ids.Alpha })).status, 400);
    assert.equal((await post({ ...base, scoreA: -1 })).status, 400);
    assert.equal((await post({ ...base, scoreA: undefined, scoreB: undefined })).status, 400, "needs a series score or games");
    assert.equal((await post({ ...base, tournamentId: "nope" })).status, 404);
    assert.equal((await post({ ...base, teamAId: "nope" })).status, 404);
    assert.equal((await post({ ...base, teamAId: undefined })).status, 400, "team A is required");
    assert.equal((await post({ ...base, teamAId: undefined, teamBId: undefined, teamAName: "x y", teamBName: "X-Y" })).status, 400, "same name twice");
    const game = (players: unknown[]) => ({ ...base, games: [{ scoreA: 21, scoreB: 10, players }] });
    assert.equal((await post(game([{ side: "A" }]))).status, 400, "a row needs a player");
    assert.equal((await post(game([row("C" as "A", { playerId: ids.a1 })]))).status, 400, "side must be A or B");
    assert.equal((await post(game([row("A", { playerId: ids.a1 }), row("B", { playerId: ids.a1 })]))).status, 400, "same player twice in a game");
    assert.equal((await post(game([row("A", { name: "New One" }), row("A", { name: "new one" })]))).status, 400, "same name twice in a game");
    assert.equal((await post(game([row("A", { playerId: "ghost" })]))).status, 404);
    assert.equal((await post(game([row("A", { playerId: ids.a1, award: "GOAT" })]))).status, 400);
    assert.equal((await call("GET", "/api/v1/matches")).body.total, 0, "nothing saved by rejected requests");
    assert.equal((await call("GET", "/api/v1/players?search=New One")).body.total, 0, "no players created by rejected requests");
  });

  test("record a series: games, winner, ratings, auto-registration, scoreboards", async () => {
    const res = await call("POST", "/api/v1/matches", {
      tournamentId: ids.cup,
      teamAId: ids.Alpha,
      teamBId: ids.Bravo,
      round: "Final",
      playedAt: "2026-05-01T10:00:00Z",
      games: [
        {
          scoreA: 26,
          scoreB: 13,
          players: [
            row("A", { playerId: ids.a1 }, 10, { rating: 20.4, award: "MVP" }),
            row("A", { playerId: ids.a2 }, 2, { rating: 12.5 }),
            row("B", { playerId: ids.b1 }, 4, { rating: 13.1, award: "SVP" }),
            row("B", { playerId: ids.free }, 1, { rating: "" }),
          ],
        },
        { scoreA: 14, scoreB: 8, players: [row("A", { playerId: ids.a1 }, 6, { rating: 18.4 })] },
      ],
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.scoreA, 2, "series score counted from games");
    assert.equal(res.body.scoreB, 0);
    assert.equal(res.body.winnerId, ids.Alpha);
    assert.equal(res.body.ratingDeltaA, 16);
    assert.equal(res.body.ratingDeltaB, -16);
    assert.deepEqual(res.body.games.map((g: any) => [g.number, g.scoreA, g.scoreB, g.playerStats.length]), [[1, 26, 13, 4], [2, 14, 8, 1]]);
    const a1 = res.body.players.find((p: any) => p.player.id === ids.a1);
    assert.deepEqual([a1.games, a1.pts, a1.mvp, a1.avgRating], [2, 16, 1, 19.4], "series totals per player");
    assert.equal(res.body.games[0].playerStats.find((s: any) => s.playerId === ids.free).teamId, ids.Bravo, "a free agent plays for the side given");
    ids.m1 = res.body.id;

    const cup = await call("GET", `/api/v1/tournaments/${ids.cup}`);
    assert.equal(cup.body.teams.length, 2);
    assert.equal(cup.body.standings[0].team.name, "Alpha");
    assert.equal(cup.body.standings[0].points, 3);
  });

  test("tournament stat leaders: totals per player over every game, top of each stat", async () => {
    const res = await call("GET", `/api/v1/tournaments/${ids.cup}/leaders`, undefined, reader);
    assert.equal(res.status, 200, "a read key is enough");
    const a1 = res.body.players.find((p: any) => p.player.id === ids.a1);
    assert.deepEqual([a1.games, a1.pts, a1.reb, a1.ast, a1.mvp, a1.avgRating, a1.team.id], [2, 16, 16, 16, 1, 19.4, ids.Alpha]);
    assert.equal(res.body.players[0].player.id, ids.a1, "most points first");
    for (const stat of ["pts", "reb", "ast", "blk", "stl"]) {
      assert.equal(res.body.leaders[stat][0].player.id, ids.a1, stat);
      assert.equal(res.body.leaders[stat][0].value, 16);
      assert.equal(res.body.leaders[stat][0].perGame, 8);
    }
    assert.deepEqual(res.body.leaders.pts.map((l: any) => l.place), [1, 2, 3, 4]);
    const one = await call("GET", `/api/v1/tournaments/${ids.cup}/leaders?top=1`, undefined, reader);
    assert.equal(one.body.leaders.pts.length, 1);
    assert.equal((await call("GET", "/api/v1/tournaments/nope/leaders", undefined, reader)).status, 404);
  });

  test("a series score given explicitly wins over counting games", async () => {
    const res = await call("POST", "/api/v1/matches", {
      tournamentId: ids.cup, teamAId: ids.Charlie, teamBId: ids.Bravo, scoreA: 1, scoreB: 1, playedAt: "2026-05-01T09:00:00Z",
      games: [{ scoreA: 21, scoreB: 3, players: [] }],
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.winnerId, null, "1-1 is a draw");
    ids.m2 = res.body.id;
  });

  test("ratings are replayed in date order", async () => {
    // m2 (draw, 09:00) happened before m1 (10:00) even though it was recorded later.
    const teams = await call("GET", "/api/v1/rankings/teams");
    const byName = Object.fromEntries(teams.body.data.map((t: any) => [t.name, t]));
    assert.equal(byName.Alpha.rating, 1016);
    assert.equal(byName.Bravo.rating, 984);
    assert.equal(byName.Charlie.rating, 1000);
    assert.equal(teams.body.data[0].rank, 1);
    const total = teams.body.data.reduce((s: number, t: any) => s + t.rating, 0);
    assert.equal(total, 3000, "Elo is zero-sum");
  });

  test("player stats and ranking", async () => {
    const a1 = await call("GET", `/api/v1/players/${ids.a1}`);
    assert.deepEqual(
      [a1.body.stats.matches, a1.body.stats.games, a1.body.stats.wins, a1.body.stats.pts, a1.body.stats.ppg, a1.body.stats.avgRating, a1.body.stats.mvp],
      [1, 2, 2, 16, 8, 19.4, 1],
    );
    assert.equal(a1.body.recentGames.length, 2);
    assert.equal(a1.body.recentGames[0].game.number, 1);
    const free = await call("GET", `/api/v1/players/${ids.free}`);
    assert.equal(free.body.stats.losses, 1, "result follows the side played, not the current team");
    assert.equal(free.body.stats.avgRating, 0, "no rating read means no average");

    const byPts = await call("GET", "/api/v1/rankings/players?sort=pts");
    assert.equal(byPts.body.data[0].name, "a1");
    assert.equal(byPts.body.total, 5);
    const byRating = await call("GET", "/api/v1/rankings/players?sort=avgRating&minGames=1");
    assert.deepEqual(byRating.body.data.map((p: any) => p.name), ["a1", "b1", "a2", "free"]);
    assert.equal((await call("GET", "/api/v1/rankings/players?minMatches=2")).body.total, 1, "old parameter name still works");
    assert.equal((await call("GET", "/api/v1/rankings/players?sort=bogus")).status, 400);
  });

  test("edit a series flips the result and ratings", async () => {
    const res = await call("PUT", `/api/v1/matches/${ids.m1}`, {
      tournamentId: ids.cup, teamAId: ids.Alpha, teamBId: ids.Bravo,
      games: [{ scoreA: 7, scoreB: 13, players: [row("A", { playerId: ids.a1 }, 1)] }],
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.winnerId, ids.Bravo);
    assert.equal(res.body.games.length, 1);
    assert.equal(new Date(res.body.playedAt).toISOString(), "2026-05-01T10:00:00.000Z", "playedAt kept when omitted");
    const alpha = await call("GET", `/api/v1/teams/${ids.Alpha}`);
    assert.equal(alpha.body.rating, 984);
    assert.equal(alpha.body.stats.losses, 1);
    const a2 = await call("GET", `/api/v1/players/${ids.a2}`);
    assert.equal(a2.body.stats.games, 0, "old scoreboards replaced");
  });

  test("teams and players given by name are matched, or created", async () => {
    const res = await call("POST", "/api/v1/matches", {
      tournamentId: ids.cup,
      teamAName: "alpha",
      teamBName: "Pai Nai",
      source: "discord",
      sourceRef: "discord-msg-1",
      playedAt: "2026-05-02T10:00:00Z",
      games: [
        { scoreA: 21, scoreB: 12, players: [row("A", { name: "A1" }), row("A", { name: "Rookie" }), row("B", { name: "EGOIST<1>" }), row("B", { name: "b1" })] },
        { scoreA: 21, scoreB: 9, players: [row("A", { name: "rookie" }), row("B", { name: "egoist<1>" })] },
      ],
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.teamAId, ids.Alpha, "existing team matched by name, ignoring case");
    assert.equal(res.body.teamB.name, "Pai Nai", "unknown team created");
    const g1 = res.body.games[0].playerStats;
    const idOf = (name: string) => g1.find((s: any) => s.player.name === name)?.playerId;
    assert.equal(idOf("a1"), ids.a1, "existing player matched by name");
    assert.equal(idOf("b1"), ids.b1, "a player from another team can play as a substitute");
    const rookie = await call("GET", `/api/v1/players/${idOf("Rookie")}`);
    assert.equal(rookie.body.teamId, ids.Alpha, "new player joins the side's team");
    assert.equal(rookie.body.stats.games, 2, "the same new name in two games is one player");
    assert.equal((await call("GET", `/api/v1/players?teamId=${res.body.teamBId}`)).body.total, 1, "EGOIST<1> created once, b1 not moved");

    const again = await call("POST", "/api/v1/matches", { tournamentId: ids.cup, teamAName: "x", teamBName: "y", scoreA: 1, scoreB: 0, sourceRef: "discord-msg-1" });
    assert.equal(again.status, 409, "the same Discord post cannot be recorded twice");
    assert.equal(again.body.details.matchId, res.body.id);
    assert.equal((await call("GET", "/api/v1/teams?search=x")).body.total, 0, "nothing created by the rejected duplicate");
    assert.equal((await call("GET", "/api/v1/matches/by-source?ref=discord-msg-1")).body.matchId, res.body.id);
    assert.equal((await call("GET", "/api/v1/matches/by-source?ref=nope")).body.matchId, null);
    const recorded = await call("GET", "/api/v1/matches?sort=created&limit=1");
    assert.equal(recorded.body.data[0].id, res.body.id, "sort=created lists the latest recorded first, whatever its date");
    assert.equal((await call("DELETE", `/api/v1/matches/${res.body.id}`)).status, 204);
    assert.equal((await call("DELETE", `/api/v1/teams/${res.body.teamBId}`)).status, 204);
    for (const name of ["Rookie", "EGOIST<1>"]) assert.equal((await call("DELETE", `/api/v1/players/${idOf(name)}`)).status, 204);
  });

  test("placements, titles and entry removal rules", async () => {
    assert.equal((await call("POST", `/api/v1/tournaments/${ids.cup}/entries`, { teamId: ids.Bravo, placement: 1 })).status, 201);
    const ranking = await call("GET", "/api/v1/rankings/teams");
    assert.equal(ranking.body.data.find((t: any) => t.name === "Bravo").stats.titles, 1);
    assert.equal((await call("DELETE", `/api/v1/tournaments/${ids.cup}/entries/${ids.Bravo}`)).status, 409);
    assert.equal((await call("POST", `/api/v1/tournaments/${ids.cup}/entries`, { teamId: "nope" })).status, 404);
  });

  test("search across everything", async () => {
    const res = await call("GET", "/api/v1/stats/search?q=cup");
    assert.equal(res.body.tournaments.length, 1);
    const empty = await call("GET", "/api/v1/stats/search?q=");
    assert.deepEqual(empty.body, { teams: [], players: [], tournaments: [] });
  });

  test("overview totals", async () => {
    const res = await call("GET", "/api/v1/stats/overview");
    assert.deepEqual(res.body.totals, { teams: 3, players: 5, tournaments: 1, matches: 2, ongoingTournaments: 0 });
    assert.equal(res.body.upcomingTournaments.find((t: { id: string }) => t.id === ids.cup)?.teamCount, 3);
  });

  test("admin dashboard: activity per day and a to-do list, admin keys only", async () => {
    assert.equal((await call("GET", "/api/v1/stats/admin", undefined, reader)).status, 403);
    assert.equal((await call("GET", "/api/v1/stats/admin?days=3")).status, 400);
    const res = await call("GET", "/api/v1/stats/admin");
    assert.equal(res.status, 200);
    const b = res.body;
    assert.equal(b.days.length, 14);
    assert.match(b.days[13].date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(b.totals.teams, 3);
    assert.equal(b.totals.matches, 2);
    // Everything here was created during this run; the two matches were played back in May.
    assert.equal(b.days.at(-1).newPlayers, 5);
    assert.equal(b.days.at(-1).newTeams, 3);
    assert.equal(b.days.reduce((n: number, d: any) => n + d.matches, 0), 0);
    assert.deepEqual(b.week, { matches: 0, prevMatches: 0, newPlayers: 5, newTeams: 3, matchesToday: 0 });
    assert.equal(b.tiers.length, 7);
    assert.equal(b.todo.teamsWithoutLogo, 3);
    assert.equal(b.todo.playersWithoutUid, 5);
    assert.deepEqual(b.todo.readyMatches, []);
    assert.deepEqual(b.todo.disputes, []);
  });

  test("deleting matches resets ratings", async () => {
    assert.equal((await call("DELETE", `/api/v1/matches/${ids.m1}`)).status, 204);
    assert.equal((await call("DELETE", `/api/v1/matches/${ids.m1}`)).status, 404);
    assert.equal((await call("DELETE", `/api/v1/matches/${ids.m2}`)).status, 204);
    const ranking = await call("GET", "/api/v1/rankings/teams");
    assert.ok(ranking.body.data.every((t: any) => t.rating === 1000));
  });

  test("deleting a team removes it and its players stay as free agents", async () => {
    assert.equal((await call("DELETE", `/api/v1/teams/${ids.Charlie}`)).status, 204);
    const c1 = await call("GET", `/api/v1/players/${ids.c1}`);
    assert.equal(c1.body.teamId, null);
    assert.equal((await call("GET", `/api/v1/teams/${ids.Charlie}`)).status, 404);
  });
});

describe("images", () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );

  test("upload a png and serve it", async () => {
    const form = new FormData();
    form.append("image", new Blob([png], { type: "image/png" }), "shot.png");
    const res = await call("POST", "/api/v1/uploads", form);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(res.body.url, /^\/uploads\/[\w.-]+\.png$/);
    const file = await fetch(base + res.body.url);
    assert.equal(file.status, 200);
    assert.equal(Buffer.from(await file.arrayBuffer()).length, png.length);

    const team = await call("POST", "/api/v1/teams", { name: "With logo", logoUrl: res.body.url });
    assert.equal(team.status, 201);
  });

  test("reject non-images and missing files", async () => {
    const form = new FormData();
    form.append("image", new Blob(["hello"], { type: "text/plain" }), "a.txt");
    assert.equal((await call("POST", "/api/v1/uploads", form)).status, 400);
    assert.equal((await call("POST", "/api/v1/uploads", new FormData())).status, 400);
    const ro = new FormData();
    ro.append("image", new Blob([png], { type: "image/png" }), "a.png");
    assert.equal((await call("POST", "/api/v1/uploads", ro, reader)).status, 403);
  });

  test("a match keeps pictures from its Discord room, each picture once", async () => {
    const up = async (bytes: Buffer) => {
      const form = new FormData();
      form.append("image", new Blob([bytes], { type: "image/png" }), "room.png");
      return (await call("POST", "/api/v1/uploads", form)).body.url as string;
    };
    const shot = await up(png);
    const t = await call("POST", "/api/v1/tournaments", { name: "Picture Cup", startDate: "2026-05-01" });
    const m = await call("POST", "/api/v1/matches", { tournamentId: t.body.id, teamAName: "Pic A", teamBName: "Pic B", scoreA: 2, scoreB: 0, games: [{ number: 1, scoreA: 30, scoreB: 20, imageUrl: shot, players: [] }] });
    assert.equal(m.status, 201, JSON.stringify(m.body));
    // The same picture as the game screenshot (a new upload of it) is not kept again, and its copy is removed.
    const copy = await up(png);
    const dup = await call("POST", `/api/v1/matches/${m.body.id}/pictures`, { url: copy });
    assert.deepEqual(dup.body, { kept: false, duplicate: true });
    assert.equal((await fetch(base + copy)).status, 404);
    assert.equal((await fetch(base + shot)).status, 200, "the game's own picture stays");
    // A new picture is kept once.
    const other = Buffer.concat([png, Buffer.from([1, 2, 3])]);
    assert.deepEqual((await call("POST", `/api/v1/matches/${m.body.id}/pictures`, { url: await up(other) })).body, { kept: true, duplicate: false });
    assert.deepEqual((await call("POST", `/api/v1/matches/${m.body.id}/pictures`, { url: await up(other) })).body, { kept: false, duplicate: true });
    const got = await call("GET", `/api/v1/matches/${m.body.id}`);
    assert.equal(got.body.pictures.length, 1);
    // Only /uploads addresses, only with the admin key, only for a real match.
    assert.equal((await call("POST", `/api/v1/matches/${m.body.id}/pictures`, { url: "https://evil.test/x.png" })).status, 400);
    assert.equal((await call("POST", `/api/v1/matches/${m.body.id}/pictures`, { url: "/uploads/../secret" })).status, 400);
    assert.equal((await call("POST", `/api/v1/matches/${m.body.id}/pictures`, { url: shot }, reader)).status, 403);
    assert.equal((await call("POST", `/api/v1/matches/nope/pictures`, { url: shot })).status, 404);
  });

  test("reject oversized images", async () => {
    const form = new FormData();
    form.append("image", new Blob([Buffer.alloc(9 * 1024 * 1024)], { type: "image/png" }), "big.png");
    assert.equal((await call("POST", "/api/v1/uploads", form)).status, 413);
  });

  test("without an AI key, images are read by the free number reader", async () => {
    assert.deepEqual((await call("GET", "/api/v1/extract/status")).body, { enabled: true, mode: "ocr" });
    const form = new FormData();
    form.append("image", new Blob([png], { type: "image/png" }), "shot.png");
    const up = await call("POST", "/api/v1/uploads", form);
    const notScoreboard = await call("POST", "/api/v1/extract/series", { imageUrls: [up.body.url] });
    assert.equal(notScoreboard.status, 422, JSON.stringify(notScoreboard.body));
    assert.match(notScoreboard.body.details.th, /อ่านสกอร์บอร์ดจากรูปไม่ได้/);

    // A real scoreboard picture comes back as a draft to review, with every stat filled.
    const board = new FormData();
    board.append("image", new Blob([fs.readFileSync(new URL("./fixtures/scoreboard.png", import.meta.url))], { type: "image/png" }), "board.png");
    const boardUp = await call("POST", "/api/v1/uploads", board);
    const read = await call("POST", "/api/v1/extract/series", { imageUrls: [boardUp.body.url], text: "Home 1-0 Away" });
    assert.equal(read.status, 200, JSON.stringify(read.body));
    const game = read.body.draft.games[0];
    assert.deepEqual([read.body.draft.scoreA, read.body.draft.scoreB, game.scoreA, game.scoreB], [1, 0, 29, 18]);
    assert.equal(game.players.find((p: { pts: number }) => p.pts === 14).award, "MVP");
    assert.equal((await call("POST", "/api/v1/extract/series", { imageUrls: ["/uploads/../../etc/passwd"] })).status, 404);
    assert.equal((await call("POST", "/api/v1/extract/series", { imageUrls: [] })).status, 400);
  });
});

describe("reading results from images", () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  const original = { ...imageReader };
  after(() => Object.assign(imageReader, original));

  const upload = async () => {
    const form = new FormData();
    form.append("image", new Blob([png], { type: "image/png" }), "result.png");
    return (await call("POST", "/api/v1/uploads", form)).body.url as string;
  };
  type Read = Awaited<ReturnType<typeof imageReader.read>>;
  const p = (name: string, side: "ally" | "rival", pts: number | null, award: "MVP" | "SVP" | null = null) => ({
    name, side, rating: 15.5, award, pts, reb: 1, blk: 0, stl: 0, ast: 2, lbr: 1,
  });
  /** One scoreboard as the game shows it: Ally first. */
  const board = (ally: string[], rival: string[], allyScore: number | null, rivalScore: number | null, result: "WIN" | "LOSE" | "unknown" = "unknown") => ({
    allyScore, rivalScore, result,
    players: [...ally.map((n) => p(n, "ally", 5)), ...rival.map((n) => p(n, "rival", 3))],
  });
  const fakeRead = (out: Read) => {
    imageReader.enabled = () => true;
    imageReader.read = async () => out;
  };

  test("a Discord-style post becomes a draft that saves nothing", async () => {
    const red = (await call("POST", "/api/v1/teams", { name: "Red Fox", tag: "RFX" })).body;
    const neo = (await call("POST", "/api/v1/players", { name: "Neo Tan", nickname: "neo", teamId: red.id })).body;
    await call("POST", "/api/v1/players", { name: "Mo", teamId: red.id });
    let seen: { images: number; text: string; teams: string[] } | undefined;
    imageReader.enabled = () => true;
    imageReader.read = async (images, text, ctx) => {
      seen = { images: images.length, text, teams: ctx.teams.map((t) => t.name) };
      return {
        teamA: "ignored", teamB: "ignored", seriesScoreA: 2, seriesScoreB: 1,
        games: [
          // The poster played for Blue Jay, so Ally is team B in every game.
          board(["Kai", "Lee", "Max"], ["NEO", "Mo", "Zed"], 21, 10, "WIN"),
          board(["Kai", "Lee", "Max"], ["neo", "Mo", "Zed"], 8, 21, "LOSE"),
          { ...board(["Kai", "Lee"], ["neo", "Mo", "Zed"], null, 21), players: [p("Kai", "ally", null), p("Lee", "ally", 4), p("neo", "rival", 9, "MVP")] },
        ],
        notes: "เกม 3 สกอร์ไม่ชัด",
      } satisfies Read;
    };
    const urls = [await upload(), await upload(), await upload()];
    const before = (await call("GET", "/api/v1/matches")).body.total;
    const res = await call("POST", "/api/v1/extract/series", { imageUrls: urls, text: "RFX 2 - 1 Blue Jay\nGG" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const d = res.body.draft;
    assert.deepEqual([d.teamAId, d.teamAName, d.teamBId, d.teamBName], [red.id, "Red Fox", null, "Blue Jay"], "team names come from the text");
    assert.deepEqual([d.scoreA, d.scoreB], [2, 1]);
    assert.deepEqual(d.games.map((g: any) => [g.scoreA, g.scoreB, g.imageUrl]), [[10, 21, urls[0]], [21, 8, urls[1]], [21, 0, urls[2]]], "Red Fox's registered players put it on the Rival side");
    const neoRow = d.games[0].players.find((x: any) => x.side === "A" && x.playerId === neo.id);
    assert.equal(neoRow.name, "Neo Tan", "nickname matched to the registered player");
    assert.equal(d.games[2].players.find((x: any) => x.name === "Kai").pts, 0, "unreadable numbers become 0");
    assert.equal(d.games[2].players.find((x: any) => x.award === "MVP").name, "Neo Tan");
    const w = d.warnings.join("\n");
    assert.match(w, /ทีม "Blue Jay" ยังไม่มีในเว็บ/);
    assert.match(w, /อ่านไม่ออก/);
    assert.match(w, /ผู้เล่นใหม่.*Kai/);
    assert.match(w, /ผลในข้อความ 2-1 ไม่ตรงกับเกมในรูป \(2-1\)|เกม 3: อ่านผู้เล่นทีม B ได้ 2 คน/);
    assert.equal(d.notes, "เกม 3 สกอร์ไม่ชัด");
    assert.deepEqual(seen, { images: 3, text: "RFX 2 - 1 Blue Jay\nGG", teams: seen!.teams });
    assert.ok(seen!.teams.includes("Red Fox"));
    assert.equal((await call("GET", "/api/v1/matches")).body.total, before, "nothing saved");
    assert.equal((await call("GET", "/api/v1/teams?search=Blue Jay")).body.total, 0, "no team created by reading");

    // The draft is accepted by POST /matches as it is.
    const saved = await call("POST", "/api/v1/matches", { ...d, tournamentId: (await call("GET", "/api/v1/tournaments")).body.data[0].id, sourceRef: "draft-test" });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal(saved.body.teamB.name, "Blue Jay");
    assert.equal(saved.body.winnerId, red.id);
    assert.equal((await call("DELETE", `/api/v1/matches/${saved.body.id}`)).status, 204);
  });

  test("without registered players, the series score decides which side is Ally", async () => {
    fakeRead({
      teamA: "WD", teamB: "Late", seriesScoreA: 2, seriesScoreB: 0,
      games: [board(["p1", "p2", "p3"], ["q1", "q2", "q3"], 26, 13, "WIN"), board(["q1", "q2", "q3"], ["p1", "p2", "p3"], 8, 14, "LOSE")],
      notes: "",
    });
    const res = await call("POST", "/api/v1/extract/series", { imageUrls: [await upload(), await upload()], text: "WD 2-0 Late" });
    const d = res.body.draft;
    assert.deepEqual(d.games.map((g: any) => [g.scoreA, g.scoreB]), [[26, 13], [14, 8]], "same players across games keep the same side");
    assert.ok(d.games[1].players.filter((x: any) => x.side === "A").every((x: any) => x.name.startsWith("p")));
    assert.ok(!d.warnings.some((x: string) => x.includes("ไม่ตรง")), d.warnings.join());
  });

  test("teams chosen in the form win over names in the text", async () => {
    const other = (await call("POST", "/api/v1/teams", { name: "Other" })).body;
    const red = (await call("GET", "/api/v1/teams?search=Red Fox")).body.data[0];
    fakeRead({ teamA: "", teamB: "", seriesScoreA: null, seriesScoreB: null, games: [board(["a"], ["b"], 21, 3)], notes: "" });
    const res = await call("POST", "/api/v1/extract/series", { imageUrls: [await upload()], teamAId: other.id, teamBId: red.id });
    assert.equal(res.body.draft.teamAId, other.id);
    assert.equal(res.body.draft.teamBId, red.id);
    assert.deepEqual([res.body.draft.scoreA, res.body.draft.scoreB], [1, 0], "series score counted from games when the text has none");
  });

  test("a bracket match only uses the two tournament rosters: misread names, guild tags, sides, wrong screenshot", async () => {
    const tour = (await call("POST", "/api/v1/tournaments", { name: "Roster Lock Cup", startDate: "2026-10-01" })).body;
    const one = (await call("POST", "/api/v1/teams", { name: "Lock ทีม 1" })).body;
    const two = (await call("POST", "/api/v1/teams", { name: "Lock ทีม 2" })).body;
    for (const [team, players] of [
      [one, [["DN1_leng0234", "100638445"], ["surtain.", "100928319"], ["Aomyasu", "6910450116"]]],
      [two, [["Xerneas", "101396639"], ["Pa'nin", "100592259"], ["Äkashiji", "101660446"]]],
    ] as const) {
      await call("POST", `/api/v1/tournaments/${tour.id}/entries`, { teamId: team.id });
      const r = await call("PUT", `/api/v1/tournaments/${tour.id}/entries/${team.id}/roster`, { players: players.map(([name, uid]) => ({ name, uid })), override: true });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    let known: string[] = [];
    imageReader.read = async (_images, _text, ctx) => {
      known = ctx.teams.flatMap((t) => t.players);
      return {
        teamA: "", teamB: "", seriesScoreA: null, seriesScoreB: null,
        games: [
          // What the free reader made of Bank's screenshot: ทีม 1 is Ally and lost 12-24.
          board(["DN1_leng0234", "(ON _/ANaIRIL ERY)", "OT Slyz"], ["erpess", "Pa'nin", "Aliashill"], 12, 24, "LOSE"),
          // A screenshot of another game from DN1's history.
          board(["DN1_leng0234", "BlackInwza08", "SIM_Teen"], ["C.Monarch", "HeaVenSent", "Jakkuxz"], 24, 22, "WIN"),
        ],
        notes: "",
      } satisfies Read;
    };
    const players = (await call("GET", "/api/v1/players?limit=200")).body.total;
    // The bracket lists ทีม 2 first.
    const res = await call("POST", "/api/v1/extract/series", { imageUrls: [await upload(), await upload()], text: "", teamAId: two.id, teamBId: one.id, tournamentId: tour.id });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(known.sort(), ["Aomyasu", "DN1_leng0234", "Pa'nin", "Xerneas", "surtain.", "Äkashiji"], "the reader is only told the two rosters");
    const d = res.body.draft;
    const g1 = d.games[0];
    assert.deepEqual([g1.scoreA, g1.scoreB], [24, 12], "ทีม 2 won game 1, whichever side it was on");
    const rows = (g: any, side: string) => g.players.filter((x: any) => x.side === side).map((x: any) => `${x.name} (UID ${x.uid})`).sort();
    assert.deepEqual(rows(g1, "A"), ["Pa'nin (UID 100592259)", "Xerneas (UID 101396639)", "Äkashiji (UID 101660446)"]);
    assert.deepEqual(rows(g1, "B"), ["Aomyasu (UID 6910450116)", "DN1_leng0234 (UID 100638445)", "surtain. (UID 100928319)"]);
    assert.ok(d.games.every((g: any) => g.players.every((x: any) => x.playerId)), "every row is a roster player");
    assert.equal(g1.players.find((x: any) => x.name === "Äkashiji").pts, 3, "stats stay with their row");
    const w = d.warnings.join("\n");
    assert.match(w, /^รูปเกม 2 ชื่อผู้เล่นแทบไม่ตรงกับทั้งสองทีม/);
    assert.doesNotMatch(w, /รูปเกม 1/);
    assert.doesNotMatch(w, /ผู้เล่นใหม่/);
    assert.equal((await call("GET", "/api/v1/players?limit=200")).body.total, players, "reading creates nobody");
  });

  test("a reading a person matched to a player is remembered: the next scoreboard finds them by it", async () => {
    const tour = (await call("POST", "/api/v1/tournaments", { name: "Read Name Cup", startDate: "2026-10-01" })).body;
    const one = (await call("POST", "/api/v1/teams", { name: "RN ทีม 1" })).body;
    const two = (await call("POST", "/api/v1/teams", { name: "RN ทีม 2" })).body;
    for (const [team, players] of [
      [one, [["MooPriao", "201"], ["xSEASON", "202"], ["Hee.Hom", "203"]]],
      [two, [["KIMZZ", "301"], ["ซำจั๋ง", "302"], ["PB.Hub", "303"]]],
    ] as const) {
      await call("POST", `/api/v1/tournaments/${tour.id}/entries`, { teamId: team.id });
      await call("PUT", `/api/v1/tournaments/${tour.id}/entries/${team.id}/roster`, { players: players.map(([name, uid]) => ({ name, uid })), override: true });
    }
    // The in-game names differ from the sign-ups: the reader gets junk for two of team 1, one Thai reading right for team 2.
    const g = board(["KHMI.", "olJsno", "xSEASON"], ["IKIMZZ", "rial", "EN SO"], 20, 10, "WIN");
    g.players[4] = { ...g.players[4], readings: ["rial", "ซำจั๋ง"] } as any;
    fakeRead({ teamA: "", teamB: "", seriesScoreA: null, seriesScoreB: null, games: [g], notes: "" });
    const read = async () => (await call("POST", "/api/v1/extract/series", { imageUrls: [await upload()], text: "", teamAId: one.id, teamBId: two.id, tournamentId: tour.id })).body.draft;
    const row = (d: any, readName: string) => d.games[0].players.find((x: any) => x.readName === readName);
    let d = await read();
    assert.equal(row(d, "rial").name, "ซำจั๋ง", "a Thai reading of the name counts");
    assert.equal(row(d, "rial").unsure, false);
    assert.equal(row(d, "KHMI.").unsure, true, "junk is flagged for a person to check");
    assert.deepEqual(row(d, "KHMI.").readings, ["KHMI."]);
    // A team picks who is who in Discord: KHMI. is MooPriao, olJsno is Hee.Hom.
    const id = (name: string) => d.games[0].players.find((x: any) => x.name === name)?.playerId ?? null;
    const roster = (await call("GET", `/api/v1/tournaments/${tour.id}/bracket`)).body;
    const ids = Object.fromEntries((roster.teams ?? []).flatMap((t: any) => t.roster.map((r: any) => [r.name, r.playerId])));
    const saved = await call("POST", "/api/v1/read-names", { names: [{ playerId: ids.MooPriao, readings: ["KHMI."] }, { playerId: ids["Hee.Hom"], readings: ["olJsno", "!"] }] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.saved, 2, "a reading under two letters is not kept");
    d = await read();
    assert.deepEqual([row(d, "KHMI.").name, row(d, "KHMI.").unsure], ["MooPriao", false]);
    assert.deepEqual([row(d, "olJsno").name, row(d, "olJsno").unsure], ["Hee.Hom", false]);
    assert.equal(row(d, "xSEASON").name, "xSEASON");
    assert.ok(id("MooPriao"));
    assert.doesNotMatch(d.warnings.join("\n"), /KHMI/);
    // Reading names is for the bot and organizers only.
    assert.equal((await call("POST", "/api/v1/read-names", { names: [] }, null)).status, 401);
    // A read name is never shown on the player's page.
    const page = (await call("GET", `/api/v1/players/${ids.MooPriao}`)).body;
    assert.doesNotMatch(JSON.stringify(page), /khmi/i);
  });

  test("reader errors are passed through", async () => {
    const { HttpError } = await import("./lib/errors.js");
    imageReader.read = async () => {
      throw new HttpError(422, "The image could not be read. Please enter the result manually.");
    };
    assert.equal((await call("POST", "/api/v1/extract/series", { imageUrls: [await upload()] })).status, 422);
  });
});

describe("api keys", () => {
  test("create, use and revoke a key", async () => {
    const created = await call("POST", "/api/v1/keys", { name: "partner site" });
    assert.equal(created.status, 201);
    assert.equal(created.body.scope, "read");
    assert.equal((await call("GET", "/api/v1/teams", undefined, created.body.key)).status, 200);
    const list = await call("GET", "/api/v1/keys");
    assert.ok(list.body.data.every((k: any) => !("keyHash" in k) && !("key" in k)), "secrets never listed");
    assert.equal((await call("DELETE", `/api/v1/keys/${created.body.id}`)).status, 204);
    assert.equal((await call("GET", "/api/v1/teams", undefined, created.body.key)).status, 401);
  });
});

describe("ads", () => {
  const ad = (extra: Record<string, unknown> = {}) => ({
    title: "ร้านเติมเกม",
    placement: "banner",
    imageUrl: "https://example.com/banner.png",
    linkUrl: "https://shop.example.com/promo",
    ...extra,
  });

  test("admin creates, edits and deletes an ad; readers cannot", async () => {
    assert.equal((await call("POST", "/api/v1/ads", ad(), reader)).status, 403);
    const created = await call("POST", "/api/v1/ads", ad());
    assert.equal(created.status, 201);
    assert.equal(created.body.active, true);
    assert.equal(created.body.clicks, 0);
    const id = created.body.id;
    const edited = await call("PATCH", `/api/v1/ads/${id}`, ad({ title: "โปรใหม่", placement: "popup" }));
    assert.equal(edited.status, 200);
    assert.equal(edited.body.title, "โปรใหม่");
    assert.equal(edited.body.placement, "popup");
    assert.equal((await call("PATCH", `/api/v1/ads/${id}`, ad(), reader)).status, 403);
    assert.equal((await call("DELETE", `/api/v1/ads/${id}`)).status, 204);
    assert.equal((await call("GET", `/api/v1/ads/${id}`)).status, 404);
  });

  test("input is validated", async () => {
    assert.equal((await call("POST", "/api/v1/ads", ad({ placement: "sidebar" }))).status, 400);
    assert.equal((await call("POST", "/api/v1/ads", ad({ imageUrl: "" }))).status, 400);
    assert.equal((await call("POST", "/api/v1/ads", ad({ linkUrl: "javascript:alert(1)" }))).status, 400);
    assert.equal((await call("POST", "/api/v1/ads", ad({ linkUrl: "shop.example.com" }))).status, 400);
    const backwards = ad({ startsAt: "2026-10-10T00:00:00Z", endsAt: "2026-10-09T00:00:00Z" });
    assert.equal((await call("POST", "/api/v1/ads", backwards)).status, 400);
  });

  test("live=1 only lists switched-on ads inside their dates", async () => {
    const day = 24 * 3600 * 1000;
    const iso = (offset: number) => new Date(Date.now() + offset).toISOString();
    const make = async (title: string, extra: Record<string, unknown>) => (await call("POST", "/api/v1/ads", ad({ title, placement: "card", ...extra }))).body.id;
    const ids = {
      now: await make("now", {}),
      window: await make("window", { startsAt: iso(-day), endsAt: iso(day) }),
      off: await make("off", { active: false }),
      later: await make("later", { startsAt: iso(day) }),
      over: await make("over", { endsAt: iso(-day) }),
    };
    const live = await call("GET", "/api/v1/ads?placement=card&live=1", undefined, reader);
    assert.equal(live.status, 200);
    assert.deepEqual(live.body.data.map((a: { title: string }) => a.title).sort(), ["now", "window"]);
    const all = await call("GET", "/api/v1/ads?placement=card");
    assert.equal(all.body.data.length, 5);
    assert.equal((await call("GET", "/api/v1/ads?placement=card&live=1")).body.data.every((a: { placement: string }) => a.placement === "card"), true);
    for (const id of Object.values(ids)) await call("DELETE", `/api/v1/ads/${id}`);
  });

  test("a click is counted and returns the link", async () => {
    const id = (await call("POST", "/api/v1/ads", ad())).body.id;
    assert.equal((await call("POST", `/api/v1/ads/${id}/click`, undefined, reader)).status, 403);
    const click = await call("POST", `/api/v1/ads/${id}/click`);
    assert.equal(click.status, 200);
    assert.equal(click.body.linkUrl, "https://shop.example.com/promo");
    await call("POST", `/api/v1/ads/${id}/click`);
    assert.equal((await call("GET", `/api/v1/ads/${id}`)).body.clicks, 2);
    assert.equal((await call("POST", "/api/v1/ads/missing/click")).status, 404);
    assert.equal((await call("POST", `/api/v1/ads/${id}/click`, undefined, null)).status, 401);
    await call("DELETE", `/api/v1/ads/${id}`);
  });
});

describe("misc", () => {
  test("unknown routes are JSON 404s", async () => {
    const res = await call("GET", "/api/v1/nope");
    assert.equal(res.status, 404);
    assert.equal(res.body.error, "Route not found");
  });
  test("unknown ids are 404s", async () => {
    for (const path of ["teams", "players", "tournaments", "matches"]) {
      assert.equal((await call("GET", `/api/v1/${path}/missing`)).status, 404, path);
    }
    assert.equal((await call("PATCH", "/api/v1/teams/missing", { name: "x" })).status, 404);
  });
  test("renaming a team to a name another team has is refused in Thai", async () => {
    const a = (await call("POST", "/api/v1/teams", { name: "Rename A" })).body;
    await call("POST", "/api/v1/teams", { name: "Rename B" });
    const r = await call("PATCH", `/api/v1/teams/${a.id}`, { name: "Rename B" });
    assert.equal(r.status, 409);
    assert.match(r.body.details.th, /มีทีมชื่อ "Rename B" อยู่แล้ว/);
    assert.equal((await call("PATCH", `/api/v1/teams/${a.id}`, { name: "Rename C" })).body.name, "Rename C");
  });
  test("pagination bounds are validated", async () => {
    assert.equal((await call("GET", "/api/v1/teams?limit=0")).status, 400);
    assert.equal((await call("GET", "/api/v1/teams?limit=1")).body.data.length, 1);
  });
});
