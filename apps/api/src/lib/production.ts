/**
 * The production checklist (เช็กลิสต์งานผลิต): every post, artwork and live scene one tournament needs, split by
 * stage (prep, sign-up, bracket, match day, results). The organizer keeps one standard list (the template) and
 * each tournament gets its own copy to tick off. Each item holds a Google Drive link to its file: only the link
 * is stored, so the artworks never weigh on the website. Organizers only: nothing here is public.
 */
import { z } from "zod";
import { prisma } from "./db.js";
import { fail, notFound } from "./errors.js";

export const STAGES = ["PREP", "SIGNUP", "BRACKET", "MATCHDAY", "RESULTS"] as const;
export const KINDS = ["POST", "ARTWORK", "SCENE", "OTHER"] as const;
export type Stage = (typeof STAGES)[number];
export type Kind = (typeof KINDS)[number];

/** Enough for any real event; stops a runaway script from filling the database. */
export const MAX_ITEMS = 200;

/**
 * The starting list when the template is still empty: a suggestion only, which the organizer edits freely.
 * Written for a Street Rivals event streamed on vMix with a Facebook page and Discord.
 */
export const DEFAULT_TEMPLATE: { stage: Stage; kind: Kind; title: string; note?: string }[] = [
  { stage: "PREP", kind: "ARTWORK", title: "คีย์วิชวล / ปกทัวร์ (สี่เหลี่ยม 1:1)", note: "ใช้เป็นรูปปกบนเว็บและใน Discord" },
  { stage: "PREP", kind: "ARTWORK", title: "ภาพกติกาการแข่งขัน" },
  { stage: "PREP", kind: "POST", title: "โพสต์ทีเซอร์ประกาศทัวร์" },
  { stage: "SIGNUP", kind: "ARTWORK", title: "โปสเตอร์เปิดรับสมัคร", note: "วันแข่ง รางวัล ลิงก์สมัคร" },
  { stage: "SIGNUP", kind: "POST", title: "โพสต์เปิดรับสมัคร + ลิงก์สมัคร" },
  { stage: "SIGNUP", kind: "POST", title: "โพสต์เตือนใกล้ปิดรับสมัคร" },
  { stage: "SIGNUP", kind: "POST", title: "โพสต์ปิดรับสมัคร / รายชื่อทีม" },
  { stage: "BRACKET", kind: "ARTWORK", title: "ภาพสายการแข่งขัน" },
  { stage: "BRACKET", kind: "ARTWORK", title: "ภาพตารางเวลาแข่ง" },
  { stage: "BRACKET", kind: "POST", title: "โพสต์ประกาศสาย + ตารางแข่ง" },
  { stage: "MATCHDAY", kind: "ARTWORK", title: "ภาพคู่แข่งวันนี้ (Match day)" },
  { stage: "MATCHDAY", kind: "POST", title: "โพสต์แจ้งไลฟ์ก่อนเริ่ม" },
  { stage: "MATCHDAY", kind: "SCENE", title: "ฉากรอเริ่ม (Starting soon)" },
  { stage: "MATCHDAY", kind: "SCENE", title: "ฉากแข่ง + สกอร์บอร์ด" },
  { stage: "MATCHDAY", kind: "SCENE", title: "ฉากพักระหว่างแมตช์" },
  { stage: "MATCHDAY", kind: "SCENE", title: "ฉากทายผล (overlay)" },
  { stage: "MATCHDAY", kind: "SCENE", title: "ฉากจบไลฟ์ / ขอบคุณ" },
  { stage: "RESULTS", kind: "ARTWORK", title: "ภาพแชมป์" },
  { stage: "RESULTS", kind: "ARTWORK", title: "ภาพ MVP / ผู้นำสถิติ" },
  { stage: "RESULTS", kind: "POST", title: "โพสต์ประกาศแชมป์" },
  { stage: "RESULTS", kind: "POST", title: "โพสต์ขอบคุณ + ลิงก์ฟีดแบ็ก" },
];

/** Only Google Drive / Google Docs links over https: the files live there, never on the website. */
const DRIVE = /^https:\/\/(?:drive|docs)\.google\.com\/[^\s<>"']*$/i;
const driveUrl = z
  .string()
  .trim()
  .max(500, "ลิงก์ยาวเกินไป")
  .transform((v) => (v && /^(?:drive|docs)\.google\.com\//i.test(v) ? `https://${v}` : v))
  .refine((v) => !v || DRIVE.test(v), "ใส่ลิงก์ Google Drive (https://drive.google.com/…)")
  .nullish()
  .transform((v) => v || null);

const title = z.string().trim().min(1, "ใส่ชื่องาน").max(120, "ชื่องานยาวไม่เกิน 120 ตัวอักษร");
const note = z
  .string()
  .trim()
  .max(500, "หมายเหตุยาวไม่เกิน 500 ตัวอักษร")
  .nullish()
  .transform((v) => v || null);
const stage = z.enum(STAGES, { message: "เลือกช่วงของทัวร์" });
const kind = z.enum(KINDS, { message: "เลือกประเภทงาน" });

export const templateInput = z.object({ stage, kind, title, note });
export const templatePatch = templateInput.partial();
export const itemInput = z.object({ stage, kind, title, note, driveUrl });
export const itemPatch = itemInput.partial().extend({
  done: z.boolean().optional(),
  doneBy: z.string().trim().max(60).nullish(),
});
export const planPatch = z.object({ driveUrl });
const move = z.object({ direction: z.enum(["up", "down"]) });

function parse<T extends z.ZodTypeAny>(schema: T, body: unknown): z.output<T> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw fail(400, "Validation failed", r.error.issues[0]?.message ?? "ข้อมูลไม่ถูกต้อง", { issues: r.error.issues });
  return r.data;
}

const order = [{ sortOrder: "asc" as const }, { createdAt: "asc" as const }];
const stageIndex = (s: string) => STAGES.indexOf(s as Stage);
const byStage = <T extends { stage: string; sortOrder: number }>(rows: T[]) => [...rows].sort((a, b) => stageIndex(a.stage) - stageIndex(b.stage) || a.sortOrder - b.sortOrder);

// ---------- The template ----------

/** The standard list. The first read fills it with the suggested list once; after that it is the organizer's. */
export async function getTemplate() {
  const seeded = await prisma.siteSetting.findUnique({ where: { key: "productionTemplateSeeded" } });
  if (!seeded) {
    await prisma.$transaction(async (tx) => {
      if (await tx.siteSetting.findUnique({ where: { key: "productionTemplateSeeded" } })) return;
      if ((await tx.productionTemplateItem.count()) === 0) {
        await tx.productionTemplateItem.createMany({ data: DEFAULT_TEMPLATE.map((x, i) => ({ ...x, note: x.note ?? null, sortOrder: i })) });
      }
      await tx.siteSetting.create({ data: { key: "productionTemplateSeeded", value: "1" } });
    });
  }
  return { data: byStage(await prisma.productionTemplateItem.findMany({ orderBy: order })) };
}

async function nextOrder(where: { tournamentId?: string }, model: "template" | "item") {
  const last =
    model === "template"
      ? await prisma.productionTemplateItem.findFirst({ orderBy: { sortOrder: "desc" }, select: { sortOrder: true } })
      : await prisma.productionItem.findFirst({ where, orderBy: { sortOrder: "desc" }, select: { sortOrder: true } });
  return (last?.sortOrder ?? -1) + 1;
}

export async function addTemplateItem(body: unknown) {
  const v = parse(templateInput, body);
  await getTemplate();
  if ((await prisma.productionTemplateItem.count()) >= MAX_ITEMS) throw fail(400, "Too many items", `เทมเพลตมีได้ไม่เกิน ${MAX_ITEMS} งาน`);
  return prisma.productionTemplateItem.create({ data: { ...v, sortOrder: await nextOrder({}, "template") } });
}

export async function updateTemplateItem(id: string, body: unknown) {
  const v = parse(templatePatch, body);
  if (!(await prisma.productionTemplateItem.findUnique({ where: { id }, select: { id: true } }))) throw notFound("Template item");
  return prisma.productionTemplateItem.update({ where: { id }, data: v });
}

export async function deleteTemplateItem(id: string) {
  const r = await prisma.productionTemplateItem.deleteMany({ where: { id } });
  if (!r.count) throw notFound("Template item");
}

/** Swaps an item with its neighbour in the same stage. */
export async function moveTemplateItem(id: string, body: unknown) {
  const { direction } = parse(move, body);
  const item = await prisma.productionTemplateItem.findUnique({ where: { id } });
  if (!item) throw notFound("Template item");
  const rows = await prisma.productionTemplateItem.findMany({ where: { stage: item.stage }, orderBy: order });
  await swap(rows, id, direction, (a, n) => prisma.productionTemplateItem.update({ where: { id: a }, data: { sortOrder: n } }));
  return getTemplate();
}

async function swap(rows: { id: string }[], id: string, direction: "up" | "down", write: (id: string, n: number) => Promise<unknown>) {
  const at = rows.findIndex((r) => r.id === id);
  const to = direction === "up" ? at - 1 : at + 1;
  if (at < 0 || to < 0 || to >= rows.length) return;
  const ids = rows.map((r) => r.id);
  [ids[at], ids[to]] = [ids[to], ids[at]];
  // Renumber the stage in order; other stages are sorted apart by stage, so their numbers never clash.
  for (const [n, rid] of ids.entries()) await write(rid, n);
}

// ---------- One tournament's checklist ----------

async function tournamentOr404(id: string) {
  const t = await prisma.tournament.findUnique({ where: { id }, select: { id: true, name: true, status: true, startDate: true } });
  if (!t) throw notFound("Tournament");
  return t;
}

export async function productionView(tournamentId: string) {
  const t = await tournamentOr404(tournamentId);
  const [plan, rows] = await Promise.all([
    prisma.productionPlan.findUnique({ where: { tournamentId } }),
    prisma.productionItem.findMany({ where: { tournamentId }, orderBy: order }),
  ]);
  const items = byStage(rows);
  const stages = STAGES.map((s) => {
    const list = items.filter((x) => x.stage === s);
    return { stage: s, total: list.length, done: list.filter((x) => x.done).length };
  });
  const kinds = KINDS.map((k) => ({ kind: k, total: items.filter((x) => x.kind === k).length }));
  return {
    tournament: { id: t.id, name: t.name, status: t.status, startDate: t.startDate },
    created: Boolean(plan) || items.length > 0,
    driveUrl: plan?.driveUrl ?? null,
    summary: { total: items.length, done: items.filter((x) => x.done).length, stages, kinds },
    items,
  };
}

/**
 * Makes the checklist from the template. Run again, it adds only the template items the tournament does not
 * have yet (by stage + name), so ticked items and links are never lost.
 */
export async function applyTemplate(tournamentId: string) {
  await tournamentOr404(tournamentId);
  const { data: template } = await getTemplate();
  const have = await prisma.productionItem.findMany({ where: { tournamentId }, select: { stage: true, title: true, sortOrder: true } });
  const key = (x: { stage: string; title: string }) => `${x.stage}\u0000${x.title.trim().toLowerCase()}`;
  const known = new Set(have.map(key));
  const missing = template.filter((x) => !known.has(key(x)));
  if (have.length + missing.length > MAX_ITEMS) throw fail(400, "Too many items", `เช็กลิสต์มีได้ไม่เกิน ${MAX_ITEMS} งาน`);
  const base = Math.max(-1, ...have.map((x) => x.sortOrder)) + 1;
  await prisma.$transaction([
    prisma.productionPlan.upsert({ where: { tournamentId }, create: { tournamentId }, update: {} }),
    prisma.productionItem.createMany({
      data: missing.map((x, i) => ({ tournamentId, stage: x.stage, kind: x.kind, title: x.title, note: x.note, sortOrder: base + i })),
    }),
  ]);
  return { added: missing.length, ...(await productionView(tournamentId)) };
}

export async function updatePlan(tournamentId: string, body: unknown) {
  const { driveUrl } = parse(planPatch, body);
  await tournamentOr404(tournamentId);
  await prisma.productionPlan.upsert({ where: { tournamentId }, create: { tournamentId, driveUrl }, update: { driveUrl } });
  return productionView(tournamentId);
}

export async function addItem(tournamentId: string, body: unknown) {
  const v = parse(itemInput, body);
  await tournamentOr404(tournamentId);
  if ((await prisma.productionItem.count({ where: { tournamentId } })) >= MAX_ITEMS) throw fail(400, "Too many items", `เช็กลิสต์มีได้ไม่เกิน ${MAX_ITEMS} งาน`);
  await prisma.productionPlan.upsert({ where: { tournamentId }, create: { tournamentId }, update: {} });
  return prisma.productionItem.create({ data: { ...v, tournamentId, sortOrder: await nextOrder({ tournamentId }, "item") } });
}

async function itemOr404(tournamentId: string, id: string) {
  const item = await prisma.productionItem.findFirst({ where: { id, tournamentId } });
  if (!item) throw notFound("Checklist item");
  return item;
}

export async function updateItem(tournamentId: string, id: string, body: unknown) {
  const { done, doneBy, ...v } = parse(itemPatch, body);
  const item = await itemOr404(tournamentId, id);
  const tick =
    done === undefined || done === item.done
      ? {}
      : done
        ? { done: true, doneAt: new Date(), doneBy: doneBy || "หลังบ้าน" }
        : { done: false, doneAt: null, doneBy: null };
  return prisma.productionItem.update({ where: { id }, data: { ...v, ...tick } });
}

export async function deleteItem(tournamentId: string, id: string) {
  await itemOr404(tournamentId, id);
  await prisma.productionItem.delete({ where: { id } });
}

export async function moveItem(tournamentId: string, id: string, body: unknown) {
  const { direction } = parse(move, body);
  const item = await itemOr404(tournamentId, id);
  const rows = await prisma.productionItem.findMany({ where: { tournamentId, stage: item.stage }, orderBy: order });
  await swap(rows, id, direction, (a, n) => prisma.productionItem.update({ where: { id: a }, data: { sortOrder: n } }));
  return productionView(tournamentId);
}
