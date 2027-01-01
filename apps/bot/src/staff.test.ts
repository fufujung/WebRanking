/**
 * Bank's helpers (ผู้ช่วย) in Discord: a helper whose Discord is linked on the website acts as an
 * organizer, against the real API (in-process, temporary database).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tr-bot-staff-test-"));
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
const { staffList } = await import("./staff.js");
const { memberInfo } = await import("./bot.js");
const { canSave, defaultSettings } = await import("./results.js");

const HELPER = "300000000000000001";
const STRANGER = "300000000000000002";
const noPerms = { has: () => false };
const manageServer = { has: () => true };

let server: Server;
let api: ReturnType<typeof createApi>;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const key = (await createApiKey("bot test", "admin")).key;
  api = createApi(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, key);
});

after(async () => {
  server.close();
  await prisma.$disconnect();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("a helper linked on the website is an organizer in Discord until Bank turns them off", async () => {
  const made = await api.post<{ account: { id: string } }>("/staff", { name: "น้องบี", discordId: HELPER });
  await staffList.refresh(api);

  // An interaction member carries the user inside; a reaction's GuildMember carries the id itself.
  const helper = memberInfo({ user: { id: HELPER }, roles: [], permissions: null } as any, noPerms);
  assert.deepEqual(helper, { roleIds: [], manageGuild: true, helper: true });
  assert.equal(memberInfo({ id: HELPER, roles: [], permissions: noPerms } as any).manageGuild, true);
  assert.equal(canSave(helper, defaultSettings()), true);

  const stranger = memberInfo({ user: { id: STRANGER }, roles: [], permissions: null } as any, noPerms);
  assert.deepEqual(stranger, { roleIds: [], manageGuild: false, helper: false });
  // A real server admin is not marked as "helper only" even if also a helper.
  assert.deepEqual(memberInfo({ user: { id: HELPER }, roles: [], permissions: null } as any, manageServer), { roleIds: [], manageGuild: true, helper: false });

  await api.patch(`/staff/${made.account.id}`, { active: false });
  await staffList.refresh(api);
  assert.equal(memberInfo({ user: { id: HELPER }, roles: [], permissions: null } as any, noPerms).manageGuild, false);
});

test("the list stays as it was while the API can't be reached", async () => {
  staffList.set([HELPER]);
  await staffList.refresh({ get: async () => Promise.reject(new Error("down")) } as any);
  assert.equal(staffList.has(HELPER), true);
  assert.equal(staffList.has(null), false);
});
