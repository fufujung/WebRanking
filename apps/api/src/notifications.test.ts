/** Website match alerts: new match times, the 10-minute reminder, the solo draw, match rooms, reading and clean-up. */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tr-notify-test-"));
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
const { remindDueMatches, pruneRead, KEEP_READ_MS, backfillSoloDrawAlerts } = await import("./lib/notifications.js");

let server: Server;
let base: string;
let admin: string;

async function call(method: string, url: string, body?: unknown) {
  const headers: Record<string, string> = { "X-API-Key": admin };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${base}/api/v1${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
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

let n = 0;
const discord = () => String(200000000000000000n + BigInt(++n));
const inbox = async (id: string) => (await ok("GET", `/members/${id}/notifications`)) as { unread: number; data: { id: string; kind: string; title: string; body: string; link: string | null; readAt: string | null; matchId: string | null }[] };

/** A two-team bracket; each team has a captain, two more players with Discord and one extra room member. */
async function liveMatch(startDate: string) {
  const t = await ok("POST", "/tournaments", { name: `Alert Cup ${++n}`, startDate, format: "SINGLE_ELIMINATION", registrationOpen: true, rosterMin: 3, rosterMax: 4 });
  const people = { A: [discord(), discord(), discord()], B: [discord(), discord(), discord()], extraA: discord() };
  const a = await ok("POST", `/tournaments/${t.id}/registrations`, { teamName: `Red ${n}`, captainDiscordId: people.A[0], players: people.A.map((d, i) => ({ name: `Red${n} P${i}`, discordId: d })) });
  const b = await ok("POST", `/tournaments/${t.id}/registrations`, { teamName: `Blue ${n}`, captainDiscordId: people.B[0], players: people.B.map((d, i) => ({ name: `Blue${n} P${i}`, discordId: d })) });
  await prisma.tournamentEntry.update({ where: { tournamentId_teamId: { tournamentId: t.id, teamId: a.id } }, data: { memberDiscordIds: JSON.stringify([people.extraA]) } });
  await ok("POST", `/tournaments/${t.id}/bracket/seed`, { method: "manual", order: [a.id, b.id] });
  return { t, a, b, people };
}

describe("match times", () => {
  test("starting the bracket tells both teams their first match time; changes alert again, repeats do not", async () => {
    const start = "2031-01-10T12:00:00.000Z";
    const { t, people } = await liveMatch(start);
    // While the bracket is a draft, setting times sends nothing.
    await ok("POST", `/tournaments/${t.id}/bracket/schedule`, { match: "M1", scheduledAt: "2031-01-10T11:00:00.000Z" });
    assert.equal((await inbox(people.A[0])).data.length, 0, "draft brackets are private");
    await ok("POST", `/tournaments/${t.id}/bracket/schedule`, { match: "M1", scheduledAt: null });

    await ok("POST", `/tournaments/${t.id}/bracket/start`);
    for (const id of [...people.A, ...people.B, people.extraA]) {
      const box = await inbox(id);
      assert.equal(box.unread, 1, `${id} gets the first match time`);
      assert.equal(box.data[0].kind, "MATCH_TIME");
      assert.match(box.data[0].title, /เวลาแข่ง M1/);
      assert.match(box.data[0].body, new RegExp(`Red ${n} พบ Blue ${n}`));
      assert.equal(box.data[0].link, `/tournaments/${t.id}`);
    }

    await ok("POST", `/tournaments/${t.id}/bracket/schedule`, { match: "M1", scheduledAt: "2031-01-10T13:30:00.000Z" });
    let box = await inbox(people.B[1]);
    assert.equal(box.unread, 2, "a new time is a new alert");
    assert.match(box.data[0].title, /20:30/, "Thai time");

    await ok("POST", `/tournaments/${t.id}/bracket/schedule`, { stage: "W", round: 1, scheduledAt: "2031-01-10T13:30:00.000Z" });
    assert.equal((await inbox(people.B[1])).unread, 2, "the same time again sends nothing");

    await ok("POST", `/tournaments/${t.id}/bracket/schedule`, { match: "M1", scheduledAt: null });
    box = await inbox(people.B[1]);
    assert.equal(box.unread, 3);
    assert.match(box.data[0].title, /ยกเลิกเวลาแข่ง M1/);
    assert.match(box.data[0].body, /รอผู้จัดตั้งเวลาใหม่/);

    assert.equal((await inbox(discord())).data.length, 0, "people outside the match get nothing");
  });
});

describe("10-minute reminder", () => {
  test("live matches starting within 10 minutes are reminded once per start time", async () => {
    const { t, people } = await liveMatch("2031-02-01T12:00:00.000Z");
    await ok("POST", `/tournaments/${t.id}/bracket/start`);
    const now = new Date("2031-02-01T11:00:00.000Z");
    await prisma.bracketMatch.updateMany({ where: { tournamentId: t.id }, data: { scheduledAt: new Date(now.getTime() + 15 * 60_000) } });
    assert.equal(await remindDueMatches(now), 0, "15 minutes away: not yet");

    await prisma.bracketMatch.updateMany({ where: { tournamentId: t.id }, data: { scheduledAt: new Date(now.getTime() + 8 * 60_000) } });
    assert.equal(await remindDueMatches(now), 7, "both teams and the extra room member");
    assert.equal(await remindDueMatches(now), 0, "only once");
    const box = await inbox(people.A[2]);
    assert.equal(box.data[0].kind, "MATCH_REMINDER");
    assert.match(box.data[0].body, /เช็คอิน/);

    // Moved: a new reminder for the new time; started or finished matches are not reminded.
    await prisma.bracketMatch.updateMany({ where: { tournamentId: t.id }, data: { scheduledAt: new Date(now.getTime() + 9 * 60_000) } });
    assert.equal(await remindDueMatches(now), 7);
    await prisma.bracketMatch.updateMany({ where: { tournamentId: t.id }, data: { scheduledAt: new Date(now.getTime() - 60_000) } });
    assert.equal(await remindDueMatches(now), 0, "already started");
  });
});

describe("match rooms", () => {
  test("the bot reports a room; both teams get its link once", async () => {
    const { t, people } = await liveMatch("2031-03-01T12:00:00.000Z");
    await ok("POST", `/tournaments/${t.id}/bracket/start`);
    const url = "https://discord.com/channels/111111111111111111/222222222222222222";
    assert.equal((await call("POST", `/tournaments/${t.id}/bracket/matches/M1/room-ready`, { url: "https://evil.example/x" })).status, 400, "only Discord channel links");
    assert.equal((await call("POST", `/tournaments/${t.id}/bracket/matches/M99/room-ready`, { url })).status, 404);
    assert.equal((await ok("POST", `/tournaments/${t.id}/bracket/matches/M1/room-ready`, { url })).sent, 7);
    assert.equal((await ok("POST", `/tournaments/${t.id}/bracket/matches/M1/room-ready`, { url })).sent, 0, "a retry sends nothing new");
    const box = await inbox(people.B[0]);
    assert.equal(box.data[0].kind, "ROOM_READY");
    assert.equal(box.data[0].link, url);
    assert.match(box.data[0].title, /ห้องแข่ง M1 พร้อมแล้ว/);

    // The room is made again (a new channel): a new alert with the new link replaces the old one.
    const moved = "https://discord.com/channels/111111111111111111/333333333333333333";
    assert.equal((await ok("POST", `/tournaments/${t.id}/bracket/matches/M1/room-ready`, { url: moved })).sent, 7);
    for (const id of [people.A[0], people.B[0], people.extraA]) {
      const rooms = (await inbox(id)).data.filter((x) => x.kind === "ROOM_READY");
      assert.equal(rooms.length, 1, "only the current room is listed");
      assert.equal(rooms[0].link, moved);
    }
  });
});

describe("reading", () => {
  test("members mark their own alerts read; read ones go after 7 days, unread stay", async () => {
    const { t, people } = await liveMatch("2031-04-01T12:00:00.000Z");
    await ok("POST", `/tournaments/${t.id}/bracket/start`);
    await ok("POST", `/tournaments/${t.id}/bracket/schedule`, { match: "M1", scheduledAt: "2031-04-01T14:00:00.000Z" });
    const me = people.A[0];
    const other = people.B[0];
    const mine = await inbox(me);
    assert.equal(mine.unread, 2);
    assert.deepEqual(await ok("GET", `/members/${me}/notifications/unread`), { unread: 2 });

    // Someone else's ids change nothing.
    const theirs = await inbox(other);
    assert.equal((await ok("POST", `/members/${me}/notifications/read`, { ids: [theirs.data[0].id] })).updated, 0);
    assert.equal((await inbox(other)).unread, 2);

    assert.deepEqual(await ok("POST", `/members/${me}/notifications/read`, { ids: [mine.data[0].id] }), { updated: 1, unread: 1 });
    assert.deepEqual(await ok("POST", `/members/${me}/notifications/read`, {}), { updated: 1, unread: 0 });
    assert.equal((await call("POST", `/members/${me}/notifications/read`, { ids: "all" })).status, 400);
    assert.equal((await call("GET", `/members/not-a-discord-id/notifications`)).status, 400);

    const now = new Date();
    await prisma.notification.updateMany({ where: { discordId: me }, data: { readAt: new Date(now.getTime() - KEEP_READ_MS - 60_000) } });
    await prisma.notification.updateMany({ where: { discordId: other }, data: { createdAt: new Date(now.getTime() - 30 * 24 * 3600_000) } });
    assert.ok((await pruneRead(now)) >= 2);
    assert.equal((await inbox(me)).data.length, 0, "read more than 7 days ago");
    assert.equal((await inbox(other)).data.length, 2, "unread alerts are kept");
  });

  test("API keys without admin rights cannot read alerts", async () => {
    const reader = (await createApiKey("reader", "read")).key;
    const res = await fetch(`${base}/api/v1/members/${discord()}/notifications`, { headers: { "X-API-Key": reader } });
    assert.equal(res.status, 403);
  });
});

describe("solo draw", () => {
  test("drawn players learn their team; the last to sign up learn they are reserves; a new draw alerts again", async () => {
    const t = await ok("POST", "/tournaments", { name: "Alert Solo", game: "Kuroko", startDate: "2031-05-01T12:00:00.000Z", format: "SINGLE_ELIMINATION", entryMode: "SOLO", teamSize: 3, registrationOpen: true });
    const ranks = (await ok("GET", `/tournaments/${t.id}/solo`)).ranks.map((r: { name: string }) => r.name);
    const positions = ["GUARD", "FORWARD", "CENTER", "GUARD", "FORWARD", "CENTER", "ALL"];
    const people: string[] = [];
    for (let i = 0; i < 7; i++) {
      const id = discord();
      const player = (await ok("POST", `/players/discord/${id}/claim`, { uid: `7700${i}`, name: `Draw${i}` })).id;
      await ok("POST", `/members/${id}/solo/${t.id}`, { playerId: player, position: positions[i], rank: ranks[i % ranks.length], rankProofUrl: RANK_PROOF });
      people.push(id);
    }
    const draw = await ok("POST", `/tournaments/${t.id}/solo/draw`);
    const registration = async (id: string) => (await ok("GET", `/members/${id}/registrations`)).data.find((r: { id: string }) => r.id === t.id);
    const preview = await registration(people[0]);
    assert.equal(preview.assignment, "WAITING");
    assert.deepEqual(preview.roster, []);
    assert.equal((await inbox(people[0])).unread, 0, "a preview sends nothing");
    await ok("POST", `/tournaments/${t.id}/solo/teams`, { teams: draw.teams.map((x: { players: { playerId: string }[] }) => x.players.map((p) => p.playerId)), revision: draw.revision });

    const drawn = people.slice(0, 6);
    for (const id of drawn) {
      const box = await inbox(id);
      assert.equal(box.data.length, 1);
      assert.equal(box.data[0].kind, "TEAM_DRAWN");
      assert.equal(box.data[0].title, "ประกาศผลการจัดทีมแล้ว");
      assert.match(box.data[0].body, /Alert Solo ทีม [12]/);
      const profile = await registration(id);
      assert.equal(profile.assignment, "ASSIGNED");
      assert.equal(profile.roster.length, 3);
      assert.equal(profile.roster.filter((p: { isMe: boolean }) => p.isMe).length, 1);
      const expected = draw.teams.find((team: { players: { discordId: string }[] }) => team.players.some((p) => p.discordId === id)).players.map((p: { discordId: string }) => p.discordId).sort();
      assert.deepEqual(profile.roster.map((p: { discordId: string }) => p.discordId).sort(), expected);
      assert.ok(profile.roster.every((p: { role: string; inGameRank: string }) => p.role && p.inGameRank));
      // No phone ever; Facebook only once the athlete has saved one for teammates (none here).
      assert.ok(profile.roster.every((p: { facebook?: unknown }) => !("phone" in p) && p.facebook === null));
      const href = new URL(box.data[0].link!, "https://test.example");
      assert.equal(href.pathname, "/me");
      assert.equal(href.searchParams.get("game"), profile.gameId ?? "unassigned");
      assert.equal(href.searchParams.get("tournament"), t.id);
      assert.equal(href.hash, `#competition-${t.id}`);
    }
    const reserve = await inbox(people[6]);
    assert.equal(reserve.data[0].kind, "RESERVE");
    assert.match(reserve.data[0].title, /ตัวสำรอง/);
    assert.equal((await registration(people[6])).assignment, "RESERVE");
    assert.deepEqual((await registration(people[6])).roster, []);
    assert.equal(await registration(discord()), undefined, "outsiders cannot see a roster");

    const again = await ok("POST", `/tournaments/${t.id}/solo/draw`);
    await ok("POST", `/tournaments/${t.id}/solo/teams`, { teams: again.teams.map((x: { players: { playerId: string }[] }) => x.players.map((p) => p.playerId)), revision: again.revision, replace: true });
    const replacement = (await inbox(drawn[0])).data.filter((x) => x.kind === "TEAM_DRAWN");
    assert.equal(replacement.length, 1, "the new draw replaces the outdated announcement");
    assert.equal((await inbox(drawn[0])).unread, 1);
    assert.equal((await inbox(people[6])).data.length, 1, "same reserves, same draw pool: no repeat");

    // Existing confirmed events without an alert are backfilled once, not after pruning.
    await prisma.notification.deleteMany({ where: { tournamentId: t.id, discordId: drawn[0] } });
    const oldAlert = (await inbox(drawn[1])).data[0];
    await ok("POST", `/members/${drawn[1]}/notifications/read`, { ids: [oldAlert.id] });
    await prisma.notification.update({ where: { id: oldAlert.id }, data: { title: "Old draw alert", link: `/tournaments/${t.id}` } });
    await backfillSoloDrawAlerts();
    assert.equal((await inbox(drawn[0])).data.length, 1);
    const migrated = (await inbox(drawn[1])).data[0];
    assert.equal(migrated.id, oldAlert.id);
    assert.ok(migrated.readAt, "keep the prior read state");
    assert.equal(migrated.title, "ประกาศผลการจัดทีมแล้ว");
    assert.ok(migrated.link?.startsWith("/me?"));
    await prisma.notification.deleteMany({ where: { tournamentId: t.id, discordId: drawn[0] } });
    await backfillSoloDrawAlerts();
    assert.equal((await inbox(drawn[0])).data.length, 0);
  });
});
