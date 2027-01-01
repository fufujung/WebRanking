"use server";

import { revalidatePath } from "next/cache";
import { api } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { explain } from "@/lib/explain";
import type { ProductionKind, ProductionStage } from "@/lib/production";

/** The production checklist (posts, artworks, scenes): the standard list and each tournament's copy. */
export type ProductionState = { error?: string; ok?: string } | undefined;

const enc = encodeURIComponent;

async function run(fn: () => Promise<unknown>, paths: string[], ok?: string): Promise<ProductionState> {
  await requireAdmin();
  try {
    await fn();
  } catch (e) {
    return { error: explain(e) };
  }
  for (const p of paths) revalidatePath(p);
  return ok ? { ok } : undefined;
}

const tournamentPage = (tid: string) => [`/admin/tournaments/${tid}`];
const templatePage = ["/admin/production"];

type ItemFields = { stage: ProductionStage; kind: ProductionKind; title: string; note?: string | null };

// ---------- The standard list ----------

export async function addTemplateItem(v: ItemFields) {
  return run(() => api("/production/template", { method: "POST", json: v }), templatePage, "เพิ่มงานแล้ว");
}
export async function updateTemplateItem(id: string, v: Partial<ItemFields>) {
  return run(() => api(`/production/template/${enc(id)}`, { method: "PATCH", json: v }), templatePage, "บันทึกแล้ว");
}
export async function moveTemplateItem(id: string, direction: "up" | "down") {
  return run(() => api(`/production/template/${enc(id)}/move`, { method: "POST", json: { direction } }), templatePage);
}
export async function deleteTemplateItem(id: string) {
  return run(() => api(`/production/template/${enc(id)}`, { method: "DELETE" }), templatePage, "ลบแล้ว");
}

// ---------- One tournament's checklist ----------

export async function applyProductionTemplate(tid: string) {
  let added = 0;
  const r = await run(async () => {
    added = (await api<{ added: number }>(`/production/tournaments/${enc(tid)}/apply`, { method: "POST" })).added;
  }, tournamentPage(tid));
  return r ?? { ok: added ? `เพิ่มจากเทมเพลต ${added} งาน` : "มีครบทุกงานในเทมเพลตแล้ว" };
}
export async function setProductionFolder(tid: string, driveUrl: string) {
  return run(() => api(`/production/tournaments/${enc(tid)}`, { method: "PATCH", json: { driveUrl } }), tournamentPage(tid), driveUrl ? "บันทึกลิงก์โฟลเดอร์แล้ว" : "ลบลิงก์โฟลเดอร์แล้ว");
}
export async function addProductionItem(tid: string, v: ItemFields & { driveUrl?: string | null }) {
  return run(() => api(`/production/tournaments/${enc(tid)}/items`, { method: "POST", json: v }), tournamentPage(tid), "เพิ่มงานแล้ว");
}
export async function updateProductionItem(tid: string, id: string, v: Partial<ItemFields> & { driveUrl?: string | null; done?: boolean }) {
  return run(() => api(`/production/tournaments/${enc(tid)}/items/${enc(id)}`, { method: "PATCH", json: v }), tournamentPage(tid));
}
export async function moveProductionItem(tid: string, id: string, direction: "up" | "down") {
  return run(() => api(`/production/tournaments/${enc(tid)}/items/${enc(id)}/move`, { method: "POST", json: { direction } }), tournamentPage(tid));
}
export async function deleteProductionItem(tid: string, id: string) {
  return run(() => api(`/production/tournaments/${enc(tid)}/items/${enc(id)}`, { method: "DELETE" }), tournamentPage(tid), "ลบแล้ว");
}
