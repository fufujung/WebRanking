/**
 * The substitutes list for the special "เล่นเก่งปากเก่ง" events, season by season: people sign up in the room
 * for a season that takes substitutes (opened on the website), with character name, UID, Facebook, phone (optional) and
 * position, then pick their in-game rank (required; the game's ranks on the website, the same list as solo tournaments). The list lives on the website (so it shows there too); Facebook
 * and phone are only shown to organizers. Organizers draw players at random (by rank and/or position) to
 * fill two sides (e.g. A vs B), draw again, swap one player and confirm; the draws stay in the bot's data folder.
 * Results of special events go into the separate special MMR on the website: /pool rank shows it.
 */
import path from "node:path";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type AnySelectMenuInteraction,
  type APIEmbed,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import { ApiError, thaiError, type Api } from "./api.js";
import { isPublicUrl, siteLink } from "./format.js";
import { POSITIONS, positionLabel, type SoloPosition } from "./positions.js";
import { JsonStore } from "./store.js";
import type { MemberInfo } from "./tour.js";

const RED = 0xdc2626;
const GREY = 0x6b7280;
const GREEN = 0x16a34a;

/** Bank's words for the positions, shortest first: บอลหลัก = Guard, บอลรอง = Forward. */
const POSITION_SHORT: Record<SoloPosition, string> = { GUARD: "บอลหลัก", FORWARD: "บอลรอง", CENTER: "เซนเตอร์", ALL: "All Around" };
const positionText = (p: string | null | undefined) => (p ? (POSITION_SHORT[p as SoloPosition] ?? p) : "ยังไม่ระบุตำแหน่ง");

/** One person on the list, keyed by their Discord account. Facebook and phone are for organizers only. */
export interface PoolPlayer {
  playerId: string;
  name: string;
  uid: string | null;
  position: SoloPosition | null;
  rank: string | null;
  facebook: string | null;
  phone: string | null;
}

/** A season of the special events, newest first wherever a list of them is given. */
export interface SeasonRef {
  id: string;
  name: string;
}

/** A sign-up as the API returns it (GET /special/reserve/private or /members/{id}/reserve). */
interface ReserveRow {
  /** The seasons this person signed up for, newest first. */
  seasons?: SeasonRef[];
  playerId: string;
  discordId?: string | null;
  position: SoloPosition | null;
  rank: string | null;
  facebook?: string | null;
  phone?: string | null;
  player: { id: string; name: string; nickname: string | null; uid: string | null; specialMmr: number };
}

/** The old list kept in this file before it moved to the website; carried over once, then emptied. */
interface LegacyPlayer {
  name: string;
  uid: string;
  server: string;
  rank: string;
}

export interface Draw {
  id: string;
  /** null = any rank. */
  rank: string | null;
  /** null = any position. */
  position?: SoloPosition | null;
  count: number;
  /** Two sides led by A and B, or one group when no leaders were given. */
  sides: { leaderId: string | null; players: string[] }[];
  /** People who said they can't play this one, or were swapped out: not drawn again for it. */
  excluded: string[];
  status: "OPEN" | "CONFIRMED" | "CANCELLED";
  /** The season whose substitutes are drawn; null/missing = everyone on the list (no season open then). */
  seasonId?: string | null;
  seasonName?: string | null;
  channelId: string;
  messageId: string | null;
  createdBy: string;
  createdAt: number;
  /** Names at the time of the draw, so the message still reads right if someone leaves the list. */
  names?: Record<string, string>;
}

export interface PoolConfig {
  guildId: string;
  channelId: string;
  panelMessageId: string | null;
  /** No longer used: the ranks come from the website (the game's ranks). Kept so old files still load. */
  ranks?: string[];
  organizerRoleId: string | null;
  ownerId: string;
  /** The game this room signs people up for: each game keeps its own list. null = the website's default (busiest) game. */
  gameId?: string | null;
  gameName?: string | null;
  /** Only the old list waiting to be carried over to the website. */
  players?: Record<string, LegacyPlayer>;
  draws: Record<string, Draw>;
}

export interface PoolOptions {
  api: Api;
  dataDir: string;
  siteUrl?: string;
  log?: (...args: unknown[]) => void;
  /** A number in [0, 1); tests pass their own to make draws predictable. */
  random?: () => number;
}

type Players = Record<string, PoolPlayer>;

/** A filled-in form waiting for its rank (Discord forms can't hold the rank picker too). */
interface PendingForm {
  uid: string;
  name: string;
  position: string | undefined;
  facebook: string;
  phone: string | null;
  /** The season to sign up for: undefined = not chosen yet (several are open), null = only change the details. */
  seasonId?: string | null;
  at: number;
}
const PENDING_MS = 15 * 60_000;

const mention = (id: string) => `<@${id}>`;
const rankText = (r: string | null) => (r ? `แรงค์ ${r}` : "ยังไม่เลือกแรงค์");
const playerLine = (id: string, p?: PoolPlayer) => (p ? `${mention(id)} · **${p.name}** (UID ${p.uid ?? "-"}) · ${positionText(p.position)} · ${rankText(p.rank)}` : mention(id));
/** What organizers see in /pool list: the public line plus Facebook and phone. */
const privateLine = (id: string, p: PoolPlayer) => `${playerLine(id, p)}\n　FB: ${p.facebook ? p.facebook.replace(/[`*_~|]/g, "") : "-"}${p.phone ? ` · โทร ${p.phone}` : ""}`;
const drawTitle = (d: Pick<Draw, "rank" | "position">) => [d.rank ? `แรงค์ ${d.rank}` : null, d.position ? positionText(d.position) : null].filter(Boolean).join(" ") || "ทุกแรงค์";
const seasonNames = (xs: SeasonRef[] | undefined) => (xs?.length ? xs.map((x) => `**${x.name}**`).join(", ") : null);

function toPlayer(r: ReserveRow): PoolPlayer {
  return {
    playerId: r.playerId,
    name: r.player.nickname || r.player.name,
    uid: r.player.uid,
    position: r.position,
    rank: r.rank,
    facebook: r.facebook ?? null,
    phone: r.phone ?? null,
  };
}

export class PoolManager {
  readonly pools: JsonStore<PoolConfig>;
  private api: Api;
  private siteUrl?: string;
  private log: (...args: unknown[]) => void;
  private random: () => number;
  private pending = new Map<string, PendingForm>();

  constructor(opts: PoolOptions) {
    this.api = opts.api;
    this.siteUrl = opts.siteUrl;
    this.pools = new JsonStore(path.join(opts.dataDir, "pool.json"));
    this.log = opts.log ?? console.log;
    this.random = opts.random ?? Math.random;
  }

  isOrganizer(pool: PoolConfig, userId: string, info: MemberInfo) {
    return info.manageGuild || userId === pool.ownerId || (pool.organizerRoleId !== null && info.roleIds.includes(pool.organizerRoleId));
  }

  // ---------- The list (on the website) ----------

  /** ?gameId= for this room's game, plus any other query values. */
  private game(pool: PoolConfig | undefined, more: Record<string, string | null | undefined> = {}) {
    const q = new URLSearchParams();
    if (pool?.gameId) q.set("gameId", pool.gameId);
    for (const [k, v] of Object.entries(more)) if (v) q.set(k, v);
    const text = q.toString();
    return text ? `?${text}` : "";
  }

  /** The seasons of the room's game taking substitutes now, newest first. */
  async openSeasons(pool?: PoolConfig): Promise<SeasonRef[]> {
    const { data } = await this.api.get<{ data: SeasonRef[] }>(`/special/seasons${this.game(pool, { open: "true" })}`);
    return data.map((x) => ({ id: x.id, name: x.name }));
  }

  /** The season the room's draws and lists use: the one picked, else the newest open one; null = none open (the whole list). */
  private async drawSeason(pool: PoolConfig, picked?: string | null): Promise<SeasonRef | null> {
    if (picked) {
      const { data } = await this.api.get<{ data: SeasonRef[] }>(`/special/seasons${this.game(pool)}`);
      const s = data.find((x) => x.id === picked) ?? data.find((x) => x.name.toLowerCase() === picked.toLowerCase());
      if (!s) throw new Error(`ไม่พบซีซั่น "${picked}"`);
      return { id: s.id, name: s.name };
    }
    return (await this.openSeasons(pool))[0] ?? null;
  }

  /** The ranks to pick from: the room's game's in-game ranks on the website, lowest first. */
  async ranks(pool?: PoolConfig): Promise<string[]> {
    const { data } = await this.api.get<{ data: { name: string }[] }>(`/special/ranks${this.game(pool)}`);
    return data.map((r) => r.name);
  }

  /** Everyone signed up (for one season with seasonId), by Discord account. The old list in pool.json is carried over to the website first. */
  async players(pool?: PoolConfig, seasonId?: string | null): Promise<Players> {
    await this.carryOver();
    const { data } = await this.api.get<{ data: ReserveRow[] }>(`/special/reserve/private${this.game(pool, { seasonId })}`);
    return Object.fromEntries(data.filter((r) => r.discordId).map((r) => [r.discordId!, toPlayer(r)]));
  }

  private async carryOver() {
    for (const [guildId, pool] of this.pools.entries()) {
      const old = Object.entries(pool.players ?? {});
      if (!old.length) continue;
      const res = await this.api.post<{ added: number; skipped: { discordId: string; reason: string }[] }>("/special/reserve/import", {
        players: old.map(([discordId, p]) => ({ discordId, name: p.name, uid: p.uid, server: p.server, rank: p.rank })),
      });
      this.log(`pool: carried ${res.added} sign-ups over to the website (${res.skipped.length} skipped)`, res.skipped);
      this.pools.set(guildId, { ...pool, players: {} });
    }
  }

  // ---------- Messages ----------

  /** The room's message: the seasons taking substitutes, and how many signed up for the newest of them. */
  panel(pool: PoolConfig, players: Players, ranks: string[], open: SeasonRef[] = []) {
    const list = Object.values(players);
    const byPosition = (["GUARD", "FORWARD", "CENTER", "ALL"] as const).map((p) => `${POSITION_SHORT[p]} **${list.filter((x) => x.position === p).length}**`);
    const byRank = ranks.map((r) => `${r} **${list.filter((p) => p.rank === r).length}**`);
    const board = siteLink(this.siteUrl, `/special${pool.gameId ? `?game=${encodeURIComponent(pool.gameId)}` : ""}`);
    const embed: APIEmbed = {
      title: `🎲 ลงชื่อตัวสำรอง: รายการเล่นเก่งปากเก่ง${pool.gameName ? ` · ${pool.gameName}` : ""}`.slice(0, 256),
      url: isPublicUrl(board) ? board : undefined,
      color: RED,
      description: [
        open.length
          ? `ตอนนี้เปิดรับตัวสำรอง: ${seasonNames(open)} สมัครแยกแต่ละซีซั่น กด 📝 **ลงชื่อ / แก้ข้อมูล** แล้วกรอก:`
          : "ตอนนี้ยังไม่เปิดรับตัวสำรองซีซั่นไหน (ผู้จัดเปิดได้ที่หน้าแอดมินบนเว็บ) คนที่ลงชื่อไว้แล้วกด 📝 แก้ข้อมูลได้ ข้อมูลที่ต้องกรอก:",
        "• ชื่อตัวละคร และ UID",
        "• Facebook (เบอร์โทรไม่ใส่ก็ได้) ผู้จัดเท่านั้นที่เห็น",
        "• ตำแหน่ง: บอลหลัก, บอลรอง, เซนเตอร์ หรือ All Around แล้วเลือกแรงค์ (ต้องเลือก)",
        "",
        "เวลามีงาน ผู้จัดจะสุ่มคนจากรายชื่อนี้ ถ้าถูกเลือกบอทจะแท็กชื่อคุณ ถ้าไม่สะดวก กด 🙋 **ไม่สะดวก** ใต้ประกาศ บอทจะสุ่มคนใหม่แทน",
        "สถิติและ MMR ของรายการนี้แยกจากรายการหลัก ดูได้ด้วย `/pool rank` หรือที่หน้าเว็บ",
        "",
        open.length ? `ลงชื่อ ${open[0].name} แล้ว **${list.length}** คน` : `ลงชื่อไว้ **${list.length}** คน`,
        byPosition.join(" · "),
        byRank.join(" · "),
      ].join("\n"),
    };
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`tp:reg:${pool.guildId}`).setLabel("ลงชื่อ / แก้ข้อมูล").setEmoji("📝").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`tp:out:${pool.guildId}`).setLabel("ถอนชื่อ").setEmoji("🚪").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`tp:list:${pool.guildId}`).setLabel("ดูข้อมูลของฉัน").setEmoji("👤").setStyle(ButtonStyle.Secondary),
    );
    return { embeds: [embed], components: [row], allowedMentions: { parse: [] as [] } };
  }

  private drawMessage(players: Players, d: Draw, note = "") {
    const known = (id: string) => players[id] ?? (d.names?.[id] ? ({ name: d.names[id] } as PoolPlayer) : undefined);
    const line = (id: string) => {
      const p = known(id);
      return p?.playerId ? playerLine(id, p) : p ? `${mention(id)} · **${p.name}**` : mention(id);
    };
    const sideName = (s: Draw["sides"][number], n: number) => (s.leaderId ? `ทีม ${mention(s.leaderId)}` : d.sides.length > 1 ? `ทีม ${n + 1}` : "ผู้เล่นที่ถูกสุ่ม");
    const fields = d.sides.map((s, n) => ({
      name: "​",
      value: `**${sideName(s, n)}**\n${s.leaderId ? `👑 ${mention(s.leaderId)}\n` : ""}${s.players.map(line).join("\n") || "-"}`.slice(0, 1024),
    }));
    const status = d.status === "CONFIRMED" ? "✅ ยืนยันทีมแล้ว" : d.status === "CANCELLED" ? "❌ ยกเลิกแล้ว" : "รอผู้จัดยืนยัน";
    const embed: APIEmbed = {
      title: `🎲 สุ่มผู้เล่น${drawTitle(d)} ${d.count} คน${d.seasonName ? ` · ${d.seasonName}` : ""}`.slice(0, 256),
      color: d.status === "CONFIRMED" ? GREEN : d.status === "CANCELLED" ? GREY : RED,
      description: [note, status].filter(Boolean).join("\n"),
      fields,
    };
    const picked = d.sides.flatMap((s) => s.players);
    const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
    if (d.status === "OPEN") {
      if (picked.length) {
        components.push(
          new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
            new StringSelectMenuBuilder()
              .setCustomId(`tp:sw:${d.id}`)
              .setPlaceholder("🔁 ผู้จัด: เปลี่ยนตัวผู้เล่น…")
              .addOptions(picked.map((id) => ({ label: (known(id)?.name ?? id).slice(0, 100), description: `UID ${players[id]?.uid ?? "-"}`.slice(0, 100), value: id }))),
          ),
        );
      }
      components.push(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(`tp:busy:${d.id}`).setLabel("ไม่สะดวก (คนที่ถูกสุ่ม)").setEmoji("🙋").setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`tp:re:${d.id}`).setLabel("สุ่มใหม่ทั้งหมด").setEmoji("🔄").setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`tp:ok:${d.id}`).setLabel("ยืนยันทีม").setEmoji("✅").setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`tp:no:${d.id}`).setLabel("ยกเลิก").setEmoji("❌").setStyle(ButtonStyle.Danger),
        ),
      );
    }
    return { embeds: [embed], components, allowedMentions: { users: d.status === "CANCELLED" ? [] : [...picked, ...d.sides.map((s) => s.leaderId).filter((x): x is string => Boolean(x))] } };
  }

  private registerModal(pool: PoolConfig, current?: PoolPlayer) {
    const box = (id: string, required: boolean, max: number, value?: string | null, placeholder?: string) => {
      const b = new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Short).setRequired(required).setMaxLength(max);
      if (placeholder) b.setPlaceholder(placeholder);
      return value ? b.setValue(value.slice(0, max)) : b;
    };
    return new ModalBuilder()
      .setCustomId(`tp:regm:${pool.guildId}`)
      .setTitle("ลงชื่อตัวสำรอง เล่นเก่งปากเก่ง")
      .addLabelComponents(
        new LabelBuilder().setLabel("ชื่อตัวละคร").setDescription("พิมพ์ให้ตรงกับในเกมทุกตัว ภาษาไทยได้ บอทใช้จับคู่แต้มรายคน").setTextInputComponent(box("name", true, 100, current?.name, "เช่น Bank")),
        new LabelBuilder().setLabel("UID").setTextInputComponent(box("uid", true, 40, current?.uid, "เช่น 812345678")),
        new LabelBuilder().setLabel("Facebook").setDescription("ชื่อ Facebook หรือลิงก์ facebook.com (ผู้จัดเท่านั้นที่เห็น)").setTextInputComponent(box("facebook", true, 200, current?.facebook, "เช่น Bank Overtime")),
        new LabelBuilder().setLabel("เบอร์โทร (ไม่ใส่ก็ได้)").setDescription("ผู้จัดเท่านั้นที่เห็น").setTextInputComponent(box("phone", false, 20, current?.phone, "เช่น 0812345678")),
        new LabelBuilder().setLabel("ตำแหน่ง").setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId("position")
            .setRequired(true)
            .setMinValues(1)
            .setMaxValues(1)
            .addOptions(POSITIONS.map((p) => ({ label: positionLabel(p.value), value: p.value, default: current?.position === p.value }))),
        ),
      );
  }

  /** After the form: the rank, one click. */
  private rankPicker(pool: PoolConfig, ranks: string[], current: string | null) {
    return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`tp:rank:${pool.guildId}`)
        .setPlaceholder("เลือกแรงค์ของคุณ")
        .addOptions(ranks.slice(0, 25).map((r) => ({ label: r.slice(0, 100), value: r.slice(0, 100), default: current === r }))),
    );
  }

  /** After the form, when several seasons are open: which one to sign up for (someone already on the list may skip it). */
  private seasonPicker(pool: PoolConfig, open: SeasonRef[], joined: SeasonRef[], onList: boolean) {
    const mine = new Set(joined.map((x) => x.id));
    const options = open.slice(0, 24).map((x) => ({ label: x.name.slice(0, 100), value: x.id, description: mine.has(x.id) ? "สมัครแล้ว (แก้ข้อมูล)" : undefined }));
    if (onList) options.push({ label: "ไม่สมัครเพิ่ม แก้ข้อมูลอย่างเดียว", value: "-", description: undefined });
    return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId(`tp:season:${pool.guildId}`).setPlaceholder("เลือกซีซั่นที่จะสมัคร").addOptions(options));
  }

  // ---------- Drawing ----------

  private fits(d: Pick<Draw, "rank" | "position">, p: PoolPlayer) {
    return (!d.rank || p.rank === d.rank) && (!d.position || p.position === d.position || p.position === "ALL");
  }

  /** Everyone who can be drawn now: fits the draw, not a leader, not out of this draw, not in another open draw. */
  private available(pool: PoolConfig, players: Players, d: Pick<Draw, "id" | "rank" | "position" | "excluded" | "sides">) {
    const taken = new Set<string>([...d.excluded, ...d.sides.flatMap((s) => [...s.players, ...(s.leaderId ? [s.leaderId] : [])])]);
    for (const other of Object.values(pool.draws)) if (other.id !== d.id && other.status === "OPEN") other.sides.forEach((s) => s.players.forEach((id) => taken.add(id)));
    return Object.entries(players)
      .filter(([id, p]) => this.fits(d, p) && !taken.has(id))
      .map(([id]) => id);
  }

  private shuffle<T>(xs: T[]) {
    const out = [...xs];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  private remember(players: Players, d: Draw) {
    d.names = { ...d.names };
    for (const id of d.sides.flatMap((s) => s.players)) if (players[id]) d.names[id] = players[id].name;
  }

  /** Fills the sides with `count` random players. Returns the problem in Thai when there aren't enough. */
  private fill(pool: PoolConfig, players: Players, d: Draw): string | null {
    d.sides.forEach((s) => (s.players = []));
    const free = this.available(pool, players, d);
    if (free.length < d.count) return `${drawTitle(d)} มีคนว่างให้สุ่มแค่ ${free.length} คน (ต้องการ ${d.count} คน)`;
    const picks = this.shuffle(free).slice(0, d.count);
    // Split as evenly as possible between the sides, in the shuffled order.
    picks.forEach((id, n) => d.sides[n % d.sides.length].players.push(id));
    this.remember(players, d);
    return null;
  }

  /** Replaces one picked player with someone chosen (or at random when `by` is null). */
  private swap(pool: PoolConfig, players: Players, d: Draw, out: string, by: string | null): { error: string } | { in: string } {
    const side = d.sides.find((s) => s.players.includes(out));
    if (!side) return { error: "คนนี้ไม่ได้อยู่ในรายชื่อที่สุ่มแล้ว" };
    const free = this.available(pool, players, d);
    const next = by ?? this.shuffle(free)[0];
    if (!next) return { error: `${drawTitle(d)} ไม่เหลือคนว่างให้สุ่มแทนแล้ว` };
    if (!free.includes(next)) return { error: "คนที่เลือกไม่ว่าง (อยู่ในทีมแล้ว หรือแรงค์/ตำแหน่งไม่ตรง)" };
    side.players[side.players.indexOf(out)] = next;
    d.excluded.push(out);
    this.remember(players, d);
    return { in: next };
  }

  private async editDraw(client: Client, players: Players, d: Draw, note = "") {
    if (!d.messageId) return;
    const channel = await client.channels.fetch(d.channelId).catch(() => null);
    const msg = channel?.isTextBased() ? await channel.messages.fetch(d.messageId).catch(() => null) : null;
    await msg?.edit(this.drawMessage(players, d, note)).catch((e: unknown) => this.log("pool draw edit failed:", e));
  }

  private async refreshPanel(client: Client, pool: PoolConfig, players?: Players) {
    if (!pool.panelMessageId) return;
    const channel = await client.channels.fetch(pool.channelId).catch(() => null);
    const msg = channel?.isTextBased() ? await channel.messages.fetch(pool.panelMessageId).catch(() => null) : null;
    if (!msg) return;
    const open = await this.openSeasons(pool).catch(() => null);
    if (!open) return;
    const list = players ?? (await this.players(pool, open[0]?.id).catch(() => null));
    const ranks = await this.ranks(pool).catch(() => null);
    if (list && ranks) await msg.edit(this.panel(pool, list, ranks, open)).catch(() => null);
  }

  // ---------- Commands ----------

  async onCommand(i: ChatInputCommandInteraction, info: MemberInfo) {
    const sub = i.options.getSubcommand();
    const pool = this.pools.get(i.guildId!);
    try {
      if (sub === "rank") return void (await this.showBoard(i, pool));
      if (sub === "setup") {
        if (!info.manageGuild && !(pool && this.isOrganizer(pool, i.user.id, info))) return void (await i.reply({ ephemeral: true, content: "เฉพาะแอดมินเซิร์ฟเวอร์หรือผู้จัด" }));
        const channelId = i.options.getChannel("channel")?.id ?? i.channelId;
        // The game: picked from the list (an id) or typed (a name). Each game keeps its own list.
        const typedGame = i.options.getString("game")?.trim();
        let gameId = pool?.gameId ?? null;
        let gameName = pool?.gameName ?? null;
        if (typedGame) {
          const { data: games } = await this.api.get<{ data: { id: string; name: string }[] }>("/games");
          const g = games.find((x) => x.id === typedGame) ?? games.find((x) => x.name.toLowerCase() === typedGame.toLowerCase());
          if (!g) return void (await i.reply({ ephemeral: true, content: `ไม่พบเกม "${typedGame}" (มี ${games.map((x) => x.name).join(", ") || "-"})` }));
          gameId = g.id;
          gameName = g.name;
        }
        const next: PoolConfig = {
          gameId,
          gameName,
          guildId: i.guildId!,
          channelId,
          panelMessageId: pool?.channelId === channelId ? pool.panelMessageId : null,
          organizerRoleId: i.options.getRole("organizer_role")?.id ?? pool?.organizerRoleId ?? null,
          ownerId: pool?.ownerId ?? i.user.id,
          players: pool?.players ?? {},
          draws: pool?.draws ?? {},
        };
        await i.deferReply({ ephemeral: true });
        this.pools.set(next.guildId, next);
        const open = await this.openSeasons(next);
        const [players, ranks] = await Promise.all([this.players(next, open[0]?.id), this.ranks(next)]);
        const channel = await i.client.channels.fetch(channelId).catch(() => null);
        if (!channel?.isSendable()) return void (await i.editReply("บอทส่งข้อความในห้องนั้นไม่ได้ ตรวจสิทธิ์ View Channel / Send Messages"));
        const old = next.panelMessageId && channel.isTextBased() ? await channel.messages.fetch(next.panelMessageId).catch(() => null) : null;
        if (old) await old.edit(this.panel(next, players, ranks, open));
        else next.panelMessageId = (await channel.send(this.panel(next, players, ranks, open))).id;
        this.pools.set(next.guildId, { ...this.pools.get(next.guildId)!, panelMessageId: next.panelMessageId });
        const gone = Object.values(players).filter((p) => !p.rank || !ranks.includes(p.rank));
        const warn = gone.length ? `\n⚠️ มี ${gone.length} คนที่ยังไม่มีแรงค์ในรายการ จะไม่ถูกสุ่มตามแรงค์จนกว่าจะกด 📝 แล้วเลือกแรงค์` : "";
        const seasons = open.length ? `\nเปิดรับ: ${seasonNames(open)}` : "\n⚠️ ตอนนี้ยังไม่เปิดรับตัวสำรองซีซั่นไหน เปิดได้ที่หน้าแอดมินบนเว็บ > ตัวสำรอง";
        return void (await i.editReply(`✅ ตั้งห้องลงชื่อตัวสำรองที่ <#${channelId}> แล้ว${next.gameName ? ` เกม: **${next.gameName}**` : ""} แรงค์ให้เลือก: ${ranks.join(", ")} (แก้รายการแรงค์ได้ที่หน้าแอดมินบนเว็บ > เกม)${seasons}${warn}`));
      }
      if (!pool) return void (await i.reply({ ephemeral: true, content: "ยังไม่ได้ตั้งห้องลงชื่อ ใช้ `/pool setup` ก่อน" }));
      if (!this.isOrganizer(pool, i.user.id, info)) return void (await i.reply({ ephemeral: true, content: "คำสั่งนี้สำหรับผู้จัด" }));
      // The draw is posted in the room; list and remove answer privately.
      if (sub !== "draw") await i.deferReply({ ephemeral: true });
      const say = (content: string) => (i.deferred ? i.editReply(content) : i.reply({ ephemeral: true, content }));
      // list and draw use one season's substitutes (picked, or the newest open one); remove takes a person off the whole list.
      let season: SeasonRef | null = null;
      if (sub !== "remove") {
        try {
          season = await this.drawSeason(pool, i.options.getString("season")?.trim() || null);
        } catch (e) {
          if (e instanceof ApiError) throw e;
          return void (await say(`❌ ${(e as Error).message}`));
        }
      }
      const players = await this.players(pool, season?.id);
      if (sub === "list") {
        const rank = i.options.getString("rank")?.replace(/^แรงค์/, "").trim() || null;
        const position = (i.options.getString("position") as SoloPosition | null) ?? null;
        const people = Object.entries(players).filter(([, p]) => this.fits({ rank, position }, p));
        const head = `**ตัวสำรอง${season ? ` ${season.name}` : " (ทุกซีซั่น)"}${rank || position ? ` ${drawTitle({ rank, position })}` : ""}** (${people.length} คน) · Facebook และเบอร์เห็นเฉพาะผู้จัด`;
        const lines = people.map(([id, p]) => privateLine(id, p));
        let text = head;
        for (const l of lines) {
          if (text.length + l.length > 1880) {
            text += `\n…และอีก ${lines.length - lines.indexOf(l)} คน (ดูทั้งหมดในหน้าแอดมินบนเว็บ)`;
            break;
          }
          text += `\n${l}`;
        }
        return void (await i.editReply({ content: people.length ? text : `${head}\n-`, allowedMentions: { parse: [] } }));
      }
      if (sub === "remove") {
        const user = i.options.getUser("user", true);
        const p = players[user.id];
        if (!p) return void (await i.editReply({ content: `${mention(user.id)} ไม่ได้ลงชื่อไว้`, allowedMentions: { parse: [] } }));
        await this.api.delete(`/special/reserve/${p.playerId}`);
        delete players[user.id];
        await this.refreshPanel(i.client, pool, players);
        return void (await i.editReply({ content: `🚪 เอา ${mention(user.id)} ออกจากรายชื่อแล้ว`, allowedMentions: { parse: [] } }));
      }
      // draw
      const rank = i.options.getString("rank")?.replace(/^แรงค์/, "").trim() || null;
      const position = (i.options.getString("position") as SoloPosition | null) ?? null;
      if (rank) {
        const ranks = await this.ranks(pool);
        if (!ranks.includes(rank)) return void (await say(`ไม่มีแรงค์ "${rank}" (มี ${ranks.join(", ")})`));
      }
      const count = i.options.getInteger("count", true);
      const a = i.options.getUser("player_a")?.id ?? null;
      const b = i.options.getUser("player_b")?.id ?? null;
      if ((a === null) !== (b === null)) return void (await say("ใส่ player_a และ player_b ทั้งคู่ (หรือไม่ใส่ทั้งคู่ เพื่อสุ่มเป็นกลุ่มเดียว)"));
      if (a && a === b) return void (await say("player_a กับ player_b ต้องเป็นคนละคน"));
      const d: Draw = {
        id: `${Date.now().toString(36)}${Math.floor(this.random() * 1e6).toString(36)}`,
        rank,
        position,
        count,
        sides: a && b ? [{ leaderId: a, players: [] }, { leaderId: b, players: [] }] : [{ leaderId: null, players: [] }],
        excluded: [],
        status: "OPEN",
        seasonId: season?.id ?? null,
        seasonName: season?.name ?? null,
        channelId: i.channelId,
        messageId: null,
        createdBy: i.user.id,
        createdAt: Date.now(),
      };
      const problem = this.fill(pool, players, d);
      if (problem) return void (await say(`❌ ${problem}`));
      pool.draws[d.id] = d;
      this.pools.set(pool.guildId, pool);
      await i.reply(this.drawMessage(players, d, `ผู้จัด ${mention(i.user.id)} สุ่มผู้เล่น`));
      d.messageId = (await i.fetchReply()).id;
      this.pools.set(pool.guildId, pool);
    } catch (e) {
      this.log("pool command failed:", e);
      const content = `❌ ${thaiError(e)}`;
      if (i.deferred || i.replied) await i.editReply(content).catch(() => null);
      else await i.reply({ ephemeral: true, content }).catch(() => null);
    }
  }

  /** /pool rank: the special events' own MMR ladder, top 10, for everyone. */
  private async showBoard(i: ChatInputCommandInteraction, pool?: PoolConfig) {
    await i.deferReply();
    const board = await this.api.get<{
      ranked: { rank: number; name: string; nickname: string | null; mmr: number; series: number; wins: number; losses: number; tier: { nameTh: string } }[];
      placing: unknown[];
      events: unknown[];
    }>(`/special${this.game(pool)}`);
    const link = siteLink(this.siteUrl, `/special${pool?.gameId ? `?game=${encodeURIComponent(pool.gameId)}` : ""}`);
    const lines = board.ranked.slice(0, 10).map((p) => `**${p.rank}.** ${p.nickname || p.name} · **${p.mmr}** MMR · ${p.tier.nameTh} · ชนะ ${p.wins} แพ้ ${p.losses}`);
    const embed: APIEmbed = {
      title: `🏆 อันดับ MMR รายการเล่นเก่งปากเก่ง${pool?.gameName ? ` · ${pool.gameName}` : ""}`.slice(0, 256),
      url: isPublicUrl(link) ? link : undefined,
      color: RED,
      description: [
        "MMR ของรายการนี้แยกจากรายการหลัก เริ่มที่ 1000 ทุกคน (ติดอันดับหลังแข่งครบ 3 ซีรีส์)",
        "",
        lines.join("\n") || "ยังไม่มีใครติดอันดับ",
        board.placing.length ? `\nกำลังเก็บซีรีส์: ${board.placing.length} คน` : "",
        isPublicUrl(link) ? `\nดูสถิติทั้งหมด: ${link}` : "",
      ].join("\n").trim(),
    };
    await i.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
  }

  async onAutocomplete(i: AutocompleteInteraction) {
    const pool = this.pools.get(i.guildId ?? "");
    if (i.options.getFocused(true).name === "game") {
      const typedGame = String(i.options.getFocused()).trim().toLowerCase();
      const { data } = await this.api.get<{ data: { id: string; name: string }[] }>("/games").catch(() => ({ data: [] as { id: string; name: string }[] }));
      return void (await i.respond(data.filter((g) => g.name.toLowerCase().includes(typedGame)).slice(0, 25).map((g) => ({ name: g.name.slice(0, 100), value: g.id }))));
    }
    if (i.options.getFocused(true).name === "season") {
      const typedSeason = String(i.options.getFocused()).trim().toLowerCase();
      const { data } = await this.api.get<{ data: (SeasonRef & { reserveOpen?: boolean })[] }>(`/special/seasons${this.game(pool)}`).catch(() => ({ data: [] as (SeasonRef & { reserveOpen?: boolean })[] }));
      return void (await i.respond(data.filter((x) => x.name.toLowerCase().includes(typedSeason)).slice(0, 25).map((x) => ({ name: `${x.name}${x.reserveOpen ? " (เปิดรับ)" : ""}`.slice(0, 100), value: x.id }))));
    }
    const typed = String(i.options.getFocused()).replace(/^แรงค์/, "").trim().toLowerCase();
    const ranks = (await this.ranks(pool).catch(() => [] as string[])).filter((r) => r.toLowerCase().includes(typed));
    await i.respond(ranks.slice(0, 25).map((r) => ({ name: r.slice(0, 100), value: r.slice(0, 100) })));
  }

  // ---------- Buttons, menus and forms ----------

  async onButton(i: ButtonInteraction, info: MemberInfo) {
    const [, action, id] = i.customId.split(":");
    try {
      if (action === "reg" || action === "out" || action === "list") {
        const pool = this.pools.get(id);
        if (!pool) return void (await i.reply({ ephemeral: true, content: "ยังไม่ได้ตั้งห้องลงชื่อ" }));
        if (action === "reg") {
          const mine = await this.mine(i.user.id, pool);
          return void (await i.showModal(this.registerModal(pool, mine ?? undefined)));
        }
        await i.deferReply({ ephemeral: true });
        const row = await this.mineRow(i.user.id, pool);
        if (action === "out") {
          if (!row) return void (await i.editReply("คุณยังไม่ได้ลงชื่อ"));
          // One season at a time (the details stay for the next one), or off the list altogether.
          const options = (row.seasons ?? []).slice(0, 24).map((x) => ({ label: `ถอนชื่อจาก ${x.name}`.slice(0, 100), value: x.id, description: "ข้อมูลยังอยู่ สมัครซีซั่นอื่นได้" }));
          options.push({ label: "ถอนชื่อทุกซีซั่น (ลบข้อมูลทั้งหมด)", value: "*", description: "ต้องกรอกใหม่ถ้าจะลงชื่ออีก" });
          return void (await i.editReply({
            content: "จะถอนชื่อจากซีซั่นไหน?",
            components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId(`tp:outs:${pool.guildId}`).setPlaceholder("เลือกซีซั่น").addOptions(options))],
          }));
        }
        const mine = row && toPlayer(row);
        const where = row && (seasonNames(row.seasons) ? `ซีซั่นที่สมัคร: ${seasonNames(row.seasons)}` : "ยังไม่ได้สมัครซีซั่นไหน กด 📝 เพื่อสมัคร");
        return void (await i.editReply(mine ? `คุณลงชื่อไว้:\n${privateLine(i.user.id, mine)}\n${where}\nกด 📝 เพื่อแก้ไข` : "คุณยังไม่ได้ลงชื่อ กด 📝 ลงชื่อ / แก้ข้อมูล"));
      }
      const found = this.findDraw(id);
      if (!found) return void (await i.reply({ ephemeral: true, content: "ไม่พบการสุ่มนี้แล้ว" }));
      const { pool, draw: d } = found;
      if (d.status !== "OPEN") return void (await i.reply({ ephemeral: true, content: d.status === "CONFIRMED" ? "ยืนยันทีมไปแล้ว" : "การสุ่มนี้ถูกยกเลิกแล้ว" }));
      if (action === "busy") {
        if (!d.sides.some((s) => s.players.includes(i.user.id))) return void (await i.reply({ ephemeral: true, content: "ปุ่มนี้สำหรับคนที่ถูกสุ่มเท่านั้น" }));
        const players = await this.players(pool, d.seasonId);
        const name = players[i.user.id]?.name ?? d.names?.[i.user.id] ?? "ผู้เล่น";
        const swapped = this.swap(pool, players, d, i.user.id, null);
        if ("error" in swapped) return void (await i.reply({ ephemeral: true, content: `รับทราบครับ แต่${swapped.error} ผู้จัดจะหาคนแทนให้` }));
        this.pools.set(pool.guildId, pool);
        return void (await i.update(this.drawMessage(players, d, `🙋 ${name} ไม่สะดวก สุ่ม ${players[swapped.in]?.name ?? ""} มาแทนแล้ว`)));
      }
      if (!this.isOrganizer(pool, i.user.id, info)) return void (await i.reply({ ephemeral: true, content: "ปุ่มนี้สำหรับผู้จัด" }));
      const players = await this.players(pool, d.seasonId);
      if (action === "re") {
        const before = d.sides.map((s) => s.players);
        const problem = this.fill(pool, players, d);
        if (problem) {
          d.sides.forEach((s, n) => (s.players = before[n]));
          return void (await i.reply({ ephemeral: true, content: `❌ ${problem}` }));
        }
        this.pools.set(pool.guildId, pool);
        return void (await i.update(this.drawMessage(players, d, `🔄 ${mention(i.user.id)} สุ่มใหม่ทั้งหมด`)));
      }
      d.status = action === "ok" ? "CONFIRMED" : "CANCELLED";
      this.pools.set(pool.guildId, pool);
      await i.update(this.drawMessage(players, d, action === "ok" ? `✅ ${mention(i.user.id)} ยืนยันทีมแล้ว` : `❌ ${mention(i.user.id)} ยกเลิกการสุ่มนี้`));
    } catch (e) {
      this.log("pool button failed:", e);
      const content = `❌ ${thaiError(e)}`;
      if (i.deferred || i.replied) await i.editReply(content).catch(() => null);
      else await i.reply({ ephemeral: true, content }).catch(() => null);
    }
  }

  async onSelect(i: AnySelectMenuInteraction, info: MemberInfo) {
    const [, action, id, out] = i.customId.split(":");
    try {
      if (action === "rank") return void (await this.pickRank(i as StringSelectMenuInteraction, id));
      if (action === "season") return void (await this.pickSeason(i as StringSelectMenuInteraction, id));
      if (action === "outs") return void (await this.leave(i as StringSelectMenuInteraction, id));
      const found = this.findDraw(id);
      if (!found) return void (await i.reply({ ephemeral: true, content: "ไม่พบการสุ่มนี้แล้ว" }));
      const { pool, draw: d } = found;
      if (d.status !== "OPEN") return void (await i.reply({ ephemeral: true, content: "การสุ่มนี้ปิดแล้ว" }));
      if (!this.isOrganizer(pool, i.user.id, info)) return void (await i.reply({ ephemeral: true, content: "เปลี่ยนตัวได้เฉพาะผู้จัด" }));
      const value = (i as StringSelectMenuInteraction).values[0];
      const players = await this.players(pool, d.seasonId);
      const nameOf = (pid: string) => players[pid]?.name ?? d.names?.[pid] ?? pid;
      if (action === "sw") {
        // Step 1: who goes out. Step 2 (private): who comes in, at random or by hand.
        const free = this.available(pool, players, d);
        const options = [{ label: "🎲 สุ่มคนใหม่", value: "*", description: `${drawTitle(d)} ว่าง ${free.length} คน` }].concat(
          free.slice(0, 24).map((pid) => ({ label: players[pid].name.slice(0, 100), value: pid, description: `UID ${players[pid].uid ?? "-"} · ${positionText(players[pid].position)}`.slice(0, 100) })),
        );
        return void (await i.reply({
          ephemeral: true,
          content: `เปลี่ยน **${nameOf(value)}** เป็นใคร?${free.length > 24 ? " (โชว์ 24 คนแรก ที่เหลือใช้สุ่ม)" : ""}`,
          components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId(`tp:swp:${d.id}:${value}`).setPlaceholder("เลือกคนที่จะลงแทน").addOptions(options))],
        }));
      }
      // swp: the swap itself.
      const swapped = this.swap(pool, players, d, out, value === "*" ? null : value);
      if ("error" in swapped) return void (await i.update({ content: `❌ ${swapped.error}`, components: [] }));
      this.pools.set(pool.guildId, pool);
      const change = `${nameOf(out)} ออก ${nameOf(swapped.in)} เข้า`;
      await i.update({ content: `🔁 เปลี่ยนแล้ว: ${change}`, components: [] });
      await this.editDraw(i.client, players, d, `🔁 ${mention(i.user.id)} เปลี่ยนตัว: ${change}`);
    } catch (e) {
      this.log("pool menu failed:", e);
      const content = `❌ ${thaiError(e)}`;
      if (i.deferred || i.replied) await i.editReply(content).catch(() => null);
      else await i.reply({ ephemeral: true, content }).catch(() => null);
    }
  }

  /** The member's own sign-up with their contact details and seasons, or null. */
  private async mineRow(discordId: string, pool: PoolConfig): Promise<ReserveRow | null> {
    const { data } = await this.api.get<{ data: ReserveRow | null }>(`/members/${discordId}/reserve${this.game(pool)}`);
    return data;
  }

  private async mine(discordId: string, pool: PoolConfig): Promise<PoolPlayer | null> {
    const data = await this.mineRow(discordId, pool);
    return data ? toPlayer(data) : null;
  }

  async onModal(i: ModalSubmitInteraction) {
    const [, , guildId] = i.customId.split(":");
    const pool = this.pools.get(guildId);
    if (!pool) return void (await i.reply({ ephemeral: true, content: "ยังไม่ได้ตั้งห้องลงชื่อ" }));
    const text = (k: string) => {
      try {
        return i.fields.getTextInputValue(k)?.trim() ?? "";
      } catch {
        return "";
      }
    };
    const name = text("name");
    const uid = text("uid");
    if (!name || !uid) return void (await i.reply({ ephemeral: true, content: "❌ กรอกให้ครบทั้ง ชื่อตัวละคร และ UID กด 📝 อีกครั้ง" }));
    let position: string | undefined;
    try {
      position = i.fields.getStringSelectValues("position")[0];
    } catch {
      position = undefined;
    }
    try {
      await i.deferReply({ ephemeral: true });
      const [before, ranks, open] = await Promise.all([this.mineRow(i.user.id, pool), this.ranks(pool), this.openSeasons(pool)]);
      // One season open: that one. None: someone on the list only changes the details (a newcomer is told sign-ups are closed). Several: they pick.
      const seasonId = open.length === 1 ? open[0].id : open.length === 0 ? (before ? null : undefined) : undefined;
      const form: PendingForm = { uid, name, position, facebook: text("facebook"), phone: text("phone") || null, seasonId, at: Date.now() };
      const needsRank = !before?.rank || !ranks.includes(before.rank);
      const needsSeason = open.length > 1;
      if (needsRank || needsSeason) {
        // What doesn't fit in the form comes after it: check the form now, save it once the season and rank are picked.
        await this.api.post(`/members/${i.user.id}/reserve/check`, { uid, name, gameId: pool.gameId ?? undefined, position, facebook: form.facebook, phone: form.phone, seasonId: seasonId ?? open[0]?.id });
        this.pending.set(i.user.id, form);
        if (needsSeason) {
          return void (await i.editReply({ content: `📝 อีกขั้น: **เลือกซีซั่นที่จะสมัคร** (เปิดรับ ${open.length} ซีซั่น สมัครทีละซีซั่น)`, components: [this.seasonPicker(pool, open, before?.seasons ?? [], Boolean(before))] }));
        }
        return void (await i.editReply({ content: "📝 อีกขั้นเดียว: **เลือกแรงค์ของคุณ** ด้านล่าง แล้วระบบจะบันทึกการลงชื่อให้", components: [this.rankPicker(pool, ranks, null)] }));
      }
      // The website checks the form first, then links (or creates) the character with this UID.
      const me = await this.save(i.user.id, pool, form, before!.rank!, before!.seasons);
      await i.editReply({ content: `${this.savedText(me, form)}\nเปลี่ยนแรงค์ได้ด้านล่าง`, components: [this.rankPicker(pool, ranks, me.player.rank)] });
      await this.refreshPanel(i.client, pool);
    } catch (e) {
      const msg = `❌ ${thaiError(e)} กด 📝 อีกครั้ง`;
      if (i.deferred || i.replied) await i.editReply({ content: msg, components: [] }).catch(() => null);
      else await i.reply({ ephemeral: true, content: msg }).catch(() => null);
    }
  }

  /** Saves the form; `had` are the seasons signed up for before, so re-saving one only reads as an edit. */
  private async save(discordId: string, pool: PoolConfig, f: PendingForm, rank: string, had: SeasonRef[] = []) {
    const { data } = await this.api.post<{ data: ReserveRow & { joinedSeason?: SeasonRef | null } }>(`/members/${discordId}/reserve`, {
      uid: f.uid,
      name: f.name,
      gameId: pool.gameId ?? undefined,
      position: f.position,
      facebook: f.facebook,
      phone: f.phone,
      rank,
      seasonId: f.seasonId ?? undefined,
    });
    const joined = data.joinedSeason && !had.some((x) => x.id === data.joinedSeason!.id) ? data.joinedSeason : null;
    return { player: toPlayer(data), joined, seasons: data.seasons ?? [] };
  }

  /** What the member sees once the form is saved. */
  private savedText(me: Awaited<ReturnType<PoolManager["save"]>>, f: PendingForm) {
    const p = me.player;
    const renamed = p.name !== f.name ? `\n(UID ${f.uid} อยู่ในระบบแล้วในชื่อ **${p.name}** ถ้าชื่อผิดให้แจ้งผู้จัด)` : "";
    const head = me.joined ? `✅ ลงชื่อ **${me.joined.name}** แล้ว` : "✅ แก้ข้อมูลแล้ว";
    const seasons = seasonNames(me.seasons) ? `\nซีซั่นที่สมัคร: ${seasonNames(me.seasons)}` : "\nยังไม่ได้สมัครซีซั่นไหน";
    return `${head}: **${p.name}** (UID ${p.uid}) · ${positionText(p.position)} · ${rankText(p.rank)}${renamed}${seasons}`;
  }

  /** The season picked after the form; then the rank when it is still missing, else the form is saved. */
  private async pickSeason(i: StringSelectMenuInteraction, guildId: string) {
    const pool = this.pools.get(guildId);
    if (!pool) return void (await i.update({ content: "ยังไม่ได้ตั้งห้องลงชื่อ", components: [] }));
    const form = this.pending.get(i.user.id);
    if (!form || Date.now() - form.at >= PENDING_MS) {
      this.pending.delete(i.user.id);
      return void (await i.update({ content: "ฟอร์มหมดเวลาแล้ว กด 📝 ลงชื่อ / แก้ข้อมูล อีกครั้ง", components: [] }));
    }
    form.seasonId = i.values[0] === "-" ? null : i.values[0];
    const [before, ranks] = await Promise.all([this.mineRow(i.user.id, pool), this.ranks(pool)]);
    if (!before?.rank || !ranks.includes(before.rank)) {
      return void (await i.update({ content: "📝 อีกขั้นเดียว: **เลือกแรงค์ของคุณ** ด้านล่าง แล้วระบบจะบันทึกการลงชื่อให้", components: [this.rankPicker(pool, ranks, null)] }));
    }
    const me = await this.save(i.user.id, pool, form, before.rank, before.seasons);
    this.pending.delete(i.user.id);
    await i.update({ content: `${this.savedText(me, form)}\nถ้าถูกสุ่มไปช่วยแข่ง บอทจะแท็กชื่อคุณ`, components: [] });
    await this.refreshPanel(i.client, pool);
  }

  /** Leaves the season picked, or the whole list with "*". */
  private async leave(i: StringSelectMenuInteraction, guildId: string) {
    const pool = this.pools.get(guildId);
    if (!pool) return void (await i.update({ content: "ยังไม่ได้ตั้งห้องลงชื่อ", components: [] }));
    const value = i.values[0];
    const row = await this.mineRow(i.user.id, pool);
    if (!row) return void (await i.update({ content: "คุณยังไม่ได้ลงชื่อ", components: [] }));
    const season = row.seasons?.find((x) => x.id === value);
    if (value !== "*" && !season) return void (await i.update({ content: "คุณไม่ได้สมัครซีซั่นนี้แล้ว", components: [] }));
    try {
      await this.api.delete(`/members/${i.user.id}/reserve${this.game(pool, { seasonId: season?.id })}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return void (await i.update({ content: "คุณยังไม่ได้ลงชื่อ", components: [] }));
      throw e;
    }
    await i.update({
      content: season ? `🚪 ถอนชื่อจาก **${season.name}** แล้ว จะไม่ถูกสุ่มในซีซั่นนี้ (ข้อมูลยังอยู่ กด 📝 สมัครใหม่ได้)` : "🚪 ถอนชื่อทุกซีซั่นแล้ว จะไม่ถูกสุ่มอีก (ลงชื่อใหม่ได้ทุกเมื่อ)",
      components: [],
    });
    await this.refreshPanel(i.client, pool);
  }

  private async pickRank(i: StringSelectMenuInteraction, guildId: string) {
    const pool = this.pools.get(guildId);
    const rank = i.values[0];
    if (!pool) return void (await i.update({ content: "ยังไม่ได้ตั้งห้องลงชื่อ", components: [] }));
    const form = this.pending.get(i.user.id);
    if (form && Date.now() - form.at < PENDING_MS) {
      const had = (await this.mineRow(i.user.id, pool))?.seasons ?? [];
      const me = await this.save(i.user.id, pool, form, rank, had);
      this.pending.delete(i.user.id);
      await i.update({ content: `${this.savedText(me, form)}\nถ้าถูกสุ่มไปช่วยแข่ง บอทจะแท็กชื่อคุณ`, components: [] });
      return void (await this.refreshPanel(i.client, pool));
    }
    this.pending.delete(i.user.id);
    const { data } = await this.api.get<{ data: ReserveRow | null }>(`/members/${i.user.id}/reserve${this.game(pool)}`);
    if (!data) return void (await i.update({ content: "คุณยังไม่ได้ลงชื่อ กด 📝 ลงชื่อ / แก้ข้อมูล", components: [] }));
    if (!data.position || !data.facebook) return void (await i.update({ content: "กรอก Facebook และตำแหน่งก่อน: กด 📝 ลงชื่อ / แก้ข้อมูล", components: [] }));
    await this.api.post(`/members/${i.user.id}/reserve`, { playerId: data.playerId, position: data.position, facebook: data.facebook, phone: data.phone ?? null, rank });
    await i.update({ content: `✅ บันทึกแล้ว: **${data.player.nickname || data.player.name}** · ${positionText(data.position)} · ${rankText(rank)}\nถ้าถูกสุ่มไปช่วยแข่ง บอทจะแท็กชื่อคุณ`, components: [] });
    await this.refreshPanel(i.client, pool);
  }

  private findDraw(id: string) {
    for (const [, pool] of this.pools.entries()) if (pool.draws[id]) return { pool, draw: pool.draws[id] };
    return null;
  }
}
