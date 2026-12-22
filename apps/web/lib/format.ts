import type { Format, Status } from "./types";

const dateFmt = new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Bangkok" });
const dateTimeFmt = new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" });

export const fmtDate = (d: string | null | undefined) => (d ? dateFmt.format(new Date(d)) : "-");
export const fmtDateTime = (d: string | null | undefined) => (d ? dateTimeFmt.format(new Date(d)) : "-");

export const statusLabel: Record<Status, string> = {
  UPCOMING: "กำลังจะมาถึง",
  ONGOING: "กำลังแข่ง",
  COMPLETED: "จบแล้ว",
};

export const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** yyyy-mm-dd for <input type="date">. */
export const toDateInput = (d: string | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : "");

/** yyyy-mm-ddThh:mm in local time for <input type="datetime-local">. */
export function toDateTimeInput(d: string | Date | null | undefined) {
  if (!d) return "";
  const date = new Date(d);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

/** Column headers as the game shows them, with a Thai explanation for the tooltip. */
export const statLabels = {
  pts: { short: "PTS", th: "แต้ม" },
  reb: { short: "REB", th: "รีบาวด์" },
  blk: { short: "BLK", th: "บล็อก" },
  stl: { short: "STL", th: "ขโมยบอล" },
  ast: { short: "AST", th: "แอสซิสต์" },
  lbr: { short: "LBR", th: "LBR (ตามในเกม)" },
} as const;

export const fmtRating = (r: number | null | undefined) => (r === null || r === undefined || r === 0 ? "-" : r.toFixed(1));

export const formatLabel: Record<Format, string> = {
  SINGLE_ELIMINATION: "Single Elimination (แพ้คัดออก)",
  DOUBLE_ELIMINATION: "Double Elimination (แพ้ 2 ครั้งตกรอบ)",
  ROUND_ROBIN: "Round Robin (พบกันหมด)",
};

const BANGKOK = 7 * 60 * 60_000;

/** yyyy-mm-ddThh:mm in Thai time (UTC+7) for <input type="datetime-local">, the same on server and browser. */
export function toBangkokInput(d: string | Date | null | undefined) {
  if (!d) return "";
  return new Date(new Date(d).getTime() + BANGKOK).toISOString().slice(0, 16);
}

/** Reads a datetime-local value as Thai time. Returns null when empty or invalid. */
export function fromBangkokInput(v: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(v)) return null;
  const d = new Date(`${v.length === 10 ? `${v}T00:00` : v}:00+07:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const thaiTimeFmt = new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
/** A date and time in Thai time, wherever the page is rendered. */
export const fmtThaiTime = (d: string | null | undefined) => (d ? `${thaiTimeFmt.format(new Date(d))} น.` : "-");

/** A lucky draw's state, as the organizer sees it. */
export const DRAW_STATE: Record<"DRAFT" | "OPEN" | "CLOSED", string> = { DRAFT: "ยังไม่เปิด", OPEN: "กำลังเปิดรับ", CLOSED: "ปิดรับแล้ว" };

/**
 * Team names that all start the same way ("Street Rivals Showdown ทีม 1", "… ทีม 2") are cut to the part
 * that tells them apart, so a narrow bracket box shows "ทีม 1" instead of "Street Rivals Show…".
 * Only whole words are dropped, and only when every short name stays unique and non-empty.
 */
export function shortTeamNames(names: string[]): Map<string, string> {
  const unique = [...new Set(names)];
  const out = new Map(unique.map((n) => [n, n]));
  if (unique.length < 2) return out;
  let prefix = unique[0];
  for (const n of unique) while (!n.startsWith(prefix)) prefix = prefix.slice(0, -1);
  const cut = prefix.search(/\s\S*$/) + 1;
  prefix = cut > 0 ? prefix.slice(0, cut) : "";
  // The last shared word stays ("ทีม 1", not a bare "1" that reads like a seed).
  const keep = prefix.trimEnd().search(/\S+$/);
  prefix = keep > 0 ? prefix.slice(0, keep) : "";
  if (prefix.trim().length < 3) return out;
  const short = unique.map((n) => n.slice(prefix.length).trim());
  if (short.some((s) => !s) || new Set(short).size !== short.length) return out;
  unique.forEach((n, i) => out.set(n, short[i]));
  return out;
}
