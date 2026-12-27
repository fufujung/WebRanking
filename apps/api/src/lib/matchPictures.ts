import { createHash } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { prisma } from "./db.js";
import { notFound } from "./errors.js";
import { UPLOAD_DIR } from "./uploads.js";

/** The stored file behind an /uploads/... address, or null for anything else. */
function uploadFile(url: string | null | undefined) {
  const m = /^\/uploads\/([\w.-]+)$/.exec(url ?? "");
  return m && !m[1].startsWith(".") ? path.join(UPLOAD_DIR, m[1]) : null;
}

async function hashOf(url: string | null | undefined) {
  const file = uploadFile(url);
  if (!file) return null;
  try {
    return createHash("sha256").update(await readFile(file)).digest("hex");
  } catch {
    return null;
  }
}

/**
 * Adds an uploaded picture to a series' kept pictures, unless the series already has the same picture
 * (as a game screenshot, the series picture, a picture in the notes, or a kept one).
 */
export async function keepMatchPicture(matchId: string, url: string) {
  const match = await prisma.match.findUnique({
    where: { id: matchId },
    select: { imageUrl: true, notes: true, games: { select: { imageUrl: true } }, pictures: { select: { sha256: true } } },
  });
  if (!match) throw notFound("Match");
  const sha256 = await hashOf(url);
  if (!sha256) throw notFound("Upload");
  const known = new Set(match.pictures.map((p) => p.sha256));
  const others = [match.imageUrl, ...match.games.map((g) => g.imageUrl), ...((match.notes ?? "").match(/\/uploads\/[\w.-]+/g) ?? [])];
  for (const other of others) {
    if (known.has(sha256)) break;
    if (other === url) continue;
    const h = await hashOf(other);
    if (h) known.add(h);
  }
  if (known.has(sha256)) {
    // Already kept: the copy just uploaded is not needed.
    const file = uploadFile(url);
    if (file && !others.includes(url)) await unlink(file).catch(() => null);
    return { kept: false, duplicate: true };
  }
  await prisma.matchPicture.create({ data: { matchId, url, sha256 } });
  return { kept: true, duplicate: false };
}
