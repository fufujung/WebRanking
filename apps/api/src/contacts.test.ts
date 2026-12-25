/** Teammates' Facebook (ช่องทางติดต่อเพื่อนร่วมทีม): saving, the substitute fallback, hiding, and who may see it. */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tr-contact-test-"));
fs.writeFileSync(path.join(tmp, "test.db"), "");
process.env.DATABASE_URL = `file:${path.join(tmp, "test.db").replaceAll("\\", "/")}`;
process.env.UPLOAD_DIR = path.join(tmp, "uploads");
delete process.env.ANTHROPIC_API_KEY;
delete process.env.DISCORD_WEBHOOK_URL;
execSync("npx prisma db push --skip-generate", { stdio: "ignore", env: process.env });

const { createApp } = await import("./app.js");
const { createApiKey } = await import("./lib/apiKeys.js");
const { prisma } = await import("./lib/db.js");
const { facebookUrl, phoneNumber } = await import("./lib/contacts.js");
const { askForFacebook, pruneRead, listFor } = await import("./lib/notifications.js");

let server: Server;
let base: string;
let admin: string;

async function call(method: string, url: string, body?: unknown, key: string | null = admin) {
  const headers: Record<string, string> = {};
  if (key) headers["X-API-Key"] = key;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${base}/api/v1${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}
async function ok(method: string, url: string, body?: unknown) {
  const res = await call(method, url, body);
  assert.ok(res.status < 300, `${method} ${url} → ${res.status} ${res.text}`);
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
const discord = () => String(300000000000000000n + BigInt(++n));

/** A team tournament with two teams of three; returns the Discord ids of each team. */
async function cup() {
  const t = await ok("POST", "/tournaments", { name: `Contact Cup ${++n}`, startDate: "2031-02-01T12:00:00.000Z", format: "SINGLE_ELIMINATION", registrationOpen: true, rosterMin: 3, rosterMax: 4 });
  const A = [discord(), discord(), discord()];
  const B = [discord(), discord(), discord()];
  await ok("POST", `/tournaments/${t.id}/registrations`, { teamName: `Red ${n}`, captainDiscordId: A[0], players: A.map((d, i) => ({ name: `Red${n} P${i}`, discordId: d })) });
  await ok("POST", `/tournaments/${t.id}/registrations`, { teamName: `Blue ${n}`, captainDiscordId: B[0], players: B.map((d, i) => ({ name: `Blue${n} P${i}`, discordId: d })) });
  return { t, A, B };
}

describe("facebook links", () => {
  test("only https Facebook links are kept, other sites and scripts are not", () => {
    assert.equal(facebookUrl("facebook.com/somebody"), "https://facebook.com/somebody");
    assert.equal(facebookUrl("http://www.facebook.com/profile.php?id=123"), "https://www.facebook.com/profile.php?id=123");
    assert.equal(facebookUrl("https://m.me/somebody"), "https://m.me/somebody");
    assert.equal(facebookUrl("Somchai Jaidee"), null);
    assert.equal(facebookUrl("https://evil.example/facebook.com"), null);
    assert.equal(facebookUrl("https://facebook.com.evil.example/x"), null);
    assert.equal(facebookUrl("javascript:alert(1)//facebook.com"), null);
    assert.equal(facebookUrl("https://user:pw@facebook.com/x"), null);
  });

  test("saving checks the link, and an empty value removes it", async () => {
    const me = discord();
    assert.equal((await call("PUT", `/members/${me}/contact`, { facebook: "https://evil.example/me" })).status, 400);
    assert.equal((await call("PUT", `/members/${me}/contact`, { facebook: "just a name" })).status, 400);
    const saved = (await ok("PUT", `/members/${me}/contact`, { facebook: "www.facebook.com/me.here" })).data;
    assert.deepEqual(saved, { facebook: "https://www.facebook.com/me.here", facebookUrl: "https://www.facebook.com/me.here", hideFacebook: false, source: "own", phone: null, reachable: true });
    const hidden = (await ok("PUT", `/members/${me}/contact`, { hideFacebook: true })).data;
    assert.equal(hidden.facebook, "https://www.facebook.com/me.here", "changing only the hide switch keeps the link");
    assert.equal(hidden.hideFacebook, true);
    const removed = (await ok("PUT", `/members/${me}/contact`, { facebook: "" })).data;
    assert.equal(removed.facebook, null);
  });

  test("the contact routes need the admin key", async () => {
    const me = discord();
    assert.equal((await call("GET", `/members/${me}/contact`, undefined, null)).status, 401);
    assert.equal((await call("PUT", `/members/${me}/contact`, { facebook: "facebook.com/x" }, null)).status, 401);
  });
});

describe("substitute sign-ups", () => {
  test("the Facebook given as a substitute is the starting value, until the athlete removes it", async () => {
    const me = discord();
    const player = await prisma.player.create({ data: { name: `Sub ${n}`, discordId: me } });
    await prisma.reservePlayer.create({ data: { playerId: player.id, discordId: me, facebook: "https://www.facebook.com/sub.player" } });
    const first = (await ok("GET", `/members/${me}/contact`)).data;
    assert.equal(first.source, "reserve");
    assert.equal(first.facebookUrl, "https://www.facebook.com/sub.player");
    await ok("PUT", `/members/${me}/contact`, { facebook: "" });
    assert.equal((await ok("GET", `/members/${me}/contact`)).data.facebook, null, "a removed link does not come back from the old sign-up");
  });

  test("teammates see a substitute's Facebook only after the athlete saves it for them", async () => {
    const { t, A } = await cup();
    const player = await prisma.player.create({ data: { name: `Sub ${n}`, discordId: A[1] } });
    await prisma.reservePlayer.create({ data: { playerId: player.id, discordId: A[1], facebook: "https://www.facebook.com/given.to.admins" } });
    const before = (await ok("GET", `/members/${A[0]}/tournaments/${t.id}/team`)).data;
    assert.equal(before.members.find((m: any) => m.discordId === A[1]).facebook, null);
    const admins = (await ok("GET", `/tournaments/${t.id}/contacts`)).data.flatMap((x: any) => x.members);
    assert.equal(admins.find((m: any) => m.discordId === A[1]).facebookUrl, "https://www.facebook.com/given.to.admins", "organizers already saw it");
    await ok("PUT", `/members/${A[1]}/contact`, { hideFacebook: false }); // pressing save on /me keeps the filled-in link
    const afterSave = (await ok("GET", `/members/${A[0]}/tournaments/${t.id}/team`)).data;
    assert.equal(afterSave.members.find((m: any) => m.discordId === A[1]).facebookUrl, "https://www.facebook.com/given.to.admins");
  });

  test("a plain name from the substitute list is shown as text, with no link", async () => {
    const me = discord();
    const player = await prisma.player.create({ data: { name: `Sub ${n}`, discordId: me } });
    await prisma.reservePlayer.create({ data: { playerId: player.id, discordId: me, facebook: "Somchai Jaidee" } });
    const c = (await ok("GET", `/members/${me}/contact`)).data;
    assert.equal(c.facebook, "Somchai Jaidee");
    assert.equal(c.facebookUrl, null);
  });
});

describe("who sees it", () => {
  test("teammates see each other's Facebook; a hidden one and other teams do not", async () => {
    const { t, A, B } = await cup();
    await ok("PUT", `/members/${A[1]}/contact`, { facebook: "facebook.com/red.one" });
    await ok("PUT", `/members/${A[2]}/contact`, { facebook: "facebook.com/red.two", hideFacebook: true });
    await ok("PUT", `/members/${B[1]}/contact`, { facebook: "facebook.com/blue.one" });

    const team = (await ok("GET", `/members/${A[0]}/tournaments/${t.id}/team`)).data;
    assert.equal(team.team.name, `Red ${n}`);
    const byId = new Map(team.members.map((m: any) => [m.discordId, m]));
    assert.equal((byId.get(A[1]) as any).facebookUrl, "https://facebook.com/red.one");
    assert.equal((byId.get(A[2]) as any).facebook, null, "hidden from teammates");
    assert.equal((byId.get(A[0]) as any).isMe, true);
    assert.ok(!JSON.stringify(team).includes("blue.one"), "the other team's Facebook never shows");

    const outsider = await call("GET", `/members/${discord()}/tournaments/${t.id}/team`);
    assert.equal(outsider.status, 403);

    const regs = (await ok("GET", `/members/${A[1]}/registrations`)).data;
    const reg = regs.find((r: any) => r.id === t.id);
    assert.equal(reg.roster.length, 3, "team tournaments list the roster too");
    assert.equal(reg.roster.find((r: any) => r.discordId === A[1]).facebookUrl, "https://facebook.com/red.one");
    assert.equal(reg.roster.find((r: any) => r.discordId === A[2]).facebook, null);

    const mine = (await ok("GET", `/members/${B[0]}/teams`)).data;
    assert.ok(mine.some((x: any) => x.tournament.id === t.id && x.members.some((m: any) => m.facebookUrl === "https://facebook.com/blue.one")));
  });

  test("public pages never carry Facebook", async () => {
    const { t, A } = await cup();
    await ok("PUT", `/members/${A[1]}/contact`, { facebook: "facebook.com/secret.person" });
    for (const url of [`/tournaments/${t.id}`, `/tournaments/${t.id}/registrations`, `/tournaments/${t.id}/bracket`, "/players", "/teams"]) {
      const res = await call("GET", url, undefined, null);
      assert.ok(!res.text.includes("secret.person"), `${url} must not show Facebook`);
    }
  });

  test("organizers see every team's Facebook, hidden ones too; without the key nothing", async () => {
    const { t, A } = await cup();
    await ok("PUT", `/members/${A[1]}/contact`, { facebook: "facebook.com/hidden.one", hideFacebook: true });
    const all = (await ok("GET", `/tournaments/${t.id}/contacts`)).data;
    assert.equal(all.length, 2);
    const m = all.flatMap((x: any) => x.members).find((x: any) => x.discordId === A[1]);
    assert.equal(m.facebookUrl, "https://facebook.com/hidden.one");
    assert.equal(m.hideFacebook, true);
    assert.equal((await call("GET", `/tournaments/${t.id}/contacts`, undefined, null)).status, 401);
  });
});

describe("website alerts about Facebook", () => {
  const alerts = (id: string, kind: string) => prisma.notification.findMany({ where: { discordId: id, kind } });

  test("athletes with no link are asked once; it stays when read and goes when they save one", async () => {
    const { A, B } = await cup();
    await ok("PUT", `/members/${B[1]}/contact`, { facebook: "https://www.facebook.com/blue.one" });
    await askForFacebook();
    const [ask] = await alerts(A[1], "FACEBOOK_ASK");
    assert.ok(ask, "an athlete without a link is asked");
    assert.equal(ask.link, "/me#contact");
    assert.equal((await alerts(B[1], "FACEBOOK_ASK")).length, 0, "one who has a link is not");
    assert.equal((await alerts(A[1], "FACEBOOK_ASK")).length, 1);

    // Asked again later (the poller runs every few minutes), read long ago: still one alert, never a new one.
    await prisma.notification.update({ where: { id: ask.id }, data: { readAt: new Date(Date.now() - 30 * 24 * 3600_000) } });
    await pruneRead();
    await askForFacebook();
    const again = await alerts(A[1], "FACEBOOK_ASK");
    assert.equal(again.length, 1, "not asked again");
    assert.equal(again[0].id, ask.id, "the same alert, kept when read");

    await ok("PUT", `/members/${A[1]}/contact`, { facebook: "https://www.facebook.com/red.one" });
    assert.equal((await alerts(A[1], "FACEBOOK_ASK")).length, 0, "saving a link removes the ask");
    await askForFacebook();
    assert.equal((await alerts(A[1], "FACEBOOK_ASK")).length, 0, "and nobody with a link is asked");
  });

  test("teammates are told once when someone adds their link; hiding it takes the alert back", async () => {
    const { t, A, B } = await cup();
    await ok("PUT", `/members/${A[2]}/contact`, { facebook: "https://www.facebook.com/red.two" });
    for (const id of [A[0], A[1]]) {
      const got = await alerts(id, "FACEBOOK_ADDED");
      assert.equal(got.length, 1, "each teammate gets one alert");
      assert.match(got[0].title, /P2 ใส่ Facebook แล้ว/);
      assert.equal(got[0].tournamentId, t.id);
    }
    assert.equal((await alerts(A[2], "FACEBOOK_ADDED")).length, 0, "not the athlete themselves");
    for (const id of B) assert.equal((await alerts(id, "FACEBOOK_ADDED")).length, 0, "not the other team");
    assert.match((await listFor(A[0])).data.find((a: any) => a.kind === "FACEBOOK_ADDED")!.link!, new RegExp(`^/me\\?.*#competition-${t.id}$`), "it opens the team card");

    await ok("PUT", `/members/${A[2]}/contact`, { facebook: "https://www.facebook.com/red.two.new" });
    assert.equal((await alerts(A[0], "FACEBOOK_ADDED")).length, 1, "a changed link is not announced again");

    await ok("PUT", `/members/${A[2]}/contact`, { hideFacebook: true });
    assert.equal((await alerts(A[0], "FACEBOOK_ADDED")).length, 0, "hidden: the alert is taken back");
    await ok("PUT", `/members/${A[2]}/contact`, { hideFacebook: false });
    assert.equal((await alerts(A[0], "FACEBOOK_ADDED")).length, 1, "shown again: one alert");
  });
});

describe("a phone number as the other way to reach a member", () => {
  test("Thai numbers are kept as digits; anything else is refused", async () => {
    assert.equal(phoneNumber("081-234-5678"), "0812345678");
    assert.equal(phoneNumber("+66 81 234 5678"), "0812345678");
    assert.equal(phoneNumber("02 123 4567"), "021234567");
    assert.equal(phoneNumber("66812345678"), "0812345678");
    assert.equal(phoneNumber("12345"), null);
    assert.equal(phoneNumber("+1 415 555 0100"), null);
    assert.equal(phoneNumber("call me 0812345678"), null);
    const me = discord();
    const bad = await call("PUT", `/members/${me}/contact`, { phone: "abc" });
    assert.equal(bad.status, 400);
    assert.match(bad.text, /เบอร์โทร/);
  });

  test("a phone alone makes a member reachable; organizers see it, teammates never do", async () => {
    const { t, A } = await cup();
    let mine = (await ok("GET", `/members/${A[1]}/contact`)).data;
    assert.equal(mine.reachable, false, "nothing saved yet");
    mine = (await ok("PUT", `/members/${A[1]}/contact`, { phone: "081-234-5678" })).data;
    assert.equal(mine.phone, "0812345678");
    assert.equal(mine.reachable, true);
    assert.equal(mine.facebook, null);
    // Saving the Facebook later keeps the phone.
    mine = (await ok("PUT", `/members/${A[1]}/contact`, { facebook: "https://www.facebook.com/x.y" })).data;
    assert.equal(mine.phone, "0812345678");
    const team = (await ok("GET", `/members/${A[0]}/tournaments/${t.id}/team`)).data;
    assert.ok(!JSON.stringify(team).includes("0812345678"), "teammates never get the phone");
    const org = (await ok("GET", `/tournaments/${t.id}/contacts`)).data;
    assert.equal(org.flatMap((x: any) => x.members).find((m: any) => m.discordId === A[1]).phone, "0812345678", "organizers see it");
    mine = (await ok("PUT", `/members/${A[1]}/contact`, { facebook: "", phone: "" })).data;
    assert.equal(mine.reachable, false, "both removed: not reachable");
  });

  test("the requirement switch is off by default and only admins change it", async () => {
    assert.equal((await ok("GET", "/settings")).contactRequired, false);
    assert.equal((await ok("PATCH", "/settings", { contactRequired: true })).contactRequired, true);
    assert.equal((await ok("PATCH", "/settings", { contactRequired: false })).contactRequired, false);
    assert.equal((await call("PATCH", "/settings", { contactRequired: true }, null)).status, 401);
  });
});

describe("organizers read many contacts at once (substitute list)", () => {
  test("own links, hidden ones and phones come back; strangers get nothing; bad ids refused", async () => {
    await ok("PUT", "/members/880000000000000001/contact", { facebook: "https://www.facebook.com/many.one", hideFacebook: true, phone: "0812345678" });
    const { data } = await ok("POST", "/members/contacts", { ids: ["880000000000000001", "880000000000000002"] });
    assert.equal(data["880000000000000001"].facebookUrl, "https://www.facebook.com/many.one");
    assert.equal(data["880000000000000001"].hideFacebook, true);
    assert.equal(data["880000000000000001"].phone, "0812345678");
    assert.equal(data["880000000000000002"].facebook, null);
    assert.equal((await call("POST", "/members/contacts", { ids: ["880000000000000001"] }, null)).status, 401);
    assert.equal((await call("POST", "/members/contacts", { ids: ["not-an-id"] })).status, 400);
  });
});
