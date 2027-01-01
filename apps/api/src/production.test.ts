/** The production checklist: template (posts, artworks, scenes), per-tournament copy, Drive links, organizers only. */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tr-production-test-"));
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

describe("production checklist", () => {
  let tid: string;
  let readKey: string;

  before(async () => {
    const t = await ok("POST", "/tournaments", { name: "Checklist Cup", game: "Kuroko", startDate: new Date(Date.now() + 86400000).toISOString() });
    tid = t.id;
    readKey = (await createApiKey("test public", "read")).key;
  });

  test("organizers only: a read key cannot see or change anything", async () => {
    assert.equal((await call("GET", "/production/template", undefined, readKey)).status, 403);
    assert.equal((await call("GET", `/production/tournaments/${tid}`, undefined, readKey)).status, 403);
    assert.equal((await call("POST", `/production/tournaments/${tid}/apply`, undefined, readKey)).status, 403);
  });

  test("the template starts with the suggested list, once", async () => {
    const a = await ok("GET", "/production/template");
    assert.ok(a.data.length >= 15);
    const kinds = new Set(a.data.map((x: { kind: string }) => x.kind));
    for (const k of ["POST", "ARTWORK", "SCENE"]) assert.ok(kinds.has(k), k);
    assert.deepEqual([...new Set(a.data.map((x: { stage: string }) => x.stage))], ["PREP", "SIGNUP", "BRACKET", "MATCHDAY", "RESULTS"]);
    // A second read does not add them again.
    const b = await ok("GET", "/production/template");
    assert.equal(b.data.length, a.data.length);
  });

  test("template items can be added, renamed, moved and removed", async () => {
    const added = (await call("POST", "/production/template", { stage: "PREP", kind: "ARTWORK", title: "ภาพโลโก้สปอนเซอร์" }));
    assert.equal(added.status, 201);
    const bad = await call("POST", "/production/template", { stage: "LATER", kind: "POST", title: "x" });
    assert.equal(bad.status, 400);
    assert.equal((await call("POST", "/production/template", { stage: "PREP", kind: "POST", title: " " })).status, 400);
    await ok("PATCH", `/production/template/${added.body.id}`, { title: "โลโก้สปอนเซอร์", note: "PNG พื้นใส" });
    let t = (await ok("GET", "/production/template")).data.filter((x: { stage: string }) => x.stage === "PREP");
    assert.equal(t.at(-1).title, "โลโก้สปอนเซอร์");
    await ok("POST", `/production/template/${added.body.id}/move`, { direction: "up" });
    t = (await ok("GET", "/production/template")).data.filter((x: { stage: string }) => x.stage === "PREP");
    assert.equal(t.at(-2).id, added.body.id, "moved one place up inside its stage");
    const deleted = await ok("POST", "/production/template", { stage: "RESULTS", kind: "OTHER", title: "ลบทิ้ง" });
    assert.equal((await call("DELETE", `/production/template/${deleted.id}`)).status, 204);
    assert.equal((await call("DELETE", `/production/template/${deleted.id}`)).status, 404);
  });

  test("a tournament copies the template, ticks items, keeps Drive links", async () => {
    let v = await ok("GET", `/production/tournaments/${tid}`);
    assert.equal(v.created, false);
    assert.equal(v.items.length, 0);
    const template = (await ok("GET", "/production/template")).data;
    v = await ok("POST", `/production/tournaments/${tid}/apply`);
    assert.equal(v.added, template.length);
    assert.equal(v.created, true);
    assert.equal(v.summary.total, template.length);
    assert.equal(v.summary.done, 0);
    const poster = v.items.find((x: { title: string }) => x.title === "โปสเตอร์เปิดรับสมัคร");
    assert.ok(poster);

    const link = "https://drive.google.com/file/d/abc123/view?usp=sharing";
    const ticked = await ok("PATCH", `/production/tournaments/${tid}/items/${poster.id}`, { done: true, driveUrl: link, doneBy: "Bank" });
    assert.equal(ticked.done, true);
    assert.equal(ticked.doneBy, "Bank");
    assert.ok(ticked.doneAt);
    assert.equal(ticked.driveUrl, link);
    // Without the https:// it is added; anything not Google Drive is refused.
    const bare = await ok("PATCH", `/production/tournaments/${tid}/items/${poster.id}`, { driveUrl: "drive.google.com/drive/folders/xyz" });
    assert.equal(bare.driveUrl, "https://drive.google.com/drive/folders/xyz");
    for (const bad of ["https://evil.example/drive.google.com", "javascript:alert(1)", "http://drive.google.com/x", "https://drive.google.com.evil.io/x"]) {
      const r = await call("PATCH", `/production/tournaments/${tid}/items/${poster.id}`, { driveUrl: bad });
      assert.equal(r.status, 400, bad);
      assert.match(r.body.details.th, /Google Drive/);
    }
    // Clearing the link.
    assert.equal((await ok("PATCH", `/production/tournaments/${tid}/items/${poster.id}`, { driveUrl: "" })).driveUrl, null);
    // Unticking clears who and when.
    const off = await ok("PATCH", `/production/tournaments/${tid}/items/${poster.id}`, { done: false });
    assert.equal(off.doneBy, null);
    assert.equal(off.doneAt, null);
    await ok("PATCH", `/production/tournaments/${tid}/items/${poster.id}`, { done: true });
    v = await ok("GET", `/production/tournaments/${tid}`);
    assert.equal(v.summary.done, 1);
    assert.equal(v.items.find((x: { id: string }) => x.id === poster.id).doneBy, "หลังบ้าน");
    assert.equal(v.summary.stages.find((s: { stage: string }) => s.stage === "SIGNUP").done, 1);
  });

  test("the tournament's Drive folder", async () => {
    const folder = "https://drive.google.com/drive/folders/1AbC";
    assert.equal((await ok("PATCH", `/production/tournaments/${tid}`, { driveUrl: folder })).driveUrl, folder);
    assert.equal((await call("PATCH", `/production/tournaments/${tid}`, { driveUrl: "https://example.com" })).status, 400);
    // Never in public tournament data.
    const pub = await call("GET", `/tournaments/${tid}`, undefined, readKey);
    assert.equal(pub.status, 200);
    assert.ok(!JSON.stringify(pub.body).includes("folders/1AbC"));
  });

  test("applying again adds only what is missing; extra items, moves and deletes", async () => {
    const before = await ok("GET", `/production/tournaments/${tid}`);
    await ok("POST", "/production/template", { stage: "MATCHDAY", kind: "SCENE", title: "ฉากสัมภาษณ์ MVP" });
    const again = await ok("POST", `/production/tournaments/${tid}/apply`);
    assert.equal(again.added, 1);
    assert.equal(again.summary.done, before.summary.done, "ticks kept");
    const extra = await call("POST", `/production/tournaments/${tid}/items`, { stage: "RESULTS", kind: "POST", title: "คลิปไฮไลต์", driveUrl: "https://docs.google.com/document/d/1" });
    assert.equal(extra.status, 201);
    const results = () => ok("GET", `/production/tournaments/${tid}`).then((v) => v.items.filter((x: { stage: string }) => x.stage === "RESULTS"));
    assert.equal((await results()).at(-1).id, extra.body.id);
    await ok("POST", `/production/tournaments/${tid}/items/${extra.body.id}/move`, { direction: "up" });
    assert.equal((await results()).at(-2).id, extra.body.id);
    assert.equal((await call("DELETE", `/production/tournaments/${tid}/items/${extra.body.id}`)).status, 204);
    assert.equal((await call("PATCH", `/production/tournaments/${tid}/items/${extra.body.id}`, { done: true })).status, 404);
    // An item of another tournament cannot be touched through this one.
    const other = await ok("POST", "/tournaments", { name: "Other Cup", game: "Kuroko", startDate: new Date().toISOString() });
    const someItem = (await results())[0];
    assert.equal((await call("PATCH", `/production/tournaments/${other.id}/items/${someItem.id}`, { done: true })).status, 404);
    assert.equal((await call("GET", "/production/tournaments/nope")).status, 404);
  });

  test("the trash keeps the checklist and brings it back", async () => {
    const before = await ok("GET", `/production/tournaments/${tid}`);
    assert.equal((await call("DELETE", `/tournaments/${tid}`)).status < 300, true);
    assert.equal(await prisma.productionItem.count({ where: { tournamentId: tid } }), 0);
    const trash = await ok("GET", "/trash");
    const item = trash.data.find((x: { refId: string }) => x.refId === tid);
    await ok("POST", `/trash/${item.id}/restore`);
    const after = await ok("GET", `/production/tournaments/${tid}`);
    assert.equal(after.summary.total, before.summary.total);
    assert.equal(after.summary.done, before.summary.done);
    assert.equal(after.driveUrl, before.driveUrl);
  });
});
