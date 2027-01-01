/** Helper (ผู้ช่วย) logins: Bank makes them, they run tournaments, and they never reach Bank's parts. */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tr-staff-test-"));
fs.writeFileSync(path.join(tmp, "test.db"), "");
process.env.DATABASE_URL = `file:${path.join(tmp, "test.db").replaceAll("\\", "/")}`;
process.env.UPLOAD_DIR = path.join(tmp, "uploads");
delete process.env.ANTHROPIC_API_KEY;
delete process.env.DISCORD_WEBHOOK_URL;
execSync("npx prisma db push --skip-generate", { stdio: "ignore", env: process.env });

const { createApp } = await import("./app.js");
const { createApiKey } = await import("./lib/apiKeys.js");
const { prisma } = await import("./lib/db.js");
const { helperBlocked, hashPassword, passwordOk } = await import("./lib/staff.js");

let server: Server;
let base: string;
let admin: string;
let reader: string;

async function call(method: string, url: string, body?: unknown, opts: { key?: string; staff?: string } = {}) {
  const headers: Record<string, string> = { "X-API-Key": opts.key ?? admin };
  if (opts.staff) headers["X-Staff-Id"] = opts.staff;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${base}/api/v1${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = (await createApiKey("test admin", "admin")).key;
  reader = (await createApiKey("test reader", "read")).key;
});

after(async () => {
  server.close();
  await prisma.$disconnect();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("helper accounts", () => {
  let id = "";
  let password = "";
  let username = "";

  test("passwords are hashed with a salt and checked", async () => {
    const a = await hashPassword("abc-def");
    const b = await hashPassword("abc-def");
    assert.notEqual(a, b);
    assert.ok(await passwordOk("abc-def", a));
    assert.ok(!(await passwordOk("abc-dez", a)));
    assert.ok(!(await passwordOk("abc-def", "garbage")));
  });

  test("Bank makes a helper: the login name and password are generated, the password shown once", async () => {
    const res = await call("POST", "/staff", { name: "น้องเอ", discordId: "123456789012345678" });
    assert.equal(res.status, 201);
    id = res.body.account.id;
    username = res.body.account.username;
    password = res.body.password;
    assert.match(username, /^ot-[a-z2-9]{6}$/);
    assert.match(password, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    assert.equal(res.body.account.passwordHash, undefined);
    const list = await call("GET", "/staff");
    assert.equal(list.body.data.length, 1);
    assert.equal(JSON.stringify(list.body).includes(password), false);
    // A chosen name must be free.
    assert.equal((await call("POST", "/staff", { name: "ซ้ำ", username })).status, 409);
    assert.equal((await call("POST", "/staff", { name: "Discord ซ้ำ", discordId: "123456789012345678" })).status, 409);
    assert.equal((await call("POST", "/staff", { name: "bad", username: "a b" })).status, 400);
  });

  test("read keys and helpers themselves cannot manage helpers", async () => {
    assert.equal((await call("GET", "/staff", undefined, { key: reader })).status, 403);
    assert.equal((await call("POST", "/staff", { name: "x" }, { staff: id })).status, 403);
    assert.equal((await call("GET", "/staff", undefined, { staff: id })).status, 403);
    // Only the website's admin key may act for a helper.
    assert.equal((await call("GET", "/teams", undefined, { key: reader, staff: id })).status, 403);
  });

  test("login checks the name and password; a wrong one is refused", async () => {
    assert.equal((await call("POST", "/staff/login", { username, password: "nope" })).status, 401);
    assert.equal((await call("POST", "/staff/login", { username: "ot-nobody", password })).status, 401);
    const res = await call("POST", "/staff/login", { username: username.toUpperCase(), password: ` ${password} ` });
    assert.equal(res.status, 200);
    assert.equal(res.body.id, id);
    assert.equal(res.body.sessionVersion, 1);
  });

  test("a helper runs tournaments, and every write is logged with their name", async () => {
    const t = await call("POST", "/tournaments", { name: "Helper Cup", startDate: "2027-02-01" }, { staff: id });
    assert.equal(t.status, 201);
    const team = await call("POST", "/teams", { name: "Helper Team" }, { staff: id });
    assert.equal(team.status, 201);
    // Reads need no log.
    assert.equal((await call("GET", "/tournaments", undefined, { staff: id })).status, 200);
    const log = await call("GET", "/staff/log");
    const paths = log.body.data.map((r: { method: string; path: string }) => `${r.method} ${r.path}`);
    assert.deepEqual(paths.slice(0, 3), ["POST /teams", "POST /tournaments", "LOGIN /"]);
    assert.equal(log.body.data[0].staffName, "น้องเอ");
    // A refused write is not logged.
    await call("POST", "/tournaments", { name: "" }, { staff: id });
    assert.equal((await call("GET", "/staff/log")).body.data.length, 3);
  });

  test("helpers can't touch ads, API keys, settings, games or the trash; they can still read what pages need", async () => {
    for (const [method, url, body] of [
      ["POST", "/ads", { title: "x" }],
      ["GET", "/keys"],
      ["POST", "/keys", { name: "x" }],
      ["PATCH", "/settings", {}],
      ["POST", "/games", { name: "x" }],
      ["GET", "/trash"],
    ] as const) {
      const res = await call(method, url, body, { staff: id });
      assert.equal(res.status, 403, `${method} ${url}`);
      assert.match(res.body.details.th, /ผู้ช่วย/);
    }
    assert.equal((await call("GET", "/settings", undefined, { staff: id })).status, 200);
    assert.equal((await call("GET", "/games", undefined, { staff: id })).status, 200);
    assert.ok(helperBlocked("DELETE", "/staff/abc"));
    assert.ok(!helperBlocked("GET", "/ads"));
    assert.ok(!helperBlocked("POST", "/tournaments/x/bracket"));
  });

  test("the bot gets the Discord accounts of helpers that are on", async () => {
    assert.deepEqual((await call("GET", "/staff/discord")).body.discordIds, ["123456789012345678"]);
  });

  test("turning a helper off ends their logins at once; a new password does too", async () => {
    let res = await call("PATCH", `/staff/${id}`, { active: false });
    assert.equal(res.status, 200);
    let s = (await call("GET", `/staff/${id}/session`)).body;
    assert.equal(s.active, false);
    assert.equal(s.sessionVersion, 2);
    assert.equal((await call("GET", "/teams", undefined, { staff: id })).status, 403);
    assert.equal((await call("POST", "/staff/login", { username, password })).status, 403);
    assert.deepEqual((await call("GET", "/staff/discord")).body.discordIds, []);

    res = await call("PATCH", `/staff/${id}`, { active: true, discordId: "" });
    assert.equal(res.body.discordId, null);
    const fresh = await call("POST", `/staff/${id}/password`);
    assert.notEqual(fresh.body.password, password);
    s = (await call("GET", `/staff/${id}/session`)).body;
    assert.equal(s.sessionVersion, 3);
    assert.equal((await call("POST", "/staff/login", { username, password })).status, 401);
    assert.equal((await call("POST", "/staff/login", { username, password: fresh.body.password })).status, 200);
  });

  test("too many wrong passwords lock that login name for a while", async () => {
    const made = await call("POST", "/staff", { name: "ล็อก", username: "lock.me" });
    for (let i = 0; i < 11; i++) await call("POST", "/staff/login", { username: "lock.me", password: "wrong" });
    const res = await call("POST", "/staff/login", { username: "lock.me", password: made.body.password });
    assert.equal(res.status, 429);
  });

  test("deleting a helper removes their log too", async () => {
    assert.equal((await call("DELETE", `/staff/${id}`)).status, 204);
    assert.equal((await call("GET", `/staff/${id}/session`)).status, 404);
    assert.equal((await call("GET", `/staff/log?staffId=${id}`)).body.data.length, 0);
  });
});
