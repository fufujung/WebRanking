/** The feedback form after a tournament: players and viewers, website and Discord, organizer report. */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tr-feedback-test-"));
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

describe("tournament feedback", () => {
  let tid: string;
  let publicKey: string;

  before(async () => {
    const t = await ok("POST", "/tournaments", { name: "Feedback Cup", game: "Kuroko", startDate: new Date(Date.now() - 86400000).toISOString(), entryMode: "SOLO", teamSize: 3 });
    tid = t.id;
    publicKey = (await createApiKey("test public", "read")).key;
  });

  const send = (body: Record<string, unknown>) => call("POST", `/tournaments/${tid}/feedback`, body);

  test("closed until the event is over", async () => {
    const s = await ok("GET", `/tournaments/${tid}/feedback`);
    assert.equal(s.open, false);
    assert.equal((await ok("GET", `/tournaments/${tid}`)).feedbackOpen, false);
    const r = await send({ role: "PLAYER", overall: 5, discordId: "555130000000000001" });
    assert.equal(r.status, 409);
    assert.match(r.body.details.th, /หลังจบ/);
  });

  test("opens by itself once the event is completed", async () => {
    await ok("PATCH", `/tournaments/${tid}`, { status: "COMPLETED" });
    const s = await ok("GET", `/tournaments/${tid}/feedback`);
    assert.equal(s.open, true);
    assert.equal(s.responses, 0);
    assert.equal((await ok("GET", `/tournaments/${tid}`)).feedbackOpen, true);
  });

  test("a player answers; scores for the other role and unknown keys are dropped", async () => {
    const r = await send({
      role: "PLAYER", overall: 4, nextSeason: "YES", discordId: "555130000000000001", discordName: "Ace",
      ratings: { teamDraw: 3, schedule: 5, stream: 1, hacked: 5 }, channels: ["YOUTUBE"], liked: "  สนุกมาก  ", improve: "", source: "DISCORD",
    });
    assert.equal(r.status, 201);
    assert.deepEqual(r.body.feedback.ratings, { teamDraw: 3, schedule: 5 });
    assert.deepEqual(r.body.feedback.channels, []);
    assert.equal(r.body.feedback.liked, "สนุกมาก");
    assert.equal(r.body.feedback.improve, null);
    assert.equal(r.body.feedback.source, "DISCORD");
  });

  test("the same member sending again replaces the answer", async () => {
    const r = await send({ role: "PLAYER", overall: 2, discordId: "555130000000000001", improve: "เวลาแข่งดึกไป" });
    assert.equal(r.status, 200);
    assert.equal(r.body.updated, true);
    const mine = await ok("GET", `/tournaments/${tid}/feedback/members/555130000000000001`);
    assert.equal(mine.feedback.overall, 2);
    assert.equal(mine.feedback.improve, "เวลาแข่งดึกไป");
    assert.equal((await ok("GET", `/tournaments/${tid}/feedback`)).responses, 1);
  });

  test("viewers without a login answer, limited per address", async () => {
    for (let i = 0; i < 5; i++) {
      const r = await send({ role: "VIEWER", overall: 5, ratings: { stream: 4, commentary: 5 }, channels: ["YOUTUBE", "YOUTUBE", "TIKTOK"], visitor: "addr-1" });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.deepEqual(r.body.feedback.channels, ["YOUTUBE", "TIKTOK"]);
    }
    const sixth = await send({ role: "VIEWER", overall: 5, visitor: "addr-1" });
    assert.equal(sixth.status, 429);
    assert.equal((await send({ role: "VIEWER", overall: 3, visitor: "addr-2", nextSeason: "MAYBE" })).status, 201);
  });

  test("bad answers are refused with a Thai reason", async () => {
    const noWho = await send({ role: "VIEWER", overall: 3 });
    assert.equal(noWho.status, 400);
    const badScore = await send({ role: "VIEWER", overall: 9, visitor: "addr-3" });
    assert.equal(badScore.status, 400);
    assert.match(badScore.body.details.th, /1–5/);
    const noRole = await send({ overall: 3, visitor: "addr-3" });
    assert.equal(noRole.status, 400);
    const long = await send({ role: "VIEWER", overall: 3, visitor: "addr-3", liked: "ก".repeat(1001) });
    assert.equal(long.status, 400);
  });

  test("the report sums it all up for the organizer", async () => {
    const rep = await ok("GET", `/tournaments/${tid}/feedback/report`);
    assert.equal(rep.summary.total, 7);
    assert.equal(rep.summary.player.count, 1);
    assert.equal(rep.summary.viewer.count, 6);
    assert.equal(rep.summary.player.ratings.teamDraw.average, null);
    assert.equal(rep.summary.viewer.ratings.stream.average, 4);
    assert.equal(rep.summary.viewer.ratings.stream.count, 5);
    assert.equal(rep.summary.channels.YOUTUBE, 5);
    assert.equal(rep.summary.nextSeason.MAYBE, 1);
    assert.equal(rep.summary.stars["5"], 5);
    assert.equal(rep.data.length, 7);
    assert.equal("discordId" in rep.data[0], false, "Discord ids stay out of the report");
  });

  test("answers and the report need the admin key", async () => {
    assert.equal((await call("GET", `/tournaments/${tid}/feedback/report`, undefined, publicKey)).status, 403);
    assert.equal((await call("POST", `/tournaments/${tid}/feedback`, { role: "VIEWER", overall: 5, visitor: "x" }, publicKey)).status, 403);
    assert.equal((await call("GET", `/tournaments/${tid}/feedback`, undefined, publicKey)).status, 200);
  });

  test("the organizer removes spam, closes and opens the form again", async () => {
    const rep = await ok("GET", `/tournaments/${tid}/feedback/report`);
    await ok("DELETE", `/tournaments/${tid}/feedback/${rep.data[0].id}`);
    assert.equal((await call("DELETE", `/tournaments/${tid}/feedback/${rep.data[0].id}`)).status, 404);
    const closed = await ok("PATCH", `/tournaments/${tid}/feedback`, { closed: true });
    assert.equal(closed.open, false);
    const r = await send({ role: "VIEWER", overall: 4, visitor: "addr-9" });
    assert.equal(r.status, 409);
    assert.match(r.body.details.th, /ปิดรับ/);
    assert.equal((await ok("PATCH", `/tournaments/${tid}/feedback`, { closed: false })).open, true);
  });

  test("answers survive the trash bin", async () => {
    const before = (await ok("GET", `/tournaments/${tid}/feedback`)).responses;
    await ok("DELETE", `/tournaments/${tid}`);
    const item = (await ok("GET", "/trash")).data.find((x: { refId: string }) => x.refId === tid);
    await ok("POST", `/trash/${item.id}/restore`);
    assert.equal((await ok("GET", `/tournaments/${tid}/feedback`)).responses, before);
  });
});
