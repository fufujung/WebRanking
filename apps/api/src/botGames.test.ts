/**
 * Game results from the broadcast bot (vMix): a "draft" key sends each game; the bracket shows a live score;
 * a finished, sure series becomes the match's result by itself (Bank, 2026-12-28), anything else waits for an organizer.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tr-botgames-test-"));
fs.writeFileSync(path.join(tmp, "test.db"), "");
process.env.DATABASE_URL = `file:${path.join(tmp, "test.db").replaceAll("\\", "/")}`;
process.env.UPLOAD_DIR = path.join(tmp, "uploads");
delete process.env.ANTHROPIC_API_KEY;
delete process.env.DISCORD_WEBHOOK_URL;
execSync("npx prisma db push --skip-generate", { stdio: "ignore", env: process.env });

const { createApp } = await import("./app.js");
const { createApiKey } = await import("./lib/apiKeys.js");
const { prisma } = await import("./lib/db.js");

let server: Server;
let base: string;
let admin: string;
let bot: string;
let reader: string;

async function call(method: string, url: string, body?: unknown, key = admin) {
  const headers: Record<string, string> = { "X-API-Key": key };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${base}/api/v1${url}`, { method, headers, body: payload });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
async function ok(method: string, url: string, body?: unknown, key = admin) {
  const res = await call(method, url, body, key);
  assert.ok(res.status < 300, `${method} ${url} → ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = (await createApiKey("test admin", "admin")).key;
  bot = (await createApiKey("vMix bot", "draft")).key;
  reader = (await createApiKey("reader", "read")).key;
});
after(async () => {
  server.close();
  await prisma.$disconnect();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

let n = 0;
const discord = () => String(100000000000000000n + BigInt(++n));
const register = (tid: string, name: string) =>
  ok("POST", `/tournaments/${tid}/registrations`, {
    teamName: name,
    captainDiscordId: discord(),
    players: [1, 2, 3].map((i) => ({ name: `${name} P${i}`, uid: `${name.length}${i}${n}`, discordId: discord() })),
  });
const bracket = (tid: string) => ok("GET", `/tournaments/${tid}/bracket`);

/** One game as the bot sends it. `names` lets a test misspell or leave out rows. */
function game(gameNo: number, a: string, b: string, winner: "A" | "B", names?: { A?: string[]; B?: string[] }) {
  const rows = (side: "A" | "B", team: string) => (names?.[side] ?? [1, 2, 3].map((i) => `${team} P${i}`)).map((name, i) => ({ side, name, pts: 10 + i, reb: 2, ast: 1, rating: 12.5, award: i === 0 && side === winner ? "MVP" : null }));
  return { teamA: a, teamB: b, gameNo, scoreA: winner === "A" ? 21 : 14, scoreB: winner === "B" ? 21 : 14, players: [...rows("A", a), ...rows("B", b)] };
}

describe("game results from the broadcast bot", () => {
  let tid: string;
  let m1: any;
  let m2: any;

  test("setup: a BO3 bracket of four teams", async () => {
    tid = (await ok("POST", "/tournaments", { name: "Live Cup", startDate: "2030-11-01T12:00:00Z", format: "SINGLE_ELIMINATION", registrationOpen: true, rosterMin: 3, rosterMax: 4, bestOf: 3 })).id;
    for (const t of ["Red", "Blue", "Gold", "Green"]) await register(tid, t);
    await ok("POST", `/tournaments/${tid}/bracket/seed`, { method: "rating" });
    await ok("POST", `/tournaments/${tid}/bracket/start`);
    const b = await bracket(tid);
    [m1, m2] = b.matches.filter((m: any) => m.round === 1);
    assert.equal(m1.bestOf, 3);
  });

  test("only admin and draft keys may send or read them; bad input is refused", async () => {
    const g = game(1, m1.teamA.name, m1.teamB.name, "A");
    assert.equal((await call("PUT", `/tournaments/${tid}/game-results/g1`, g, reader)).status, 403);
    assert.equal((await call("GET", `/tournaments/${tid}/game-results`, undefined, reader)).status, 403);
    assert.equal((await call("POST", `/tournaments/${tid}/game-results-confirm`, { slotId: m1.id }, bot)).status, 403, "the bot can't confirm results");
    assert.equal((await call("POST", `/tournaments/${tid}/bracket/matches/${m1.id}/result`, {}, bot)).status, 403, "nor record one directly");
    const bad = await call("PUT", `/tournaments/${tid}/game-results/g1`, { ...g, scoreA: -1 }, bot);
    assert.equal(bad.status, 400);
    assert.equal(bad.body.details.th, "ข้อมูลผลเกมไม่ถูกต้อง");
    assert.equal((await call("PUT", `/tournaments/${tid}/game-results/bad%20ref`, g, bot)).status, 400);
    assert.equal((await call("PUT", `/tournaments/nope/game-results/g1`, g, bot)).status, 404);
    assert.equal((await call("PUT", `/tournaments/${tid}/game-results/g1`, { ...g, imageUrl: "javascript:alert(1)" }, bot)).status, 400);
  });

  test("each game shows as a live score on the bracket; nothing is recorded and no rating moves", async () => {
    const before = (await ok("GET", "/rankings/teams")).data.map((t: any) => [t.name, t.rating]);
    // The bot names the teams the other way round: the site turns the score around to the bracket's sides.
    const g1 = await ok("PUT", `/tournaments/${tid}/game-results/g1`, game(1, m1.teamB.name, m1.teamA.name, "B"), bot);
    assert.equal(g1.slotId, m1.id);
    assert.equal(g1.flipped, true);
    assert.equal(g1.status, "PENDING");
    assert.equal(g1.series, null);
    assert.ok(g1.players.every((p: any) => p.playerId && !p.unsure), "every row is a roster player");
    let slot = (await bracket(tid)).matches.find((m: any) => m.id === m1.id);
    assert.equal(slot.status, "READY");
    assert.deepEqual(slot.live, { scoreA: 1, scoreB: 0, games: [{ number: 1, scoreA: 21, scoreB: 14 }] });
    assert.deepEqual((await ok("GET", "/rankings/teams")).data.map((t: any) => [t.name, t.rating]), before, "ratings untouched");
    assert.equal((await ok("GET", "/matches")).total, 0);
    // Sent again (a correction): replaced, not added.
    await ok("PUT", `/tournaments/${tid}/game-results/g1`, game(1, m1.teamB.name, m1.teamA.name, "B"), bot);
    const list = await ok("GET", `/tournaments/${tid}/game-results`, undefined, bot);
    assert.equal(list.pending, 1);
    assert.match(list.data[0].waiting.join(), /ยังแข่งไม่จบ BO3 \(1-0\)/);
    slot = (await bracket(tid)).matches.find((m: any) => m.id === m1.id);
    assert.equal(slot.live.scoreA, 1);
  });

  test("the game that finishes a complete, sure series records it by itself", async () => {
    await ok("PUT", `/tournaments/${tid}/game-results/g2`, game(2, m1.teamA.name, m1.teamB.name, "B"), bot);
    let slot = (await bracket(tid)).matches.find((m: any) => m.id === m1.id);
    assert.deepEqual([slot.status, slot.live.scoreA, slot.live.scoreB], ["READY", 1, 1]);
    // A picture sent as a file with the game.
    const form = new FormData();
    form.set("data", JSON.stringify(game(3, m1.teamA.name, m1.teamB.name, "A")));
    form.set("image", new Blob([fs.readFileSync(path.join(import.meta.dirname, "fixtures", "scoreboard.png"))], { type: "image/png" }), "g3.png");
    const g3 = await ok("PUT", `/tournaments/${tid}/game-results/g3`, form, bot);
    assert.match(g3.imageUrl, /^\/uploads\/.+\.png$/);
    assert.equal(g3.status, "SAVED");
    assert.ok(g3.series, "the series was recorded");
    slot = (await bracket(tid)).matches.find((m: any) => m.id === m1.id);
    assert.deepEqual([slot.status, slot.winnerId, slot.scoreA, slot.scoreB, slot.live], ["DONE", m1.teamA.id, 2, 1, null]);
    const match = await ok("GET", `/matches/${slot.matchId}`);
    assert.equal(match.source, "vmix");
    assert.deepEqual(match.games.map((g: any) => [g.scoreA, g.scoreB, g.playerStats.length]), [[21, 14, 6], [14, 21, 6], [21, 14, 6]]);
    assert.ok(match.games[2].imageUrl, "the scoreboard picture is kept");
    const p1 = match.players.find((p: any) => p.player.name === `${m1.teamA.name} P1`);
    assert.equal(p1.pts, 30, "game 1 was sent with the teams the other way round, still the same player");
    assert.equal((await ok("GET", `/tournaments/${tid}/game-results?status=SAVED`, undefined, bot)).data[0].games.length, 3);
    // Changing a recorded game must go through the website.
    const again = await call("PUT", `/tournaments/${tid}/game-results/g3`, game(3, m1.teamA.name, m1.teamB.name, "B"), bot);
    assert.equal(again.status, 409);
    assert.equal((await call("DELETE", `/tournaments/${tid}/game-results/g3`, undefined, bot)).status, 409);
  });

  test("a series with an unknown name or a missing row waits for an organizer, who confirms it", async () => {
    const [a, b] = [m2.teamA.name, m2.teamB.name];
    await ok("PUT", `/tournaments/${tid}/game-results/h1`, game(1, a, b, "A"), bot);
    await ok("PUT", `/tournaments/${tid}/game-results/h2`, game(2, a, b, "A", { B: [`${b} P1`, "zzqqxx"] }), bot);
    let slot = (await bracket(tid)).matches.find((m: any) => m.id === m2.id);
    assert.equal(slot.status, "READY", "not recorded: not sure who is who");
    assert.deepEqual([slot.live.scoreA, slot.live.scoreB], [2, 0]);
    const list = await ok("GET", `/tournaments/${tid}/game-results?status=PENDING`, undefined, admin);
    const waiting = list.data.find((x: any) => x.slot?.id === m2.id).waiting.join(" | ");
    assert.match(waiting, new RegExp(`เกม 2: ทีม ${b} มีสถิติ 2 จาก 3 คน`));
    assert.match(waiting, /เกม 2: ชื่อไม่ตรงรายชื่อทีม zzqqxx/);
    // A mistaken game can be dropped by the bot; the live score follows.
    await ok("PUT", `/tournaments/${tid}/game-results/h9`, game(3, a, b, "B"), bot);
    assert.equal((await call("DELETE", `/tournaments/${tid}/game-results/h9`, undefined, bot)).status, 204);
    slot = (await bracket(tid)).matches.find((m: any) => m.id === m2.id);
    assert.equal(slot.live.games.length, 2);

    // An unfinished series can't be confirmed from the bot's games.
    await ok("PUT", `/tournaments/${tid}/game-results/h0`, { ...game(1, a, b, "A"), gameNo: 1 }, bot);
    const early = await call("PUT", `/tournaments/${tid}/game-results/h2`, game(2, a, b, "B", { B: [`${b} P1`, "zzqqxx"] }), bot);
    assert.equal(early.status, 200);
    const refused = await call("POST", `/tournaments/${tid}/game-results-confirm`, { slotId: m2.id });
    assert.equal(refused.status, 409);
    assert.match(refused.body.details.th, /ยังไม่จบ BO3/);
    await ok("PUT", `/tournaments/${tid}/game-results/h2`, game(2, a, b, "A", { B: [`${b} P1`, "zzqqxx"] }), bot);

    const done = await ok("POST", `/tournaments/${tid}/game-results-confirm`, { slotId: m2.id });
    assert.deepEqual([done.status, done.winnerId, done.scoreA, done.scoreB], ["DONE", m2.teamA.id, 2, 0]);
    const match = await ok("GET", `/matches/${done.matchId}`);
    assert.equal(match.games[1].playerStats.length, 5, "the unsure row goes to the roster player it was matched to (the organizer can fix it on the match page)");
    assert.equal((await ok("GET", "/players?search=zzqqxx")).total, 0);
    assert.equal((await call("POST", `/tournaments/${tid}/game-results-confirm`, { slotId: m2.id })).status, 404, "nothing left to confirm");
  });

  test("a game for teams that are not playing each other is kept but never recorded", async () => {
    const r = await ok("PUT", `/tournaments/${tid}/game-results/x1`, game(1, "Nobody", "Someone", "A"), bot);
    assert.equal(r.slotId, null);
    assert.match(r.note, /ไม่พบแมตช์ในสาย/);
  });
});
