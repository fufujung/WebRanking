import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } from "discord.js";
import type { Draft, DraftPlayer, RosterPlayer } from "./types.js";

/**
 * "👤 ใครเป็นใคร": the free reader often can't read Thai or decorated in-game names, so it guesses which
 * roster player each scoreboard row is. A team (or an organizer) picks the right player for every row of
 * a game in one menu: each choice is one way to give the rows to the team's roster players.
 */

const MAX_CHOICES = 25;
/** Discord allows 5 rows of components; one stays for switching teams. */
export const MAX_GAMES_SHOWN = 4;

/** Every way to give `k` rows different players of the roster (as roster indexes), most like `current` first. */
export function arrangements(rosterSize: number, k: number, current: number[]): number[][] {
  const out: number[][] = [];
  const walk = (picked: number[]) => {
    if (picked.length === k) return void out.push([...picked]);
    for (let r = 0; r < rosterSize; r++) if (!picked.includes(r)) walk([...picked, r]);
  };
  walk([]);
  const changes = (a: number[]) => a.filter((r, i) => r !== current[i]).length;
  return out.sort((a, b) => changes(a) - changes(b)).slice(0, MAX_CHOICES);
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The rows of one team in one game, in scoreboard order. */
export const rowsOf = (d: Draft, game: number, side: "A" | "B") => d.games[game]?.players.filter((p) => p.side === side) ?? [];

/** One menu per game (up to MAX_GAMES_SHOWN) for one team, then a row of buttons to switch team or close. */
export function whoMenus(sourceId: string, d: Draft, side: "A" | "B", roster: RosterPlayer[], canSwitch: boolean) {
  const rows: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[] = [];
  d.games.slice(0, MAX_GAMES_SHOWN).forEach((_, g) => {
    const players = rowsOf(d, g, side);
    if (!players.length || !roster.length) return;
    const k = Math.min(players.length, roster.length);
    const current = players.slice(0, k).map((p) => roster.findIndex((r) => r.playerId === p.playerId));
    const options = arrangements(roster.length, k, current).map((a) => {
      const label = a.map((r, i) => `${short(roster[r].name, 12)} ${players[i].pts}แต้ม`).join(" · ");
      const isCurrent = a.every((r, i) => r === current[i]);
      return {
        label: short(label, 100),
        value: a.map((r) => roster[r].playerId).join(","),
        description: short(`แถวในรูป: ${players.slice(0, k).map((p) => p.readName || "?").join(" / ")}`, 100),
        default: isCurrent,
      };
    });
    rows.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`tr:whs:${sourceId}:${side}:${g}`)
          .setPlaceholder(short(`เกม ${g + 1}: แถวบนลงล่าง ${players.map((p) => `${p.pts}แต้ม`).join(" / ")}`, 150))
          .addOptions(options),
      ),
    );
  });
  const buttons = new ActionRowBuilder<ButtonBuilder>();
  if (canSwitch) {
    const other = side === "A" ? "B" : "A";
    buttons.addComponents(new ButtonBuilder().setCustomId(`tr:who:${sourceId}:${other}`).setLabel(`แก้อีกทีม (${other === "A" ? d.teamAName : d.teamBName})`.slice(0, 80)).setStyle(ButtonStyle.Secondary));
  }
  if (d.games.length > MAX_GAMES_SHOWN) {
    // More games than fit: the menu for later games is opened from here, one game at a time.
    for (let g = MAX_GAMES_SHOWN; g < Math.min(d.games.length, MAX_GAMES_SHOWN + 4); g++) {
      buttons.addComponents(new ButtonBuilder().setCustomId(`tr:who:${sourceId}:${side}:${g}`).setLabel(`เกม ${g + 1}`).setStyle(ButtonStyle.Secondary));
    }
  }
  if (buttons.components.length) rows.push(buttons);
  return rows;
}

/** A menu for one later game (beyond MAX_GAMES_SHOWN). */
export function oneGameMenu(sourceId: string, d: Draft, side: "A" | "B", roster: RosterPlayer[], game: number) {
  const shifted: Draft = { ...d, games: [d.games[game]] };
  const rows = whoMenus(sourceId, shifted, side, roster, false);
  // The menu's id names the real game.
  const menu = rows[0]?.components[0] as StringSelectMenuBuilder | undefined;
  menu?.setCustomId(`tr:whs:${sourceId}:${side}:${game}`).setPlaceholder(`เกม ${game + 1}`);
  return rows.slice(0, 1);
}

/**
 * Gives one game's rows of one team the players picked (roster ids, in row order). Stats stay with their row;
 * only who the row is changes. Returns null when the pick doesn't fit the roster.
 */
export function applyPick(d: Draft, game: number, side: "A" | "B", ids: string[], roster: RosterPlayer[]): Draft | null {
  const g = d.games[game];
  if (!g) return null;
  const rows = g.players.filter((p) => p.side === side);
  if (ids.length > rows.length || new Set(ids).size !== ids.length) return null;
  const who = ids.map((id) => roster.find((r) => r.playerId === id));
  if (who.some((w) => !w)) return null;
  let k = 0;
  const players = g.players.map((p): DraftPlayer => {
    if (p.side !== side) return p;
    const r = who[k++];
    if (!r) return p;
    return { ...p, playerId: r.playerId, name: r.name, uid: r.uid ?? null, unsure: false, picked: true };
  });
  const games = d.games.map((x, i) => (i === game ? { ...x, players } : x));
  // Once no row is in doubt, the reader's "names unclear" warning no longer applies.
  const doubt = games.some((x) => x.players.some((p) => p.unsure));
  const warnings = doubt ? d.warnings : d.warnings.filter((w) => !w.startsWith("ชื่อในรูปไม่ชัด"));
  return { ...d, games, warnings };
}

/** Readings of rows a person matched, to remember for next time (POST /read-names). */
export function pickedReadings(d: Draft) {
  const by = new Map<string, Set<string>>();
  for (const g of d.games) {
    for (const p of g.players) {
      if (!p.picked || !p.playerId) continue;
      const set = by.get(p.playerId) ?? new Set<string>();
      for (const r of p.readings?.length ? p.readings : p.readName ? [p.readName] : []) set.add(r);
      by.set(p.playerId, set);
    }
  }
  return [...by].map(([playerId, set]) => ({ playerId, readings: [...set].slice(0, 8) }));
}
