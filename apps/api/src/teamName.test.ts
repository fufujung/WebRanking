/** The captain of a drawn SOLO team names it, until the first match starts. */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tr-teamname-test-"));
fs.writeFileSync(path.join(tmp, "test.db"), "");
process.env.DATABASE_URL = `file:${path.join(tmp, "test.db").replaceAll("\\", "/")}`;
process.env.UPLOAD_DIR = path.join(tmp, "uploads");
delete process.env.ANTHROPIC_API_KEY;
delete process.env.DISCORD_WEBHOOK_URL;
execSync("npx prisma db push --skip-generate", { stdio: "ignore", env: process.env });

const { createApp } = await import("./app.js");
const { RANK_PROOF } = await import("./fixtures/rankProof.js");
const { createApiKey } = await import("./lib/apiKeys.js");
const { prisma } = await import("./lib/db.js");

let server: Server;
let base: string;
let admin: string;

async function call(method: string, url: string, body?: unknown, key = admin) {
  const headers: Record<string, string> = { "X-API-Key": key };
  let payload: string | undefined;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${base}/api/v1${url}`, { method, headers, body: payload });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function ok(method: string, url: string, body?: unknown) {
  const res = await call(method, url, body);
  assert.ok(res.status < 300, `${method} ${url} → ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = (await createApiKey("test admin", "admin")).key;
});

after(async () => {
  server.close();
  await prisma.$disconnect();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("captain names the drawn team", () => {
  let tid: string;
  const ids: { discord: string; player: string }[] = [];
  let teams: { id: string; name: string; captainDiscordId: string }[];

  before(async () => {
    const t = await ok("POST", "/tournaments", {
      name: "Name Cup", game: "Kuroko", startDate: new Date(Date.now() + 86400000).toISOString(), format: "SINGLE_ELIMINATION",
      entryMode: "SOLO", teamSize: 3, registrationOpen: true,
    });
    tid = t.id;
    const positions = ["GUARD", "FORWARD", "CENTER", "GUARD", "FORWARD", "CENTER"];
    for (let i = 0; i < 6; i++) {
      const discord = `55512000000000000${i}`;
      const player = (await ok("POST", `/players/discord/${discord}/claim`, { uid: `9120${i}`, name: `Namer${i}` })).id;
      ids.push({ discord, player });
      await ok("POST", `/members/${discord}/solo/${tid}`, { playerId: player, position: positions[i], rank: "แม่ทัพไร้มงกุฎ", rankProofUrl: RANK_PROOF });
    }
    const draw = await ok("POST", `/tournaments/${tid}/solo/draw`);
    await ok("POST", `/tournaments/${tid}/solo/teams`, { teams: draw.teams.map((x: { players: { playerId: string }[] }) => x.players.map((p) => p.playerId)), revision: draw.revision });
    teams = (await ok("GET", `/tournaments/${tid}`)).teams;
    // Another team elsewhere already uses this name.
    await ok("POST", "/teams", { name: "Taken Name" });
  });

  const rename = (discord: string, name: unknown) => call("PUT", `/members/${discord}/tournaments/${tid}/team-name`, { name });

  test("the captain sees they can name the team, teammates do not", async () => {
    const captain = teams[0].captainDiscordId;
    const mate = ids.find((x) => x.discord !== captain && teams[0].name && x.discord !== teams[1].captainDiscordId)!.discord;
    const mine = (await ok("GET", `/members/${captain}/registrations`)).data.find((r: { id: string }) => r.id === tid);
    assert.equal(mine.isCaptain, true);
    assert.equal(mine.canNameTeam, true);
    assert.equal(mine.bracketStatus, undefined, "only the flags are shown");
    const theirs = (await ok("GET", `/members/${mate}/registrations`)).data.find((r: { id: string }) => r.id === tid);
    assert.equal(theirs.canNameTeam, false);
  });

  test("only the captain renames; names are checked", async () => {
    const captain = teams[0].captainDiscordId;
    const other = ids.find((x) => x.discord !== captain && x.discord !== teams[1].captainDiscordId)!.discord;
    assert.equal((await rename(other, "Hijack")).status, 403);
    assert.equal((await rename("555120000000009999", "Nobody")).status, 403);
    assert.equal((await rename(captain, "")).status, 400);
    assert.equal((await rename(captain, "x".repeat(31))).status, 400);
    assert.equal((await rename(captain, "@everyone")).status, 400);
    assert.equal((await rename(captain, "<b>")).status, 400);
    assert.equal((await rename(captain, "---")).status, 400);
    assert.equal((await rename(captain, "taken name")).status, 409, "a name in use elsewhere, any case");
    // "ทีม 2" would look like the other drawn team in Discord.
    const short = teams[1].name.replace("Name Cup", "").trim();
    assert.equal((await rename(captain, short)).status, 409);
    const res = await rename(captain, "  Blue Sharks  ");
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.name, "Blue Sharks");
    assert.equal(res.body.data.before, teams[0].name);
    const t = await ok("GET", `/tournaments/${tid}`);
    assert.ok(t.teams.some((x: { id: string; name: string }) => x.id === teams[0].id && x.name === "Blue Sharks"));
    // Renaming again, even to the same name, is fine; the other team cannot take it.
    assert.equal((await rename(captain, "Blue Sharks")).status, 200);
    assert.equal((await rename(teams[1].captainDiscordId, "blue sharks")).status, 409);
  });

  test("team-mode tournaments are not renamed here", async () => {
    const t = await ok("POST", "/tournaments", { name: "Team Cup", game: "Kuroko", startDate: new Date().toISOString(), format: "SINGLE_ELIMINATION" });
    const res = await call("PUT", `/members/${teams[0].captainDiscordId}/tournaments/${t.id}/team-name`, { name: "Whatever" });
    assert.equal(res.status, 409);
    assert.equal((await call("PUT", `/members/${teams[0].captainDiscordId}/tournaments/nope/team-name`, { name: "Whatever" })).status, 404);
  });

  test("names lock when the first match starts", async () => {
    await ok("POST", `/tournaments/${tid}/bracket/seed`, { method: "manual", order: teams.map((x) => x.id) });
    await ok("POST", `/tournaments/${tid}/bracket/start`);
    // Still open before the first match time.
    await prisma.bracketMatch.updateMany({ where: { tournamentId: tid }, data: { scheduledAt: new Date(Date.now() + 3600000) } });
    assert.equal((await rename(teams[0].captainDiscordId, "Red Sharks")).status, 200);
    await prisma.bracketMatch.updateMany({ where: { tournamentId: tid }, data: { scheduledAt: new Date(Date.now() - 60000) } });
    const locked = await rename(teams[0].captainDiscordId, "Green Sharks");
    assert.equal(locked.status, 409);
    assert.match(locked.body.details?.th ?? locked.body.error?.th ?? JSON.stringify(locked.body), /ติดต่อผู้จัด/);
    const mine = (await ok("GET", `/members/${teams[0].captainDiscordId}/registrations`)).data.find((r: { id: string }) => r.id === tid);
    assert.equal(mine.canNameTeam, false);
    assert.equal(mine.teamName, "Red Sharks");
    // Organizers can still rename on the website.
    assert.equal((await call("PATCH", `/teams/${teams[0].id}`, { name: "Organizer Pick" })).status, 200);
  });
});
