/**
 * Teammates' Facebook in Discord: /facebook set, hide and team, and the Facebook button of a team room.
 * Runs against the real API (in-process, temporary database) with stand-ins for Discord.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tr-contact-bot-test-"));
const apiDir = path.resolve(import.meta.dirname, "../../api");
fs.writeFileSync(path.join(tmp, "test.db"), "");
process.env.DATABASE_URL = `file:${path.join(tmp, "test.db").replaceAll("\\", "/")}`;
process.env.UPLOAD_DIR = path.join(tmp, "uploads");
delete process.env.ANTHROPIC_API_KEY;
delete process.env.DISCORD_WEBHOOK_URL;
execSync("npx prisma db push --skip-generate", { cwd: apiDir, stdio: "ignore", env: process.env });

const { createApp } = await import("../../api/src/app.js");
const { createApiKey } = await import("../../api/src/lib/apiKeys.js");
const { prisma } = await import("../../api/src/lib/db.js");
const { createApi } = await import("./api.js");
const { TournamentBot } = await import("./bot.js");
const { commandData } = await import("./commands.js");
const { teamText, facebookEmoji, teammatesButton, ensureFacebookEmoji, useFacebookEmoji } = await import("./contact.js");

const RED = ["600000000000000001", "600000000000000002", "600000000000000003"];
const BLUE = ["600000000000000011", "600000000000000012", "600000000000000013"];
const OUTSIDER = "600000000000000099";
const SITE = "https://ranking.example";

let server: Server;
let bot: InstanceType<typeof TournamentBot>;
let tid = "";

function base(userId: string) {
  return {
    guildId: "g1",
    channelId: "c1",
    user: { id: userId },
    member: { roles: [] },
    memberPermissions: { has: () => false },
    replies: [] as any[],
    async reply(p: any) {
      this.replies.push(p);
    },
    async deferReply() {},
    async editReply(p: any) {
      this.replies.push(p);
    },
  };
}
function command(sub: string, options: Record<string, unknown>, userId: string) {
  return {
    ...base(userId),
    commandName: "facebook",
    options: {
      getSubcommand: () => sub,
      getString: (n: string) => (options[n] as string) ?? null,
      getBoolean: (n: string) => (options[n] as boolean) ?? null,
      getInteger: () => null,
    },
  } as any;
}
const press = (customId: string, userId: string) => ({ ...base(userId), customId, modal: null as any, async showModal(m: any) { this.modal = m.toJSON(); } }) as any;
/** A filled-in contact form: the Facebook box, and the phone box when the form has one. */
function submit(customId: string, facebook: string | undefined, userId: string, phone?: string) {
  const values: Record<string, string | undefined> = { facebook, phone };
  const getTextInputValue = (id: string) => {
    if (values[id] === undefined) throw new Error(`no field ${id}`);
    return values[id];
  };
  return { ...base(userId), customId, fields: { getTextInputValue } } as any;
}
const last = (i: any) => i.replies.at(-1);
const said = (p: any) => (typeof p === "string" ? p : (p?.content ?? ""));

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const key = (await createApiKey("bot test", "admin")).key;
  const api = createApi(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, key);
  const t = await api.post<{ id: string }>("/tournaments", { name: "FB Cup", startDate: "2031-03-01T12:00:00.000Z", format: "SINGLE_ELIMINATION", registrationOpen: true, rosterMin: 3, rosterMax: 4 });
  tid = t.id;
  await api.post(`/tournaments/${tid}/registrations`, { teamName: "Red", captainDiscordId: RED[0], players: RED.map((d, i) => ({ name: `Red P${i}`, discordId: d })) });
  await api.post(`/tournaments/${tid}/registrations`, { teamName: "Blue", captainDiscordId: BLUE[0], players: BLUE.map((d, i) => ({ name: `Blue P${i}`, discordId: d })) });
  bot = new TournamentBot({ api, dataDir: path.join(tmp, "data"), siteUrl: SITE, log: () => {} });
});
after(async () => {
  server.close();
  await prisma.$disconnect();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("/facebook", () => {
  test("is registered with team, set and hide", () => {
    const c = commandData.find((x) => x.name === "facebook") as any;
    assert.ok(c);
    assert.deepEqual(c.options.map((o: any) => o.name), ["team", "set", "hide"]);
  });

  test("set saves a Facebook link and refuses anything else; every answer is only for the caller", async () => {
    const bad = command("set", { link: "https://evil.example/x" }, RED[1]);
    await bot.onCommand(bad);
    assert.match(said(last(bad)), /❌ .*Facebook/);
    assert.equal(last(bad).ephemeral, true);
    const good = command("set", { link: "facebook.com/red.one" }, RED[1]);
    await bot.onCommand(good);
    assert.match(said(last(good)), /✅ บันทึก Facebook แล้ว/);
    assert.match(said(last(good)), /<https:\/\/facebook\.com\/red\.one>/);
    assert.equal(last(good).ephemeral, true);
    await bot.onCommand(command("set", { link: "facebook.com/blue.one" }, BLUE[1]));
  });

  test("team shows the caller's teammates only, and hide takes the caller off their list", async () => {
    const i = command("team", {}, RED[0]);
    await bot.onCommand(i);
    const text = said(last(i));
    assert.match(text, /📘 \*\*Red\*\* · FB Cup/);
    assert.match(text, /\*\*Red P1\*\* · \[Facebook\]\(<https:\/\/facebook\.com\/red\.one>\)/);
    assert.match(text, /\*\*Red P0\*\* \(คุณ\)/);
    assert.doesNotMatch(text, /blue\.one/, "another team's Facebook never shows");
    assert.deepEqual(last(i).allowedMentions, { parse: [] }, "listing teammates pings nobody");
    const links = last(i).components.flatMap((r: any) => r.toJSON().components);
    assert.deepEqual(links.map((b: any) => [b.style, b.label, b.url]), [[5, "Red P1", "https://facebook.com/red.one"]], "one Facebook link button per teammate with a link");
    assert.deepEqual(links[0].emoji, { name: "📘" });

    const hide = command("hide", { hidden: true }, RED[1]);
    await bot.onCommand(hide);
    assert.match(said(last(hide)), /🙈 ซ่อน Facebook/);
    const again = command("team", {}, RED[0]);
    await bot.onCommand(again);
    assert.doesNotMatch(said(last(again)), /red\.one/);
    await bot.onCommand(command("hide", { hidden: false }, RED[1]));
  });

  test("someone on no team is told so", async () => {
    const i = command("team", {}, OUTSIDER);
    await bot.onCommand(i);
    assert.match(said(last(i)), /ยังไม่ได้อยู่ในทีม/);
  });
});

describe("Facebook button in a team room", () => {
  test("shows the presser's own team; someone not on a team of that tournament gets nothing", async () => {
    const mine = press(`fb:team:${tid}`, BLUE[2]);
    await bot.onButton(mine);
    assert.match(said(last(mine)), /\*\*Blue\*\*/);
    assert.match(said(last(mine)), /blue\.one/);
    assert.match(said(last(mine)), /คุณยังไม่ได้ใส่ Facebook/);
    assert.equal(last(mine).ephemeral, true);
    const other = press(`fb:team:${tid}`, OUTSIDER);
    await bot.onButton(other);
    assert.match(said(last(other)), /❌ คุณไม่ได้อยู่ในทีมของรายการนี้/);
    assert.doesNotMatch(said(last(other)), /facebook\.com/);
  });

  test("the button carries a Facebook icon; FACEBOOK_EMOJI swaps in the bot's own logo", () => {
    const [mine, team] = teammatesButton("t1").toJSON().components as any[];
    assert.deepEqual(mine, { type: 2, custom_id: "fb:set", style: 3, emoji: { name: "📘" }, label: "ใส่ Facebook ของฉัน" }, "putting in your own Facebook comes first");
    assert.deepEqual(team, { type: 2, custom_id: "fb:team:t1", style: 1, emoji: { name: "📘" }, label: "Facebook เพื่อนร่วมทีม" });
    assert.deepEqual(facebookEmoji("<:facebook:123456789012345678>"), { name: "facebook", id: "123456789012345678" });
    assert.deepEqual(facebookEmoji("123456789012345678"), { name: "facebook", id: "123456789012345678" });
    assert.deepEqual(facebookEmoji("not an emoji"), { name: "📘" });
  });

  test("the bot uploads its Facebook logo emoji once, reuses it after, and keeps 📘 when Discord refuses", async () => {
    const made: any[] = [];
    const store = (existing: { id: string; name: string }[], fail = false) => ({
      async fetch() {
        if (fail) throw new Error("Missing Access");
        return new Map(existing.map((e) => [e.id, e]));
      },
      async create(o: any) {
        made.push(o);
        return { id: "222222222222222222", name: o.name };
      },
    });
    try {
      await ensureFacebookEmoji(store([]));
      assert.equal(made.length, 1);
      assert.equal(made[0].name, "facebook");
      assert.ok(made[0].attachment.subarray(1, 4).toString() === "PNG", "a PNG logo is uploaded");
      assert.deepEqual(facebookEmoji(""), { name: "facebook", id: "222222222222222222" });
      assert.deepEqual((teammatesButton("t1").toJSON().components as any[]).map((c) => c.emoji), [{ name: "facebook", id: "222222222222222222" }, { name: "facebook", id: "222222222222222222" }]);

      await ensureFacebookEmoji(store([{ id: "333333333333333333", name: "facebook" }]));
      assert.equal(made.length, 1, "an emoji already there is reused, not uploaded again");
      assert.deepEqual(facebookEmoji(""), { name: "facebook", id: "333333333333333333" });

      useFacebookEmoji(null);
      const logged: unknown[] = [];
      await ensureFacebookEmoji(store([], true), (...a) => logged.push(a));
      assert.deepEqual(facebookEmoji(""), { name: "📘" });
      assert.equal(logged.length, 1);
    } finally {
      useFacebookEmoji(null);
    }
  });

  test("names cannot inject links or pings", () => {
    const text = teamText({ tournament: { id: "t", name: "Cup" }, team: { id: "x", name: "[evil](https://x.example) @everyone" }, members: [{ name: "<@123>", discordId: null, isMe: false, facebook: "[a](b)", facebookUrl: null }] });
    assert.doesNotMatch(text, /\]\(https:\/\/x/);
    assert.doesNotMatch(text, /<@123>/);
    assert.doesNotMatch(text, /@everyone/);
  });
});

describe("putting in your own Facebook from Discord", () => {
  const NEW = "600000000000000050";

  test("a team member with no link gets 'ใส่ Facebook ของฉัน' first; the form saves it without the website", async () => {
    const look = press(`fb:team:${tid}`, BLUE[0]);
    await bot.onButton(look);
    const rows = last(look).components.map((r: any) => r.toJSON().components);
    assert.equal(rows[0][0].custom_id, "fb:set", "the first button is to put in your own link");

    const open = press("fb:set", BLUE[0]);
    await bot.onButton(open);
    assert.equal(open.modal.custom_id, "fb:save");
    const bad = submit("fb:save", "https://evil.example/me", BLUE[0]);
    await bot.onModal(bad);
    assert.match(said(last(bad)), /❌ .*Facebook/);
    assert.equal(last(bad).components[0].toJSON().components[0].custom_id, "fb:set", "a wrong link can be tried again");

    const good = submit("fb:save", "facebook.com/blue.zero", BLUE[0]);
    await bot.onModal(good);
    assert.match(said(last(good)), /✅ บันทึก Facebook แล้ว/);
    assert.equal(last(good).ephemeral, true);
    const mate = press(`fb:team:${tid}`, BLUE[1]);
    await bot.onButton(mate);
    assert.match(said(last(mate)), /blue\.zero/, "a teammate sees it straight away");
  });

  test("the form is filled with the link given for the substitute list, which counts only once saved", async () => {
    const player = await prisma.player.create({ data: { name: "Sub", discordId: NEW } });
    await prisma.reservePlayer.create({ data: { playerId: player.id, discordId: NEW, facebook: "https://www.facebook.com/old.sub" } });
    const open = press("fb:set", NEW);
    await bot.onButton(open);
    const box = open.modal.components[0].component;
    assert.equal(box.value, "https://www.facebook.com/old.sub");
  });

  test("signing up asks for the athlete's own Facebook first, then carries on with the same button", async () => {
    const tour = bot.tour as any;
    let gated = 0;
    const pressed = press(`tr:treg:${tid}`, NEW);
    assert.equal(await tour.facebookGate(pressed, `tr:treg:${tid}`), false, "no own link yet: the form opens instead");
    assert.equal(pressed.modal.custom_id, `fb:save:tr:treg:${tid}`);
    assert.deepEqual(pressed.modal.components.map((c: any) => c.component.custom_id), ["facebook", "phone"], "Facebook and phone in one form");
    // A wrong phone: nothing breaks, pressing the sign-up button again asks for what is still missing.
    const badPhone = submit(`fb:save:tr:treg:${tid}`, "facebook.com/new.player", NEW, "12");
    await bot.onModal(badPhone);
    assert.match(said(last(badPhone)), /❌ .*เบอร์โทร/);
    assert.equal(last(badPhone).components[0].toJSON().components[0].custom_id, `tr:treg:${tid}`);
    const done = submit(`fb:save:tr:treg:${tid}`, "facebook.com/new.player", NEW, "081-234-5678");
    await bot.onModal(done);
    assert.match(said(last(done)), /บันทึกเบอร์โทรแล้ว \(เห็นแค่ผู้จัด\)/);
    assert.equal(await prisma.memberContact.findUnique({ where: { discordId: NEW } }).then((c) => c?.phone), "0812345678");
    const next = last(done).components[0].toJSON().components[0];
    assert.deepEqual([next.custom_id, next.label], [`tr:treg:${tid}`, "สมัครทีมต่อ"]);
    const again = press(`tr:treg:${tid}`, NEW);
    if (await tour.facebookGate(again, `tr:treg:${tid}`)) gated++;
    assert.equal(gated, 1, "with a saved link the sign-up goes straight on");
    assert.equal(again.modal, null);
  });

  test("someone with a saved Facebook is asked only for the phone, once", async () => {
    const tour = bot.tour as any;
    await prisma.memberContact.update({ where: { discordId: NEW }, data: { phone: null } });
    const pressed = press(`tr:tso:${tid}`, NEW);
    assert.equal(await tour.facebookGate(pressed, `tr:tso:${tid}`), false);
    assert.deepEqual(pressed.modal.components.map((c: any) => c.component.custom_id), ["phone"]);
    assert.equal(pressed.modal.title, "เบอร์โทรของคุณ");
    const done = submit(`fb:save:tr:tso:${tid}`, undefined, NEW, "0899999999");
    await bot.onModal(done);
    const contact = await prisma.memberContact.findUnique({ where: { discordId: NEW } });
    assert.equal(contact?.phone, "0899999999");
    assert.equal(contact?.facebook, "https://facebook.com/new.player", "the Facebook link is kept");
    assert.equal(last(done).components[0].toJSON().components[0].label, "ลงชื่อต่อ");
    assert.equal(await tour.facebookGate(press(`tr:tso:${tid}`, NEW), `tr:tso:${tid}`), true);
  });
});
