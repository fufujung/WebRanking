import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s) throw new Error("SESSION_SECRET is not set");
  return s;
}

export const sign = (value: string) => createHmac("sha256", secret()).update(value).digest("hex");

export function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Reads the cookie; null when it is missing, forged or expired. Exported for tests. */
export function readCookie(value: string | undefined, now = Date.now()): { owner: true } | { owner: false; staffId: string; version: number } | null {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length === 2) {
    const [expires, sig] = parts;
    return safeEqual(sig, sign(expires)) && Number(expires) > now ? { owner: true } : null;
  }
  if (parts.length !== 3) return null;
  const [expires, tag, sig] = parts;
  if (!safeEqual(sig, sign(`${expires}.${tag}`)) || !(Number(expires) > now)) return null;
  if (tag === "owner") return { owner: true };
  const m = /^s_([A-Za-z0-9]+)_(\d+)$/.exec(tag);
  return m ? { owner: false, staffId: m[1], version: Number(m[2]) } : null;
}

