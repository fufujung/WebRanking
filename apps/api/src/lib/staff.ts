import { randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { RequestHandler } from "express";
import { prisma } from "./db.js";
import { HttpError } from "./errors.js";

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

/** Letters that can't be mixed up when read aloud or typed from a screenshot (no 0/O, 1/l/I). */
const READABLE = "abcdefghjkmnpqrstuvwxyz23456789";
const pick = (n: number) => Array.from({ length: n }, () => READABLE[randomInt(READABLE.length)]).join("");

/** A new login name such as "ot-k7m2qd". */
export const newUsername = () => `ot-${pick(6)}`;
/** A new password such as "h4k9-pqx2-m7dz" (about 70 bits). */
export const newPassword = () => `${pick(4)}-${pick(4)}-${pick(4)}`;

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export async function passwordOk(password: string, stored: string) {
  const [kind, saltHex, hashHex] = stored.split("$");
  if (kind !== "scrypt" || !saltHex || !hashHex) return false;
  const want = Buffer.from(hashHex, "hex");
  const got = await scrypt(password, Buffer.from(saltHex, "hex"), want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * What a helper may never reach through the API, whatever the website shows: ads, API keys, site
 * settings, game setup, the trash bin and the helper accounts themselves. Reads of ads, settings and
 * games stay open because tournament pages need them.
 */
export function helperBlocked(method: string, path: string) {
  const write = !(method === "GET" || method === "HEAD");
  if (/^\/(keys|trash|staff)(\/|$)/.test(path)) return true;
  if (write && /^\/(ads|settings|games)(\/|$)/.test(path)) return true;
  return false;
}

/**
 * The website sends `X-Staff-Id` when a helper (not Bank) is the one logged in. Only an admin key may
 * send it. A turned-off or unknown helper is refused, helpers are kept out of Bank's parts, and each
 * write they make is written to the log.
 */
export const staffContext: RequestHandler = async (req, res, next) => {
  const staffId = req.header("x-staff-id")?.trim();
  if (!staffId) return next();
  if (res.locals.apiKey?.scope !== "admin") throw new HttpError(403, "Only the website may act for a helper");
  const staff = await prisma.staffAccount.findUnique({ where: { id: staffId }, select: { id: true, active: true } });
  if (!staff?.active) throw new HttpError(403, "This helper account is turned off", { th: "ไอดีผู้ช่วยนี้ถูกปิดแล้ว" });
  if (helperBlocked(req.method, req.path)) throw new HttpError(403, "Helpers cannot change this", { th: "ผู้ช่วยแก้ส่วนนี้ไม่ได้ (เฉพาะเจ้าของเว็บ)" });
  res.locals.staffId = staff.id;
  const write = !(req.method === "GET" || req.method === "HEAD");
  if (write) {
    const path = req.path.slice(0, 300);
    res.on("finish", () => {
      if (res.statusCode >= 400) return;
      prisma.staffLog.create({ data: { staffId: staff.id, method: req.method, path, status: res.statusCode } }).catch(() => {});
    });
  }
  next();
};
