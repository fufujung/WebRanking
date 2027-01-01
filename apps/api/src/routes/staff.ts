import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { requireAdmin } from "../lib/apiKeys.js";
import { fail, notFound } from "../lib/errors.js";
import { Limiter } from "../lib/rateLimit.js";
import { hashPassword, newPassword, newUsername, passwordOk } from "../lib/staff.js";

/**
 * Helper (ผู้ช่วย) logins for the back office. Only the website's admin key reaches these, and never
 * on a helper's behalf (see staffContext): Bank alone makes, turns off and resets helpers.
 */
export const staff = Router();
staff.use(requireAdmin);

const publicFields = {
  id: true,
  username: true,
  name: true,
  active: true,
  discordId: true,
  lastLoginAt: true,
  createdAt: true,
  _count: { select: { logs: true } },
} as const;

const shape = <T extends { _count: { logs: number } }>({ _count, ...a }: T) => ({ ...a, actions: _count.logs });

const discordId = z
  .string()
  .trim()
  .regex(/^\d{15,22}$/, "Discord ID is 15-22 digits")
  .nullable()
  .optional()
  .or(z.literal("").transform(() => null));
const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{2,31}$/, "3-32 letters, digits, . _ -");

staff.get("/", async (_req, res) => {
  const rows = await prisma.staffAccount.findMany({ select: publicFields, orderBy: { createdAt: "asc" } });
  res.json({ data: rows.map(shape) });
});

/** Makes a helper. The password comes back this once only. */
staff.post("/", async (req, res) => {
  const input = z
    .object({ name: z.string().trim().min(1).max(60), username: username.optional().or(z.literal("").transform(() => undefined)), discordId })
    .parse(req.body);
  let login = input.username;
  if (login) {
    if (await prisma.staffAccount.findUnique({ where: { username: login } })) throw fail(409, "Username taken", `ไอดี "${login}" มีคนใช้แล้ว`);
  } else {
    do login = newUsername();
    while (await prisma.staffAccount.findUnique({ where: { username: login } }));
  }
  if (input.discordId && (await prisma.staffAccount.findUnique({ where: { discordId: input.discordId } })))
    throw fail(409, "Discord already linked", "Discord นี้ผูกกับผู้ช่วยคนอื่นอยู่แล้ว");
  const password = newPassword();
  const row = await prisma.staffAccount.create({
    data: { name: input.name, username: login, discordId: input.discordId ?? null, passwordHash: await hashPassword(password) },
    select: publicFields,
  });
  res.status(201).json({ account: shape(row), password });
});

/** Rename, turn on/off, or link a Discord account. Turning off ends the helper's logins at once. */
staff.patch("/:id", async (req, res) => {
  const input = z.object({ name: z.string().trim().min(1).max(60).optional(), active: z.boolean().optional(), discordId }).parse(req.body);
  const id = String(req.params.id);
  const current = await prisma.staffAccount.findUnique({ where: { id } });
  if (!current) throw notFound("Helper");
  if (input.discordId) {
    const other = await prisma.staffAccount.findUnique({ where: { discordId: input.discordId } });
    if (other && other.id !== id) throw fail(409, "Discord already linked", "Discord นี้ผูกกับผู้ช่วยคนอื่นอยู่แล้ว");
  }
  const row = await prisma.staffAccount.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.discordId !== undefined ? { discordId: input.discordId } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
      ...(input.active === false && current.active ? { sessionVersion: { increment: 1 } } : {}),
    },
    select: publicFields,
  });
  res.json(shape(row));
});

/** A new password (the old one and every login with it stop working). */
staff.post("/:id/password", async (req, res) => {
  const id = String(req.params.id);
  if (!(await prisma.staffAccount.findUnique({ where: { id } }))) throw notFound("Helper");
  const password = newPassword();
  await prisma.staffAccount.update({ where: { id }, data: { passwordHash: await hashPassword(password), sessionVersion: { increment: 1 } } });
  res.json({ password });
});

staff.delete("/:id", async (req, res) => {
  await prisma.staffAccount.delete({ where: { id: String(req.params.id) } });
  res.status(204).end();
});

/** Wrong passwords for one login name: 10 per 15 minutes, then that name waits (on top of the website's per-address lock). */
export const staffLoginFailures = new Limiter(10, 15 * 60_000);

/** The website checks a helper's login name and password here. */
staff.post("/login", async (req, res) => {
  const input = z.object({ username: z.string().trim().toLowerCase().max(64), password: z.string().max(200) }).parse(req.body);
  const wait = staffLoginFailures.blockedFor(input.username);
  if (wait) throw fail(429, "Too many wrong passwords", `ใส่รหัสผิดหลายครั้งเกินไป ลองใหม่ในอีก ${Math.ceil(wait / 60)} นาที`);
  const row = await prisma.staffAccount.findUnique({ where: { username: input.username } });
  const good = row ? await passwordOk(input.password.trim(), row.passwordHash) : false;
  if (!row || !good) {
    staffLoginFailures.hit(input.username);
    throw fail(401, "Wrong username or password", "ไอดีหรือรหัสผ่านไม่ถูกต้อง");
  }
  if (!row.active) throw fail(403, "Helper turned off", "ไอดีนี้ถูกปิดแล้ว ติดต่อเจ้าของเว็บ");
  staffLoginFailures.reset(input.username);
  await prisma.staffAccount.update({ where: { id: row.id }, data: { lastLoginAt: new Date() } });
  await prisma.staffLog.create({ data: { staffId: row.id, method: "LOGIN", path: "/", status: 200 } });
  res.json({ id: row.id, name: row.name, username: row.username, sessionVersion: row.sessionVersion });
});

/** The website asks this to check that a helper's login is still good. */
staff.get("/:id/session", async (req, res) => {
  const row = await prisma.staffAccount.findUnique({
    where: { id: String(req.params.id) },
    select: { id: true, name: true, username: true, active: true, sessionVersion: true },
  });
  if (!row) throw notFound("Helper");
  res.json(row);
});

/** Who did what, newest first. */
staff.get("/log", async (req, res) => {
  const q = z.object({ staffId: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
  const rows = await prisma.staffLog.findMany({
    where: q.staffId ? { staffId: q.staffId } : {},
    orderBy: { createdAt: "desc" },
    take: q.limit,
    include: { staff: { select: { name: true, username: true } } },
  });
  res.json({ data: rows.map(({ staff: s, ...r }) => ({ ...r, staffName: s.name, staffUsername: s.username })) });
});

/** Discord accounts of helpers that are turned on: the bot treats these people as organizers. */
staff.get("/discord", async (_req, res) => {
  const rows = await prisma.staffAccount.findMany({ where: { active: true, discordId: { not: null } }, select: { discordId: true } });
  res.json({ discordIds: rows.map((r) => r.discordId!) });
});
