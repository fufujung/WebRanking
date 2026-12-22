import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import type { Bracket, BracketMatch, Entry } from "./types.js";
import { shortTeamNames } from "./format.js";

/**
 * The bracket drawn as a picture, laid out like the website's bracket (rounds as columns joined by lines,
 * the champion at the end), for the pinned bracket post in Discord. Drawn as SVG and turned into a PNG by
 * resvg with the site's font bundled (no browser, no system fonts needed, so Thai always renders).
 */

const FONT_DIR = fileURLToPath(new URL("../assets/fonts/", import.meta.url));
const FONTS = [`${FONT_DIR}IBMPlexSansThaiLooped-Regular.ttf`, `${FONT_DIR}IBMPlexSansThaiLooped-Bold.ttf`];
const FAMILY = "IBM Plex Sans Thai Looped";

const C = {
  bg: "#0d0d0f",
  soft: "#18181b",
  card: "#151517",
  border: "#2a2a2f",
  text: "#f2f2f3",
  muted: "#a3a3ad",
  accent: "#d9121f",
  doneLine: "#8a1a22",
};

const STAGE_TITLE: Record<BracketMatch["stage"], string> = {
  W: "สายบน",
  L: "สายล่าง",
  GF: "รอบชิงชนะเลิศ",
  P3: "ชิงอันดับ 3",
  RR: "ตารางแข่ง",
};

const BOX_W = 260;
const BOX_H = 92;
const GAP_X = 56;
const GAP_Y = 18;
const HEAD = 40;
const CHAMP_W = 220;
const PAD = 32;
const ROW_Y = { A: 40, B: 70 };
const STAGE_GAP = 44;

interface Placed {
  m: BracketMatch;
  col: number;
  y: number;
}

function sideOf(target: BracketMatch, feeder: BracketMatch): "A" | "B" {
  if (feeder.winnerId && target.teamA?.id === feeder.winnerId) return "A";
  if (feeder.winnerId && target.teamB?.id === feeder.winnerId) return "B";
  const from = new RegExp(`M${feeder.number}(?!\\d)`);
  if (target.sourceA && from.test(target.sourceA)) return "A";
  return "B";
}

function stack(items: { m: BracketMatch; want: number | null }[], col: number): Placed[] {
  let bottom = -GAP_Y;
  return items.map(({ m, want }) => {
    const y = Math.max(want ?? bottom + GAP_Y, bottom + GAP_Y);
    bottom = y + BOX_H;
    return { m, col, y };
  });
}

/** The website's layout (components/Bracket.tsx): the busiest round spread evenly, the others level with what feeds them. */
function layout(matches: BracketMatch[], byes: boolean) {
  const shown = byes ? matches : matches.filter((s) => s.outcome !== "BYE");
  const rounds = [...new Set(shown.map((s) => s.round))].sort((a, b) => a - b);
  const cols = rounds.map((r) => shown.filter((s) => s.round === r).sort((a, b) => a.number - b.number));
  const byCode = new Map<string, Placed>();
  if (!cols.length) return { placed: [] as Placed[], byCode, cols: 0, height: 0 };
  const put = (list: Placed[]) => list.forEach((p) => byCode.set(p.m.code, p));
  const anchor = cols.reduce((best, c, i) => (c.length > cols[best].length ? i : best), 0);
  put(stack(cols[anchor].map((m) => ({ m, want: null })), anchor));
  for (let i = anchor - 1; i >= 0; i--) {
    const items = cols[i].map((m) => {
      const to = m.winnerTo ? byCode.get(m.winnerTo) : undefined;
      return { m, want: to ? to.y + ROW_Y[sideOf(to.m, m)] - BOX_H / 2 : null };
    });
    put(stack(items.sort((a, b) => (a.want ?? Infinity) - (b.want ?? Infinity)), i));
  }
  for (let i = anchor + 1; i < cols.length; i++) {
    const items = cols[i].map((m) => {
      const feeders = shown.filter((f) => f.winnerTo === m.code).map((f) => byCode.get(f.code)).filter((p): p is Placed => Boolean(p));
      return { m, want: feeders.length ? feeders.reduce((n, f) => n + f.y, 0) / feeders.length : null };
    });
    put(stack(items, i));
  }
  const placed = [...byCode.values()];
  const top = Math.min(...placed.map((p) => p.y));
  for (const p of placed) p.y -= top;
  const height = placed.reduce((n, p) => Math.max(n, p.y + BOX_H), 0);
  return { placed, byCode, cols: cols.length, height };
}

const colX = (col: number) => col * (BOX_W + GAP_X);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Cuts a name to fit a box (counted in letters, Thai marks above and below not counted). */
export function fitName(name: string, max: number) {
  const chars = [...name];
  let n = 0;
  let out = "";
  for (const ch of chars) {
    const mark = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/.test(ch);
    if (!mark) n++;
    if (n > max) return `${out.trimEnd()}…`;
    out += ch;
  }
  return out;
}

function thaiTime(iso: string) {
  const d = new Date(new Date(iso).getTime() + 7 * 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function text(x: number, y: number, s: string, o: { size?: number; fill?: string; bold?: boolean; anchor?: "start" | "middle" | "end" } = {}) {
  return `<text x="${x}" y="${y}" font-family="${FAMILY}" font-size="${o.size ?? 16}" fill="${o.fill ?? C.text}"${o.bold ? ' font-weight="700"' : ""}${o.anchor ? ` text-anchor="${o.anchor}"` : ""}>${esc(s)}</text>`;
}

function teamRow(m: BracketMatch, side: "A" | "B", x: number, y: number, short: Map<string, string>) {
  const team = side === "A" ? m.teamA : m.teamB;
  const bye = side === "A" ? m.byeA : m.byeB;
  const source = side === "A" ? m.sourceA : m.sourceB;
  const score = side === "A" ? m.scoreA : m.scoreB;
  const done = m.status === "DONE" && m.outcome !== "BYE";
  const won = Boolean(team && m.winnerId === team.id);
  const lost = Boolean(team && done && m.winnerId && m.winnerId !== team.id);
  const shown = done ? (m.outcome === "WALKOVER" ? (won ? "W" : "–") : score == null ? "" : String(score)) : "";
  const cy = y + ROW_Y[side];
  const parts: string[] = [];
  let tx = x + 12;
  if (team) {
    if (team.seed != null) {
      parts.push(text(tx + 22, cy + 5, `#${team.seed}`, { size: 13, fill: C.muted, anchor: "end" }));
      tx += 30;
    }
    const name = fitName(short.get(team.name) ?? team.name, team.seed != null ? 17 : 20);
    parts.push(text(tx, cy + 6, name, { size: 17, bold: won, fill: lost ? C.muted : C.text }));
  } else {
    parts.push(text(tx, cy + 6, fitName(bye ? "บาย" : (source ?? "รอทีม"), 22), { size: 15, fill: C.muted }));
  }
  if (shown !== "") {
    const sx = x + BOX_W - 40;
    parts.push(`<rect x="${sx}" y="${cy - 14}" width="40" height="28" fill="${won ? C.accent : C.soft}"/>`);
    parts.push(text(sx + 20, cy + 6, shown, { size: 17, bold: true, anchor: "middle", fill: won ? "#ffffff" : C.text }));
  }
  return parts.join("");
}

function box(m: BracketMatch, x: number, y: number, short: Map<string, string>) {
  const right = m.disputed ? "แย้งผล" : m.outcome === "WALKOVER" ? "ชนะบาย" : m.outcome === "BYE" ? "ได้บาย" : m.status === "READY" && m.scheduledAt ? thaiTime(m.scheduledAt) : m.status === "DONE" ? "จบแล้ว" : "";
  const dash = m.status === "PENDING" ? ' stroke-dasharray="6 4"' : "";
  return [
    `<clipPath id="c${m.id.replace(/[^a-zA-Z0-9]/g, "")}"><rect x="${x}" y="${y}" width="${BOX_W}" height="${BOX_H}" rx="12"/></clipPath>`,
    `<g clip-path="url(#c${m.id.replace(/[^a-zA-Z0-9]/g, "")})">`,
    `<rect x="${x}" y="${y}" width="${BOX_W}" height="${BOX_H}" fill="${C.card}"/>`,
    m.status === "READY" ? `<rect x="${x}" y="${y}" width="4" height="${BOX_H}" fill="${C.accent}"/>` : "",
    teamRow(m, "A", x, y, short),
    teamRow(m, "B", x, y, short),
    `</g>`,
    `<rect x="${x + 0.5}" y="${y + 0.5}" width="${BOX_W - 1}" height="${BOX_H - 1}" rx="12" fill="none" stroke="${C.border}"${dash}/>`,
    text(x + 12, y + 20, `M${m.number}${m.bestOf ? ` · BO${m.bestOf}` : ""}`, { size: 13, fill: C.muted, bold: true }),
    right ? text(x + BOX_W - 12, y + 20, right, { size: 13, fill: m.disputed ? C.accent : C.muted, bold: true, anchor: "end" }) : "",
  ].join("");
}

/** One stage, drawn at (ox, oy); returns its SVG and size. */
function stage(matches: BracketMatch[], byes: boolean, title: string, champion: Entry | null, short: Map<string, string>, ox: number, oy: number) {
  const { placed, byCode, cols, height } = layout(matches, byes);
  if (!placed.length) return null;
  const last = placed.filter((p) => p.col === cols - 1);
  const final = last.length === 1 ? last[0] : null;
  const showChamp = Boolean(champion && final);
  const width = colX(cols - 1) + BOX_W + (showChamp ? GAP_X + CHAMP_W : 0);
  const top = oy + 34;
  const out: string[] = [text(ox, oy + 20, title, { size: 20, bold: true })];
  for (const p of placed) {
    const to = p.m.winnerTo ? byCode.get(p.m.winnerTo) : undefined;
    if (!to) continue;
    const x1 = ox + colX(p.col) + BOX_W;
    const won = p.m.winnerId ? (p.m.teamA?.id === p.m.winnerId ? "A" : "B") : null;
    const y1 = top + HEAD + p.y + (won ? ROW_Y[won] : BOX_H / 2);
    const x2 = ox + colX(to.col);
    const y2 = top + HEAD + to.y + ROW_Y[sideOf(to.m, p.m)];
    const mid = x1 + (x2 - x1) / 2;
    const done = p.m.status === "DONE" && Boolean(p.m.winnerId);
    out.push(`<path d="M${x1} ${y1} H${mid} V${y2} H${x2}" fill="none" stroke="${done ? C.doneLine : C.border}" stroke-width="2"/>`);
  }
  for (const col of [...new Set(placed.map((p) => p.col))]) {
    const label = placed.find((p) => p.col === col)!.m.label;
    const x = ox + colX(col);
    out.push(`<rect x="${x}" y="${top}" width="${BOX_W}" height="28" rx="14" fill="${C.soft}" stroke="${C.border}"/>`);
    out.push(text(x + BOX_W / 2, top + 19, fitName(label, 26), { size: 14, fill: C.muted, bold: true, anchor: "middle" }));
  }
  for (const p of placed) out.push(box(p.m, ox + colX(p.col), top + HEAD + p.y, short));
  if (showChamp && final && champion) {
    const x1 = ox + colX(final.col) + BOX_W;
    const y = top + HEAD + final.y + BOX_H / 2;
    out.push(`<path d="M${x1} ${y} H${x1 + GAP_X}" fill="none" stroke="${C.doneLine}" stroke-width="2"/>`);
    const cx = x1 + GAP_X;
    out.push(`<rect x="${cx}" y="${y - 42}" width="${CHAMP_W}" height="84" rx="12" fill="${C.card}" stroke="${C.accent}" stroke-width="2"/>`);
    out.push(text(cx + CHAMP_W / 2, y - 12, "แชมป์", { size: 14, fill: C.muted, bold: true, anchor: "middle" }));
    out.push(text(cx + CHAMP_W / 2, y + 20, fitName(champion.name, 18), { size: 20, bold: true, anchor: "middle" }));
  }
  return { svg: out.join(""), width, height: 34 + HEAD + height };
}

/** The whole bracket as SVG (exported for tests). */
export function bracketSvg(b: Bracket) {
  const short = shortTeamNames(b.teams.map((t) => t.name));
  const byes = b.status === "DRAFT";
  const champId = b.placements.find((p) => p.placement === 1)?.team.id ?? null;
  const champion = b.status === "DONE" && champId ? (b.teams.find((t) => t.id === champId) ?? null) : null;
  const order: BracketMatch["stage"][] = ["W", "L", "GF", "P3", "RR"];
  const parts: string[] = [];
  let y = PAD + 64;
  let width = 0;
  const hasL = b.matches.some((m) => m.stage === "L");
  for (const st of order) {
    const list = b.matches.filter((m) => m.stage === st);
    if (!list.length) continue;
    const isFinalStage = st === (hasL ? "GF" : "W");
    const title = st === "W" && !hasL ? "สายการแข่งขัน" : STAGE_TITLE[st];
    const s = stage(list, byes, title, isFinalStage ? champion : null, short, PAD, y);
    if (!s) continue;
    parts.push(s.svg);
    width = Math.max(width, s.width);
    y += s.height + STAGE_GAP;
  }
  const W = Math.max(width + PAD * 2, 720);
  const H = y - STAGE_GAP + PAD;
  const head = [
    `<rect width="${W}" height="${H}" fill="${C.bg}"/>`,
    `<rect width="${W}" height="6" fill="${C.accent}"/>`,
    text(PAD, PAD + 30, fitName(b.name, 60), { size: 30, bold: true }),
    text(W - PAD, PAD + 30, "The Ranking", { size: 18, fill: C.accent, bold: true, anchor: "end" }),
  ];
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${head.join("")}${parts.join("")}</svg>`, width: W, height: H };
}

/** The bracket as a PNG, drawn at twice the size so it stays sharp when zoomed on a phone. Null when there is nothing to draw. */
export async function bracketPng(b: Bracket): Promise<Buffer | null> {
  if (!b.matches.length) return null;
  const { svg, width } = bracketSvg(b);
  // Discord shrinks very large pictures; keep the long side within about 4000 px.
  const scale = Math.min(2, 4000 / width);
  const r = new Resvg(svg, {
    fitTo: { mode: "zoom", value: scale },
    font: { fontFiles: FONTS, loadSystemFonts: false, defaultFontFamily: FAMILY },
    background: C.bg,
  });
  return r.render().asPng();
}

/** What the picture shows; it is drawn again only when this changes. */
export function bracketPictureKey(b: Bracket) {
  return [
    b.name,
    b.status,
    b.teams.map((t) => [t.id, t.name, t.seed]),
    b.placements.map((p) => [p.placement, p.team.id]),
    b.matches.map((m) => [m.id, m.label, m.bestOf, m.status, m.outcome, m.teamA?.id, m.teamB?.id, m.scoreA, m.scoreB, m.winnerId, m.scheduledAt, m.disputed, m.sourceA, m.sourceB]),
  ];
}

export const BRACKET_PNG = "bracket.png";

/** The pairings and results: when these change, the bracket is posted again at the bottom of the room. */
export function bracketPostKey(b: Bracket) {
  return [b.status, b.matches.map((m) => [m.id, m.teamA?.id ?? null, m.teamB?.id ?? null, m.status === "DONE", m.outcome, m.winnerId, m.scoreA, m.scoreB, m.disputed])];
}
