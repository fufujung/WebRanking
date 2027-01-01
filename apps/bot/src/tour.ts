/**
 * Running a tournament from Discord: /tour (organizers), /register and /roster (teams),
 * a private room per match with check-in, walkover and dispute buttons, and announcements
 * as the bracket moves on. The bracket itself lives in the API; this keeps Discord in step.
 */
import { teammatesButton } from "./contact.js";
import { seasonChoices } from "./season.js";
import path from "node:path";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  FileUploadBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  StringSelectMenuBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  type APIEmbed,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type ModalSubmitInteraction,
  type AnySelectMenuInteraction,
  type StringSelectMenuInteraction,
  type UserSelectMenuInteraction,
  OverwriteType,
  type OverwriteResolvable,
  type User,
  type TextChannel,
} from "discord.js";
import { ApiError, thaiError, type Api } from "./api.js";
import { productionMessage, stageFilter, type ProductionView } from "./production.js";
import { feedbackModal, feedbackPanel, feedbackSummaryEmbed, submitFeedbackModal, type FeedbackReport, type FeedbackStatus } from "./feedback.js";
import { isPublicUrl, shortTeamNames, siteLink } from "./format.js";
import { JsonStore } from "./store.js";
import { downloadWithFetch, imageAttachments, type Download } from "./results.js";
import { BRACKET_PNG, bracketPictureKey, bracketPng, bracketPostKey } from "./bracketImage.js";

import {
  championEmbed,
  draftEmbed,
  leadersEmbed,
  LEADER_STATS,
  picksEmbed,
  overviewEmbed,
  parseThaiTime,
  registrationPanel,
  resultLine,
  roomEmbed,
  rosterLines,
  teamMemberIds,
  when,
} from "./tourFormat.js";
import type { Bracket, BracketMatch, Entry, Format } from "./types.js";
import type { DraftStats, Leaders } from "./tourFormat.js";
import { walkoverBlacklistLine } from "./blacklist.js";
import { drawnButtons, drawnPanel, drawView, POSITIONS, positionLabel, rankProofButton, rankProofModal, soloButtons, teamNameButton, teamNameModal, soloModal, soloPanel, type Character, type SoloDraw, type SoloView } from "./solo.js";
/** Results within this time of the last new bracket post are shown by editing it; then posted anew once. */
const REPOST_GAP_MS = 60_000;

/** What the bot remembers about a tournament it runs in a server. */
export interface TourConfig {
  tournamentId: string;
  guildId: string;
  ownerId: string;
  organizerRoleId: string | null;
  announceChannelId: string;
  /** Categories the bot made or was given for match rooms (Discord allows 50 channels per category). */
  /** "team" holds the teams' own rooms, "match" the open match rooms; none: chosen by the organizer, takes either. */
  categories: { id: string; count: number; kind?: CategoryKind }[];
  /** Categories that hold the rooms of finished matches ("✅ แข่งจบแล้ว"), out of the way at the bottom. */
  doneCategories?: { id: string; count: number }[];
  panel: { channelId: string; messageId: string } | null;
  draft: { channelId: string; messageId: string } | null;
  /** The pairings and results of the bracket post last posted anew (see refreshOverview). */
  postedKey?: string;
  rooms: Record<string, Room>;
  /** Each team's own text room for the whole tournament (that team, the organizers and the bot), by team id. */
  teamRooms?: Record<string, TeamVoice>;
  /** Each team's Discord role (made and handed out by the bot), by team id: opens that team's rooms. */
  teamRoles?: Record<string, { id: string; name: string; memberIds: string[] }>;
  /** Bracket matches whose result was already announced. */
  announced: string[];
  finished: boolean;
  createdAt: number;
  /** The tournament's name when the panel was last drawn, for the message after it is deleted on the website. */
  name?: string;
  /** What the bracket looked like at the last sync, to notice changes made on the website (not through the bot). */
  seen?: { status?: string; panel?: string; draft?: string | null; roster?: string; names?: string };
}

export type CategoryKind = "team" | "match";
/** What reading a room's pictures needs from a Discord channel. */
type PictureChannel = {
  messages: {
    fetch(o: { limit: number; before?: string }): Promise<Map<string, { id: string; attachments: Map<string, { url: string; name: string; contentType: string | null; size: number }> }>>;
  };
};
/** Category names say what is inside, so a long list reads at a glance. */
const CATEGORY_TITLE: Record<CategoryKind, string> = { team: "💬 ห้องทีม", match: "⚔️ ห้องแข่ง" };

export interface Room {
  channelId: string;
  /** The match's voice channel, next to the text room (absent for rooms made before voice rooms existed). */
  voiceChannelId?: string | null;
  /** Each team's own voice room (only that team and the organizers), while the match is open. */
  teamVoice?: { A: TeamVoice | null; B: TeamVoice | null };
  headerId: string;
  teamAId: string;
  teamBId: string;
  /** Discord accounts given access, to add/remove on roster changes. */
  memberIds: string[];
  scheduledAt: string | null;
  closed: boolean;
  reminded: boolean;
  /** The last "past the deadline" notice posted, so each situation is announced once. */
  lateNotice: string | null;
  /** Whether the header shows a dispute, to redraw it when an organizer settles one on the website. */
  disputed?: boolean;
  /** The "แข่งจบแล้ว" category the finished match's rooms were moved into. */
  doneCategoryId?: string | null;
}

/** The version of the Facebook buttons in team rooms; a room with an older one gets the new message once. */
const CONTACT_VERSION = 3;
/** Our Facebook message in team rooms made before the buttons were part of the welcome. */
const CONTACT_TEXT = "📘 ทักกันทาง Facebook: กด **ใส่ Facebook ของฉัน** แล้ววางลิงก์โปรไฟล์ (ไม่ต้องเข้าเว็บ) จากนั้นกด **Facebook เพื่อนร่วมทีม** เพื่อดูของเพื่อน (เห็นคนเดียว)";
/** How the team room's welcome message starts; it is never removed. */
const WELCOME_MARK = "🔒 ห้องแชทของทีม";

export interface TeamVoice {
  id: string;
  /** Discord accounts let in, to add/remove on roster changes. */
  memberIds: string[];
  /** The teammates' Facebook button is posted in the room (rooms made before it get it once). */
  contactPosted?: boolean;
  /** Which version of the Facebook buttons the room has (2: "ใส่ Facebook ของฉัน" first), and that message. */
  contactVersion?: number;
  contactMessageId?: string;
}

export interface MemberInfo {
  roleIds: string[];
  manageGuild: boolean;
}

const ROOM_ALLOW = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks];
const VOICE_ALLOW = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak, PermissionFlagsBits.Stream, PermissionFlagsBits.UseVAD];
const VOICE_EDIT = { ViewChannel: true, Connect: true, Speak: true, Stream: true, UseVAD: true };
const CATEGORY_LIMIT = 48;
/**
 * Overwrites always say whether they are for a member or a role: without it discord.js looks the id up in its
 * cache and refuses ("Supplied parameter is not a cached User or Role") when the bot hasn't seen that account
 * since it started (2026-12-22: the organizer after a restart, so no match room could be made).
 */
const MEMBER = { type: OverwriteType.Member } as const;
/** How often open match rooms are checked for players who joined the server after the room was made. */
const MEMBER_CHECK_MS = 60_000;
/** Discord allows 250 roles in a server; a tournament bigger than this gets no team roles. */
const MAX_TEAM_ROLES = 100;
/** Channels per match: the text room, the shared voice room and one voice room per team. */
const ROOM_SLOTS = 4;
const REMIND_BEFORE = 10 * 60_000;
/** Every this many syncs (30 s apart), finished tournaments are checked too. */
const ALL_TOURS_EVERY = 10;

/** Keeps channel names readable: lower case, Thai and Latin letters, digits and dashes. */
export function channelSlug(s: string) {
  return s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "team";
}

/** A team's name without the tournament's name in front ("Street Rivals Showdown ทีม 3" → "ทีม 3"), for short room names. */
export function shortTeamName(team: string, tournament: string) {
  const t = team.trim();
  const prefix = tournament.trim();
  if (!prefix || t.length <= prefix.length || t.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) return t;
  const rest = t.slice(prefix.length).replace(/^[\s\-·:|]+/, "").trim();
  return rest || t;
}

/** Match room names: just the match number and the two teams, e.g. "แมตช์23-ทีม-3-vs-ทีม-8" and "🔊 แมตช์ 23 ทีม 3 vs ทีม 8". */
export function matchRoomNames(tournament: string, number: number, teamA: string, teamB: string) {
  const a = shortTeamName(teamA, tournament);
  const b = shortTeamName(teamB, tournament);
  return {
    text: `แมตช์${number}-${channelSlug(a)}-vs-${channelSlug(b)}`.slice(0, 100),
    voice: `🔊 แมตช์ ${number} ${a} vs ${b}`.slice(0, 100),
  };
}

/** A team's private room name: "ทีม-3", not "ทีม-ทีม-3". */
export function teamRoomName(team: string, tournament: string) {
  const slug = channelSlug(shortTeamName(team, tournament));
  return slug.startsWith("ทีม") ? slug : `ทีม-${slug}`;
}

export function roomButtons(tid: string, m: BracketMatch, disabled = false) {
  const id = (action: string) => `tr:${action}:${tid}:${m.id}`;
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(id("tci")).setLabel("เช็คอิน").setEmoji("✋").setStyle(ButtonStyle.Success).setDisabled(disabled),
      new ButtonBuilder().setCustomId(id("tsr")).setLabel("ส่งผลการแข่ง").setEmoji("📸").setStyle(ButtonStyle.Primary).setDisabled(disabled),
      new ButtonBuilder().setCustomId(id("two")).setLabel("ขอชนะบาย").setEmoji("🏳️").setStyle(ButtonStyle.Secondary).setDisabled(disabled),
      new ButtonBuilder().setCustomId(id("tdp")).setLabel("แจ้งผู้จัด / แย้งผล").setEmoji("⚠️").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(id("tad")).setLabel("ผู้จัด").setEmoji("🛠️").setStyle(ButtonStyle.Primary),
    ),
  ];
}

/** The result form: the winner, the series score and the scoreboard screenshots, posted into the match room. */
export function resultModal(tid: string, b: Bracket, m: BracketMatch) {
  const a = m.teamA!.name;
  const bb = m.teamB!.name;
  const bestOf = m.bestOf ?? b.bestOf;
  const need = Math.ceil(bestOf / 2);
  return new ModalBuilder()
    .setCustomId(`tr:tsm:${tid}:${m.id}`)
    .setTitle(`ส่งผล M${m.number}`.slice(0, 45))
    .addLabelComponents(
      new LabelBuilder()
        .setLabel("ทีมที่ชนะ")
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId("winner")
            .setRequired(true)
            .setMinValues(1)
            .setMaxValues(1)
            .addOptions({ label: a.slice(0, 100), value: "A", emoji: "🔵" }, { label: bb.slice(0, 100), value: "B", emoji: "🔴" }),
        ),
      new LabelBuilder()
        .setLabel("สกอร์ (ทีมที่ชนะ - ทีมที่แพ้)")
        .setDescription(`Bo${bestOf}: ทีมที่ชนะต้องได้ ${need} เกม เช่น ${need}-${Math.max(0, need - 1)}`.slice(0, 100))
        .setTextInputComponent(new TextInputBuilder().setCustomId("score").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(7).setPlaceholder(`${need}-${Math.max(0, need - 1)}`)),
      new LabelBuilder()
        .setLabel("รูปสกอร์บอร์ด (ทุกเกม)")
        .setDescription("แนบได้สูงสุด 6 รูป บอทจะโพสต์ลงห้องแชทนี้และอ่านสถิติให้")
        .setFileUploadComponent(new FileUploadBuilder().setCustomId("shots").setRequired(true).setMinValues(1).setMaxValues(6)),
    );
}

/**
 * Reads the result form's score ("2-1", "0-2", "2 : 1") for a best-of series. The higher number always goes to the
 * team picked as the winner, whichever order it was typed in. Returns the problem in Thai when it doesn't add up.
 */
export function parseSeriesScore(text: string, winner: "A" | "B", bestOf: number, names: { A: string; B: string }): { scoreA: number; scoreB: number } | { error: string } {
  const m = /^\s*(\d{1,2})\s*[-–:]\s*(\d{1,2})\s*$/.exec(text);
  if (!m) return { error: `อ่านสกอร์ "${text.slice(0, 20)}" ไม่ออก ใส่แบบ 2-1` };
  const w = Math.max(Number(m[1]), Number(m[2]));
  const l = Math.min(Number(m[1]), Number(m[2]));
  const need = Math.ceil(bestOf / 2);
  if (w === l) return { error: `สกอร์ ${w}-${l} เสมอกัน ทีมที่ชนะต้องได้ ${need} เกม` };
  if (w !== need) return { error: `Bo${bestOf} ทีมที่ชนะ (${names[winner]}) ต้องได้ ${need} เกม (ส่งมา ${w}-${l})` };
  return winner === "A" ? { scoreA: w, scoreB: l } : { scoreA: l, scoreB: w };
}

function organizerButtons(tid: string, m: BracketMatch, force = false) {
  const id = (action: string, extra = "") => `tr:${action}:${tid}:${m.id}${extra}`;
  const f = force ? ":f" : "";
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(id("taw", `:A${f}`)).setLabel(`${m.teamA?.name ?? "A"} ชนะ`.slice(0, 80)).setEmoji("🏆").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(id("taw", `:B${f}`)).setLabel(`${m.teamB?.name ?? "B"} ชนะ`.slice(0, 80)).setEmoji("🏆").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(id("tro", f)).setLabel("ยกเลิกผล ให้แข่งใหม่").setEmoji("↩️").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(id("trs")).setLabel("ปิดเรื่องแย้ง").setEmoji("✅").setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`tr:tep:${tid}`).setLabel("จบทัวร์นาเมนต์").setEmoji("🏁").setStyle(ButtonStyle.Danger),
    ),
  ];
}

/** Confirms ending a tournament: keep the match rooms, or delete them too. */
export function endButtons(tid: string) {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`tr:ten:${tid}:clean`).setLabel("จบทัวร์ และลบห้องแข่ง").setEmoji("🏁").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`tr:ten:${tid}:keep`).setLabel("จบทัวร์ เก็บห้องไว้ก่อน").setEmoji("🏁").setStyle(ButtonStyle.Secondary),
    ),
  ];
}

/** Some pictures couldn't be copied to the website: delete the rooms anyway, or keep them. */
function forceCleanButtons(tid: string) {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`tr:ten:${tid}:force`).setLabel("ลบห้องเลย (รูปที่เก็บไม่ได้จะหาย)").setEmoji("🗑️").setStyle(ButtonStyle.Danger),
    ),
  ];
}

/** What ending a tournament now means, before the organizer confirms. */
function endQuestion(b: Bracket) {
  const left = b.matches.filter((m) => m.status === "READY" || m.status === "PENDING").length;
  if (b.status === "DONE") {
    return [
      `ทัวร์ **${b.name}** จบแล้ว กดปุ่มด้านล่างเพื่อลบห้องแข่ง ห้องทีม และยศทีมทั้งหมด`,
      "ก่อนลบ บอทจะเก็บรูปทุกรูปในห้องแข่งขึ้นเว็บ (หน้าแมตช์ > ภาพเพิ่มเติม) ถ้าเก็บรูปไหนไม่ได้ จะยังไม่ลบและบอกก่อน",
    ].join("\n");
  }
  return [
    `🏁 จบทัวร์ **${b.name}** ตอนนี้เลยไหม?`,
    left ? `ยังมี ${left} แมตช์ที่ยังไม่ได้แข่ง จะไม่ได้แข่งและไม่มีผล ทีมที่ตกรอบไปแล้วได้อันดับตามรอบที่ไปถึง` : "ทุกแมตช์แข่งครบแล้ว",
    "จบแล้วบันทึกผลแมตช์ที่ค้างไม่ได้อีก และบอทจะไม่สร้างห้องแข่งใหม่",
    "ถ้าเลือกลบห้อง บอทจะเก็บรูปทุกรูปในห้องแข่งขึ้นเว็บก่อน",
  ].join("\n");
}

function draftButtons(tid: string, siteUrl?: string) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`tr:tsd:${tid}:random`).setLabel("สุ่มใหม่").setEmoji("🔀").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`tr:tsd:${tid}:rating`).setLabel("เรียงตาม Ranking").setEmoji("📊").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`tr:tst:${tid}`).setLabel("ยืนยันและเริ่มแข่ง").setEmoji("✅").setStyle(ButtonStyle.Success),
  );
  const link = siteLink(siteUrl, `/admin/tournaments/${tid}`);
  if (isPublicUrl(link)) row.addComponents(new ButtonBuilder().setLabel("จัดสายเองบนเว็บ").setStyle(ButtonStyle.Link).setURL(link));
  return [row];
}

export function panelButtons(tid: string, open = true) {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`tr:treg:${tid}`).setLabel("สมัครทีม").setEmoji("📝").setStyle(ButtonStyle.Success).setDisabled(!open),
      new ButtonBuilder().setCustomId(`tr:tmy:${tid}`).setLabel("จัดการทีมของฉัน").setEmoji("⚙️").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`tr:tls:${tid}`).setLabel("ดูทีมและรายชื่อ").setEmoji("👥").setStyle(ButtonStyle.Secondary),
    ),
  ];
}

/** What only the captain sees (ephemeral): change the roster, hand over the captaincy, withdraw before the start. */
function captainButtons(tid: string, team: Entry, b: Bracket) {
  const started = b.status === "LIVE" || b.status === "DONE";
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`tr:ted:${tid}:${team.id}`).setLabel("แก้รายชื่อ").setEmoji("✏️").setStyle(ButtonStyle.Primary).setDisabled(b.rosterLocked),
      new ButtonBuilder().setCustomId(`tr:tcp:${tid}:${team.id}`).setLabel("โอนหัวหน้าทีม").setEmoji("👑").setStyle(ButtonStyle.Secondary).setDisabled(b.rosterLocked),
      new ButtonBuilder().setCustomId(`tr:twd:${tid}:${team.id}`).setLabel("ถอนทีม").setEmoji("🚪").setStyle(ButtonStyle.Danger).setDisabled(started),
    ),
  ];
}

/** The sign-up form, or (with a team) the roster form: one player per line, plus teammates on Discord for the match rooms. */
/** Discord's reason a room could not be made, in Thai with what to do about it. */
export function roomError(reason: string) {
  if (/Missing Permissions/i.test(reason)) return "บอทไม่มีสิทธิ์พอ ไปที่ Server Settings → Roles แล้วให้ยศของบอทมี Manage Channels และ Manage Roles และลากยศบอทขึ้นไปไว้บนสุด ถ้าเลือกหมวด (category) เอง ให้เช็คว่าในหมวดนั้นบอทมองเห็นและจัดการห้องได้";
  if (/Missing Access/i.test(reason)) return "บอทมองไม่เห็นหมวด (category) ที่ใช้สร้างห้อง เปิดสิทธิ์ View Channel และ Manage Channels ให้บอทในหมวดนั้น";
  if (/Maximum number of (server|guild) channels/i.test(reason)) return "เซิร์ฟเวอร์มีห้องครบ 500 ห้องแล้ว ใช้ /tour cleanup ลบห้องแข่งของทัวร์ที่จบแล้ว";
  return `ดิสคอร์ดแจ้งว่า "${reason.slice(0, 300)}" (แคปข้อความนี้ส่งให้ทีมพัฒนาได้)`;
}

/** A turned-down form: what was wrong, and a button that opens the form again with what was typed. */
function retryReply(problem: string, button: string) {
  return {
    ephemeral: true,
    content: `❌ ${problem}\nกดปุ่มด้านล่างเพื่อแก้ (ข้อมูลที่กรอกไว้ยังอยู่)`,
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(button).setLabel("แก้แล้วส่งใหม่").setEmoji("✏️").setStyle(ButtonStyle.Primary))],
    allowedMentions: { parse: [] as [] },
  };
}


/** One player as typed into the sign-up form's separate boxes. */
export interface PlayerInput {
  name: string;
  uid: string;
  server: string;
}

/**
 * A team being put together one player at a time (sign-up, or a captain changing the roster).
 * Kept in memory until it is sent; a restart of the bot means starting the form again.
 */
interface Builder {
  team: string;
  tag: string;
  players: PlayerInput[];
  members: string[];
  /** What was last typed for a player that was turned down, to fill the box again. */
  typed?: Partial<PlayerInput>;
}

/** Checks one player's boxes. Returns the cleaned player, or the problem in Thai. */
export function checkPlayer(p: PlayerInput): PlayerInput | { error: string } {
  const clean = { name: p.name.trim(), uid: p.uid.trim(), server: p.server.trim() };
  if (!clean.name || !clean.uid || !clean.server) return { error: "กรอกให้ครบทั้ง ชื่อตัวละคร, UID และ Server" };
  if (clean.name.length > 100) return { error: "ชื่อตัวละครยาวเกิน 100 ตัวอักษร" };
  if (clean.uid.length > 40 || clean.server.length > 40) return { error: "UID หรือ Server ยาวเกิน 40 ตัวอักษร" };
  return clean;
}

const textBox = (id: string, required: boolean, max: number, value?: string, placeholder?: string) => {
  const box = new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Short).setRequired(required).setMaxLength(max);
  if (placeholder) box.setPlaceholder(placeholder);
  return value ? box.setValue(value.slice(0, max)) : box;
};

/** The three boxes of one player: character name, UID and server. */
function playerLabels(prefix: string, p?: Partial<PlayerInput>) {
  return [
    new LabelBuilder().setLabel(`${prefix}ชื่อตัวละคร`.slice(0, 45)).setDescription("พิมพ์ให้ตรงกับในเกมทุกตัว ภาษาไทยได้ บอทใช้จับคู่แต้มรายคน").setTextInputComponent(textBox("name", true, 100, p?.name, "เช่น Bank")),
    new LabelBuilder().setLabel("UID").setTextInputComponent(textBox("uid", true, 40, p?.uid, "เช่น 812345678")),
    new LabelBuilder().setLabel("Server").setTextInputComponent(textBox("server", true, 40, p?.server, "เช่น Asia")),
  ];
}

/** Sign-up, step 1: the team's name and tag, and the first player while the team has none yet. */
function teamModal(tid: string, b: Bracket, d?: Builder) {
  const modal = new ModalBuilder().setCustomId(`tr:trm:${tid}`).setTitle(`สมัครทีม ${b.name}`.slice(0, 45));
  modal.addLabelComponents(
    new LabelBuilder().setLabel("ชื่อทีม").setTextInputComponent(textBox("team", true, 100, d?.team)),
    new LabelBuilder().setLabel("ชื่อย่อทีม (ไม่บังคับ)").setTextInputComponent(textBox("tag", false, 12, d?.tag, "เช่น THK")),
  );
  if (!d?.players.length) modal.addLabelComponents(...playerLabels("ผู้เล่นคนที่ 1: ", d?.typed));
  return modal;
}

/** Adding (index "n") or changing one player of the team being put together. */
function playerModal(tid: string, key: string, index: number | "n", p?: Partial<PlayerInput>) {
  const title = index === "n" ? "เพิ่มผู้เล่น" : `แก้ผู้เล่นคนที่ ${index + 1}`;
  return new ModalBuilder().setCustomId(`tr:tbm:${tid}:${key}:${index}`).setTitle(title).addLabelComponents(...playerLabels("", p));
}

/** The message a captain builds the team in: the players so far, and buttons to add, change, remove and send. */
function builderView(tid: string, key: string, b: Bracket, d: Builder, note = "") {
  const isNew = key === "new";
  const n = d.players.length;
  const lines = d.players.map((p, i) => `${i + 1}. **${p.name}** · UID ${p.uid} · ${p.server}`);
  const need = n < b.rosterMin ? `เพิ่มผู้เล่นอีกอย่างน้อย ${b.rosterMin - n} คน แล้วกด ✅ ${isNew ? "ส่งใบสมัคร" : "บันทึกรายชื่อ"}` : `ครบแล้ว กด ✅ ${isNew ? "ส่งใบสมัคร" : "บันทึกรายชื่อ"} (เพิ่มได้ถึง ${b.rosterMax} คน)`;
  const content = [
    note,
    `**${isNew ? "สมัครทีม" : "แก้รายชื่อ"} ${d.team}**${d.tag ? ` (${d.tag})` : ""} · ผู้เล่น ${n}/${b.rosterMin}-${b.rosterMax} คน`,
    lines.join("\n") || "ยังไม่มีผู้เล่น",
    d.members.length ? `👥 เพื่อนร่วมทีมใน Discord: ${d.members.map((id) => `<@${id}>`).join(" ")}` : "",
    "",
    need,
  ]
    .filter((x, i) => x || i > 0)
    .join("\n")
    .trim();
  const id = (action: string) => `tr:${action}:${tid}:${key}`;
  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(id("tba")).setLabel("เพิ่มผู้เล่น").setEmoji("➕").setStyle(ButtonStyle.Primary).setDisabled(n >= b.rosterMax),
    new ButtonBuilder().setCustomId(id("tbs")).setLabel(isNew ? "ส่งใบสมัคร" : "บันทึกรายชื่อ").setEmoji("✅").setStyle(ButtonStyle.Success).setDisabled(n < b.rosterMin),
  );
  if (isNew) buttons.addComponents(new ButtonBuilder().setCustomId(`tr:treg:${tid}`).setLabel("แก้ชื่อทีม").setEmoji("✏️").setStyle(ButtonStyle.Secondary));
  const rows: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder | UserSelectMenuBuilder>[] = [];
  if (n) {
    const options = d.players.map((p, i) => ({ label: `${i + 1}. ${p.name}`.slice(0, 100), description: `UID ${p.uid} · ${p.server}`.slice(0, 100), value: String(i) }));
    rows.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId(id("tbe")).setPlaceholder("✏️ แก้ข้อมูลผู้เล่น…").addOptions(options)),
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId(id("tbr")).setPlaceholder("🗑️ ลบผู้เล่น…").addOptions(options)),
    );
  }
  const mates = new UserSelectMenuBuilder().setCustomId(id("tbu")).setPlaceholder("👥 เพื่อนร่วมทีมใน Discord (ไม่บังคับ) เข้าห้องแข่งได้").setMinValues(0).setMaxValues(10);
  if (d.members.length) mates.setDefaultUsers(d.members.slice(0, 10));
  rows.push(new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(mates), buttons);
  return { content: content.slice(0, 1900), components: rows, allowedMentions: { parse: [] as [] } };
}

export interface TourOptions {
  api: Api;
  dataDir: string;
  siteUrl?: string;
  log?: (...args: unknown[]) => void;
  now?: () => Date;
  /** Fetches a picture from Discord: one a member attached, or one kept from a match room before it is deleted (tests pass a fake). */
  download?: Download;
}

export class TourManager {
  readonly tours: JsonStore<TourConfig>;
  private api: Api;
  private siteUrl?: string;
  private log: (...args: unknown[]) => void;
  private now: () => Date;
  private download: Download;
  /** Teams being put together, by "user:tournament:new" (sign-up) or "user:tournament:teamId" (roster change). */
  private builders = new Map<string, Builder>();
  /** Organizer SOLO draw previews, keyed by user:tournament:message. */
  private soloDraws = new Map<string, SoloDraw>();
  /** The last reason each match room could not be made, so the same problem is reported once. */
  private roomFailures = new Map<string, string>();
  /** Tournaments being synced right now, so overlapping ticks don't create a room twice. */
  private syncing = new Map<string, Promise<void>>();
  /** A sync waiting for the running one of its tournament; asks made meanwhile share it. */
  private syncQueued = new Map<string, Promise<void>>();
  private syncRounds = 0;
  /** Rooms where the bot's own reopen button already said the result was cancelled. */
  private saidReopen = new Set<string>();
  /** When each running tournament's rooms were last checked for players who joined the server late. */
  private memberChecks = new Map<string, number>();
  /** The room order last put in place per tournament, so Discord is only asked again when rooms change. */
  private roomOrder = new Map<string, string>();
  /** When each tournament's team roles were last handed out, and to which teams. */
  private roleChecks = new Map<string, { at: number; sig: string }>();
  /** The bracket overview last drawn in each tournament's announcement post, to redraw it when the website changes. */
  private overviews = new Map<string, string>();
  /** When each tournament's bracket was last posted anew (results close together share one new post). */
  private reposts = new Map<string, number>();
  /** Room numbers whose "couldn't make the room" notices were already looked for, per tournament. */
  private sweptNotices = new Map<string, Set<number>>();

  /** Set by the bot: asks for the athlete's own Facebook before a sign-up (false = the form was opened instead). */
  facebookGate?: (i: ButtonInteraction | ChatInputCommandInteraction, next?: string) => Promise<boolean>;

  constructor(opts: TourOptions) {
    this.api = opts.api;
    this.siteUrl = opts.siteUrl;
    this.log = opts.log ?? console.log;
    this.now = opts.now ?? (() => new Date());
    this.download = opts.download ?? downloadWithFetch;
    this.tours = new JsonStore(path.join(opts.dataDir, "tours.json"));
  }

  // ---------- Lookups ----------

  toursIn(guildId: string) {
    return this.tours
      .entries()
      .map(([, t]) => t)
      .filter((t) => t.guildId === guildId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /** The tournament a command means: the one picked, else the newest unfinished one in this server. */
  private pick(guildId: string, value: string | null): TourConfig | null {
    const list = this.toursIn(guildId);
    if (value) return list.find((t) => t.tournamentId === value) ?? null;
    return list.find((t) => !t.finished) ?? list[0] ?? null;
  }

  /** Which match room (if any) a channel is. */
  roomByChannel(channelId: string): { tour: TourConfig; slotId: string; room: Room } | null {
    for (const [, tour] of this.tours.entries()) {
      for (const [slotId, room] of Object.entries(tour.rooms)) if (room.channelId === channelId) return { tour, slotId, room };
    }
    return null;
  }

  isOrganizer(tour: TourConfig, userId: string, info: MemberInfo) {
    return info.manageGuild || userId === tour.ownerId || (tour.organizerRoleId !== null && info.roleIds.includes(tour.organizerRoleId));
  }

  /** Is this person tagged as organizer in this server for any tournament (used before one exists)? */
  private canCreate(info: MemberInfo) {
    return info.manageGuild;
  }

  bracket(tid: string) {
    return this.api.get<Bracket>(`/tournaments/${encodeURIComponent(tid)}/bracket`);
  }

  static teamOf(b: Bracket, userId: string): Entry | null {
    return (
      b.teams.find((t) => t.captainDiscordId === userId) ??
      b.teams.find((t) => t.roster.some((r) => r.discordId === userId) || (t.memberDiscordIds ?? []).includes(userId)) ??
      null
    );
  }

  /** Is this user an organizer of the tournament (by its Discord setup)? */
  isOrganizerOf(tournamentId: string, userId: string, info: MemberInfo) {
    const tour = this.tours.get(tournamentId);
    return Boolean(tour && this.isOrganizer(tour, userId, info));
  }

  /** Can this user confirm a result posted by `posterTeamId`? The other team, or an organizer. */
  async canConfirm(p: { tournamentId: string; slotId: string; posterTeamId: string | null }, userId: string, info: MemberInfo) {
    const tour = this.tours.get(p.tournamentId);
    if (tour && this.isOrganizer(tour, userId, info)) return true;
    const b = await this.bracket(p.tournamentId).catch(() => null);
    const m = b?.matches.find((x) => x.id === p.slotId);
    if (!b || !m) return false;
    const team = TourManager.teamOf(b, userId);
    if (!team || (team.id !== m.teamA?.id && team.id !== m.teamB?.id)) return false;
    return p.posterTeamId === null || team.id !== p.posterTeamId;
  }

  // ---------- Commands ----------

  async onCommand(i: ChatInputCommandInteraction, info: MemberInfo) {
    try {
      if (i.commandName === "register") return await this.register(i, info);
      if (i.commandName === "roster") return await this.roster(i, info);
      if (i.commandName === "tour") return await this.tourCommand(i, info);
    } catch (e) {
      this.log("tour command failed:", e instanceof Error ? e.message : e);
      const text = `❌ ${thaiError(e)}`;
      if (i.deferred || i.replied) await i.editReply({ content: text }).catch(() => null);
      else await i.reply({ ephemeral: true, content: text }).catch(() => null);
    }
  }

  private async tourCommand(i: ChatInputCommandInteraction, info: MemberInfo) {
    const sub = i.options.getSubcommand();
    if (sub === "create") return this.create(i, info);
    if (sub === "link") return this.link(i, info);
    const tour = this.pick(i.guildId!, i.options.getString("tournament"));
    if (!tour) return void (await i.reply({ ephemeral: true, content: "ยังไม่มีทัวร์นาเมนต์ในเซิร์ฟเวอร์นี้ เริ่มด้วย `/tour create`" }));
    const tid = tour.tournamentId;
    if (sub === "bracket") {
      await i.deferReply();
      return void (await i.editReply({ embeds: [overviewEmbed(await this.bracket(tid), this.siteUrl)] }));
    }
    if (sub === "leaders") {
      await i.deferReply();
      const stat = LEADER_STATS.find((x) => x === i.options.getString("stat")) ?? null;
      const [b, l] = await Promise.all([this.bracket(tid), this.api.get<Leaders>(`/tournaments/${tid}/leaders${stat ? "?top=10" : ""}`)]);
      return void (await i.editReply({ embeds: [leadersEmbed(b.name, l, this.siteUrl, stat)] }));
    }
    if (sub === "picks") {
      await i.deferReply();
      const [b, d] = await Promise.all([this.bracket(tid), this.api.get<DraftStats>(`/tournaments/${tid}/drafts`)]);
      return void (await i.editReply({ embeds: [picksEmbed(b.name, tid, d, this.siteUrl, i.options.getBoolean("forms") ?? false)] }));
    }
    if (!this.isOrganizer(tour, i.user.id, info)) return void (await i.reply({ ephemeral: true, content: "คำสั่งนี้สำหรับผู้จัดเท่านั้น" }));
    await i.deferReply({ ephemeral: true });
    switch (sub) {
      case "registration": {
        const open = i.options.getBoolean("open", true);
        await this.api.patch(`/tournaments/${tid}`, { registrationOpen: open });
        await this.refreshPanel(i.client, tour);
        return void (await i.editReply(open ? "✅ เปิดรับสมัครแล้ว" : "🔒 ปิดรับสมัครแล้ว"));
      }
      case "seed": {
        const b = await this.api.post<Bracket>(`/tournaments/${tid}/bracket/seed`, { method: i.options.getString("method") ?? "rating" });
        await this.postDraft(i.client, tour, b);
        return void (await i.editReply(`✅ จัดสายแล้ว ดูร่างสายที่ <#${tour.draft?.channelId}> แล้วกดยืนยันเมื่อพร้อม`));
      }
      case "swap": {
        const b = await this.swap(tid, i.options.getString("team1", true), i.options.getString("team2", true));
        await this.postDraft(i.client, tour, b);
        return void (await i.editReply("✅ สลับแล้ว"));
      }
      case "start":
        return void (await i.editReply(await this.start(i.client, tour)));
      case "schedule": {
        const at = parseThaiTime(i.options.getString("time", true), this.now());
        if (!at) return void (await i.editReply("อ่านเวลาไม่ออก ใช้รูปแบบ `19:00` หรือ `21/10 19:00` (เวลาไทย)"));
        const round = i.options.getString("round");
        const match = i.options.getInteger("match");
        if (!round && !match) return void (await i.editReply("เลือก round (ทั้งรอบ) หรือ match (แมตช์เดียว)"));
        const [stage, r] = (round ?? "").split(":");
        const res = await this.api.post<{ updated: number[] }>(`/tournaments/${tid}/bracket/schedule`, match ? { match: String(match), scheduledAt: at.toISOString() } : { stage, round: Number(r), scheduledAt: at.toISOString() });
        await this.sync(i.client, tid);
        return void (await i.editReply(`✅ ตั้งเวลา ${when(at, "F")} ให้ ${res.updated.map((n) => `M${n}`).join(", ")}`));
      }
      case "addteam":
        return void (await i.editReply(await this.addPickedTeam(i, tour)));
      case "winner": {
        const b = await this.bracket(tid);
        const m = b.matches.find((x) => x.number === i.options.getInteger("match", true));
        if (!m) return void (await i.editReply("ไม่พบแมตช์นี้"));
        const team = this.findTeam(b, i.options.getString("team", true));
        if (!team) return void (await i.editReply("ไม่พบทีมนี้ในทัวร์นาเมนต์"));
        return void (await i.editReply(await this.decideReply(i.client, tour, m, team.id, false, i.user.id)));
      }
      case "reopen": {
        const b = await this.bracket(tid);
        const m = b.matches.find((x) => x.number === i.options.getInteger("match", true));
        if (!m) return void (await i.editReply("ไม่พบแมตช์นี้"));
        return void (await i.editReply(await this.reopenReply(i.client, tour, m, false, i.user.id)));
      }
      case "kick": {
        const b = await this.bracket(tid);
        const team = this.findTeam(b, i.options.getString("team", true));
        if (!team) return void (await i.editReply("ไม่พบทีมนี้ในทัวร์นาเมนต์"));
        await this.api.delete(`/tournaments/${tid}/entries/${team.id}`);
        await this.refreshPanel(i.client, tour);
        return void (await i.editReply(`✅ เอาทีม ${team.name} ออกแล้ว${b.status === "DRAFT" ? " (ร่างสายถูกล้าง ต้องจัดสายใหม่)" : ""}`));
      }
      case "end":
        return void (await i.editReply({ content: endQuestion(await this.bracket(tid)), components: endButtons(tid) }));
      case "feedback": {
        const action = i.options.getString("action") ?? "post";
        if (action === "summary") {
          const r = await this.api.get<FeedbackReport>(`/tournaments/${tid}/feedback/report`);
          return void (await i.editReply({ embeds: [feedbackSummaryEmbed(r, this.siteUrl)] }));
        }
        if (action === "close" || action === "open") {
          const st = await this.api.patch<FeedbackStatus>(`/tournaments/${tid}/feedback`, { closed: action === "close" });
          if (action === "close") return void (await i.editReply(`🔒 ปิดรับฟีดแบ็กแล้ว (ตอบไว้ ${st.responses} คน) ปุ่มเดิมจะกดไม่ได้`));
          return void (await i.editReply(st.open ? "✅ เปิดรับฟีดแบ็กอีกครั้งแล้ว" : "⏳ บันทึกแล้ว แบบฟอร์มจะเปิดเองเมื่อทัวร์จบ"));
        }
        const st = await this.api.get<FeedbackStatus>(`/tournaments/${tid}/feedback`);
        if (!st.open) return void (await i.editReply(st.over ? "🔒 ทัวร์นี้ปิดรับฟีดแบ็กอยู่ ใช้ `/tour feedback action:เปิดรับอีกครั้ง` ก่อน" : "⏳ แบบฟอร์มฟีดแบ็กเปิดได้หลังทัวร์จบ"));
        const channel = i.channelId ? await i.client.channels.fetch(i.channelId).catch(() => null) : null;
        if (!channel?.isSendable()) return void (await i.editReply("บอทโพสต์ในห้องนี้ไม่ได้ ลองห้องอื่น"));
        await channel.send({ ...feedbackPanel(st, this.siteUrl), allowedMentions: { parse: [] } });
        return void (await i.editReply("✅ โพสต์ปุ่มให้ฟีดแบ็กแล้ว ดูสรุปได้ด้วย `/tour feedback action:ดูสรุปผล`"));
      }
      case "checklist": {
        const filter = stageFilter(i.options.getString("stage"));
        return void (await i.editReply(productionMessage(await this.production(tid), filter)));
      }
      case "cleanup": {
        const b = await this.bracket(tid);
        // Rooms of a running tournament come back on the next sync: it has to end first.
        if (b.status === "LIVE") {
          return void (await i.editReply({ content: `⚠️ ทัวร์ยังไม่จบ ถ้าลบตอนนี้ บอทจะสร้างห้องให้คู่ที่ยังไม่ได้แข่งใหม่\n\n${endQuestion(b)}`, components: endButtons(tid) }));
        }
        const done = await this.keepThenClean(i.client, tid, "🧹", false);
        return void (await i.editReply(done));
      }
    }
  }

  private production(tid: string) {
    return this.api.get<ProductionView>(`/production/tournaments/${encodeURIComponent(tid)}`);
  }

  /** The checklist menus: switch the stage shown, or tick / untick the picked items. Organizers only. */
  async onProductionSelect(i: StringSelectMenuInteraction, info: MemberInfo) {
    const [, action, tid, stage] = i.customId.split(":");
    const tour = this.tours.get(tid);
    if (!tour || !this.isOrganizer(tour, i.user.id, info)) return void (await i.reply({ ephemeral: true, content: "เมนูนี้สำหรับผู้จัดเท่านั้น" }));
    try {
      if (action === "tps") return void (await i.update(productionMessage(await this.production(tid), stageFilter(i.values[0]))));
      const view = await this.production(tid);
      const who = ((i.member && "displayName" in i.member ? (i.member as { displayName?: string }).displayName : null) ?? i.user.username).slice(0, 60);
      for (const id of i.values) {
        const item = view.items.find((x) => x.id === id);
        if (item) await this.api.patch(`/production/tournaments/${encodeURIComponent(tid)}/items/${encodeURIComponent(id)}`, { done: !item.done, doneBy: who });
      }
      await i.update(productionMessage(await this.production(tid), stageFilter(stage)));
    } catch (e) {
      this.log("checklist failed:", e instanceof Error ? e.message : e);
      const text = `❌ ${thaiError(e)}`;
      if (i.replied || i.deferred) await i.followUp({ ephemeral: true, content: text }).catch(() => null);
      else await i.reply({ ephemeral: true, content: text }).catch(() => null);
    }
  }

  private findTeam(b: Bracket, value: string) {
    const key = value.trim().toLowerCase();
    return b.teams.find((t) => t.id === value) ?? b.teams.find((t) => t.name.toLowerCase() === key) ?? b.teams.find((t) => t.tag?.toLowerCase() === key) ?? null;
  }

  private async create(i: ChatInputCommandInteraction, info: MemberInfo) {
    if (!this.canCreate(info)) return void (await i.reply({ ephemeral: true, content: "สร้างทัวร์นาเมนต์ได้เฉพาะคนที่มีสิทธิ์จัดการเซิร์ฟเวอร์ (Manage Server)" }));
    const start = parseThaiTime(i.options.getString("start", true), this.now());
    if (!start) return void (await i.reply({ ephemeral: true, content: "อ่านเวลาเริ่มไม่ออก ใช้รูปแบบ `20/10 19:00` หรือ `2026-10-20 19:00` (เวลาไทย)" }));
    await i.deferReply({ ephemeral: true });
    const solo = i.options.getString("entry") === "SOLO";
    const teamSize = i.options.getInteger("team_size") ?? 3;
    // Drawn teams are exactly teamSize players.
    const rosterMin = solo ? teamSize : (i.options.getInteger("roster_min") ?? 3);
    const rosterMax = solo ? teamSize : (i.options.getInteger("roster_max") ?? Math.max(5, rosterMin));
    if (rosterMax > 6) return void (await i.editReply("สมัครผ่าน Discord ได้สูงสุด 6 คนต่อทีม"));
    const t = await this.api.post<{ id: string; name: string; special: boolean; season?: { name: string } | null }>("/tournaments", {
      name: i.options.getString("name", true),
      game: i.options.getString("game"),
      location: "Discord",
      status: "UPCOMING",
      startDate: start.toISOString(),
      format: i.options.getString("format", true) as Format,
      bestOf: i.options.getInteger("best_of") ?? 3,
      finalBestOf: i.options.getInteger("final_best_of"),
      lateMinutes: i.options.getInteger("late") ?? 15,
      rosterMin,
      rosterMax,
      maxTeams: i.options.getInteger("max_teams"),
      registrationOpen: true,
      thirdPlaceMatch: i.options.getBoolean("third_place") ?? false,
      grandFinalReset: i.options.getBoolean("grand_final_reset") ?? true,
      entryMode: solo ? "SOLO" : "TEAM",
      teamSize,
      special: i.options.getBoolean("special") ?? false,
      seasonId: i.options.getString("season"),
    });
    const category = i.options.getChannel("category");
    const tour: TourConfig = {
      tournamentId: t.id,
      guildId: i.guildId!,
      ownerId: i.user.id,
      organizerRoleId: i.options.getRole("organizer_role")?.id ?? null,
      announceChannelId: i.options.getChannel("announce_channel")?.id ?? i.channelId,
      categories: category ? [{ id: category.id, count: 0 }] : [],
      panel: null,
      draft: null,
      rooms: {},
      announced: [],
      finished: false,
      createdAt: Date.now(),
    };
    this.tours.set(t.id, tour);
    await this.refreshPanel(i.client, tour);
    const season = t.season ? ` · ${t.season.name}: ลงแข่งได้เฉพาะคนที่มีชื่อในซีซั่น (\`/season players\`)` : "";
    const special = t.special ? `\n⭐ รายการพิเศษ เล่นเก่งปากเก่ง${season}: ผลการแข่งไปที่ MMR และสถิติแยก (\`/pool rank\`) ไม่รวมกับรายการหลัก` : "";
    if (solo) {
      return void (await i.editReply(
        [
          `✅ สร้าง **${t.name}** แบบลงเดี่ยว (ทีมละ ${teamSize} คน) และเปิดรับลงชื่อแล้ว (ประกาศที่ <#${tour.announceChannelId}>)`,
          "ขั้นต่อไป: ผู้เล่นกดปุ่ม 🙋 ลงชื่อเดี่ยว ในประกาศ (เลือกตำแหน่งและแรงค์) → ผู้จัดกด 🎲 สุ่มทีม ดูผลแล้วกดยืนยัน → จัดสาย `/tour seed` → ตรวจ/แก้ แล้วกดยืนยันเริ่มแข่ง",
        ].join("\n") + special,
      ));
    }
    await i.editReply(
      [
        `✅ สร้าง **${t.name}** และเปิดรับสมัครแล้ว (ประกาศที่ <#${tour.announceChannelId}>)`,
        "ขั้นต่อไป: ให้หัวหน้าทีมกดปุ่ม 📝 สมัครทีม ในประกาศ (หรือ `/register`) → ปิดรับสมัคร `/tour registration open:False` → จัดสาย `/tour seed` → ตรวจ/แก้ แล้วกดยืนยันเริ่มแข่ง",
      ].join("\n") + special,
    );
  }

  /** Takes a tournament made on the website into this server: posts its sign-up announcement here and runs it like one made with /tour create. */
  private async link(i: ChatInputCommandInteraction, info: MemberInfo) {
    if (!this.canCreate(info)) return void (await i.reply({ ephemeral: true, content: "นำทัวร์มาใช้ได้เฉพาะคนที่มีสิทธิ์จัดการเซิร์ฟเวอร์ (Manage Server)" }));
    await i.deferReply({ ephemeral: true });
    const tid = i.options.getString("event", true);
    const b = await this.bracket(tid).catch((e) => {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    });
    if (!b) return void (await i.editReply("ไม่พบทัวร์นาเมนต์นี้ เลือกจากรายการที่ขึ้นตอนพิมพ์"));
    if (b.status === "DONE") return void (await i.editReply(`**${b.name}** จบไปแล้ว`));
    const existing = this.tours.get(tid);
    if (existing && existing.guildId !== i.guildId) return void (await i.editReply(`**${b.name}** ถูกนำไปใช้ในเซิร์ฟเวอร์อื่นแล้ว`));
    const category = i.options.getChannel("category");
    const announceChannelId = i.options.getChannel("announce_channel")?.id ?? i.channelId;
    // Linking again moves the announcement; the rooms and results already made stay.
    if (existing?.panel) {
      const old = await this.fetchMessage(i.client, existing.panel.channelId, existing.panel.messageId);
      await old?.delete().catch(() => null);
    }
    const tour: TourConfig = existing
      ? {
          ...existing,
          organizerRoleId: i.options.getRole("organizer_role")?.id ?? existing.organizerRoleId,
          announceChannelId,
          categories: category && !existing.categories.some((c) => c.id === category.id) ? [...existing.categories, { id: category.id, count: 0 }] : existing.categories,
          panel: null,
        }
      : {
          tournamentId: tid,
          guildId: i.guildId!,
          ownerId: i.user.id,
          organizerRoleId: i.options.getRole("organizer_role")?.id ?? null,
          announceChannelId,
          categories: category ? [{ id: category.id, count: 0 }] : [],
          panel: null,
          draft: null,
          rooms: {},
          announced: [],
          finished: false,
          createdAt: Date.now(),
        };
    this.tours.set(tid, tour);
    await this.refreshPanel(i.client, tour);
    const solo = (await this.soloView(tid).catch(() => null))?.entryMode === "SOLO";
    const lines = [`✅ นำ **${b.name}** มาใช้ในเซิร์ฟเวอร์นี้แล้ว (ประกาศที่ <#${announceChannelId}>)`];
    if (b.status === "LIVE") lines.push("ทัวร์นี้กำลังแข่งอยู่ บอทจะสร้างห้องแข่งให้แมตช์ที่ยังไม่จบเอง");
    else if (!b.registrationOpen) lines.push("ตอนนี้ยังปิดรับสมัครอยู่ เปิดด้วย `/tour registration open:True`");
    else if (solo) lines.push("ขั้นต่อไป: ผู้เล่นกดปุ่ม 🙋 ลงชื่อเดี่ยว ในประกาศ → ผู้จัดกด 🎲 สุ่มทีม แล้วยืนยัน → `/tour seed` → `/tour start`");
    else lines.push("ขั้นต่อไป: ให้หัวหน้าทีมกดปุ่ม 📝 สมัครทีม ในประกาศ → ปิดรับสมัคร → `/tour seed` → `/tour start`");
    await i.editReply(lines.join("\n"));
  }

  /** Reads the player1/ign1 … options into a roster. Names default to the member's display name. */
  private rosterFrom(i: ChatInputCommandInteraction) {
    const players: { name: string; discordId: string }[] = [];
    for (let n = 1; n <= 6; n++) {
      const user = i.options.getUser(`player${n}`);
      const ign = i.options.getString(`ign${n}`)?.trim();
      if (!user) {
        if (ign) throw new ApiError(400, "ign without player", { th: `ใส่ ign${n} แต่ไม่ได้เลือก player${n}` });
        continue;
      }
      if (user.bot) throw new ApiError(400, "bot player", { th: `${user.username} เป็นบอท` });
      const member = i.options.getMember(`player${n}`) as { displayName?: string } | null;
      players.push({ name: ign || member?.displayName || user.globalName || user.username, discordId: user.id });
    }
    return players;
  }

  private async register(i: ChatInputCommandInteraction, info: MemberInfo) {
    const tour = this.pick(i.guildId!, i.options.getString("tournament"));
    if (!tour) return void (await i.reply({ ephemeral: true, content: "ยังไม่มีทัวร์นาเมนต์ที่เปิดรับสมัครในเซิร์ฟเวอร์นี้" }));
    const captainUser = i.options.getUser("captain");
    const organizer = this.isOrganizer(tour, i.user.id, info);
    if (captainUser && !organizer) return void (await i.reply({ ephemeral: true, content: "ตัวเลือก captain ใช้ได้เฉพาะผู้จัด (สมัครแทนทีมอื่น)" }));
    const players = this.rosterFrom(i);
    // The captain's own Facebook first (an organizer signing up another team is not asked).
    if (!captainUser && this.facebookGate && !(await this.facebookGate(i))) return;
    await i.deferReply({ ephemeral: true });
    const entry = await this.api.post<Entry>(`/tournaments/${tour.tournamentId}/registrations`, {
      teamName: i.options.getString("team", true),
      tag: i.options.getString("tag"),
      captainDiscordId: (captainUser ?? i.user).id,
      players,
      override: Boolean(captainUser && organizer),
    });
    await this.refreshPanel(i.client, tour);
    await i.editReply({ content: `✅ สมัครทีม **${entry.name}** แล้ว\n${rosterLines(entry)}\n\nเปลี่ยนรายชื่อได้ด้วย \`/roster set\` หรือปุ่ม ⚙️ จัดการทีมของฉัน ก่อนแมตช์แรกเริ่ม`, allowedMentions: { parse: [] } });
    await this.announceSignup(i.client, tour, entry);
  }

  /**
   * Who an organizer can put on a team: the season's players when the tournament has a season, else the
   * substitutes list of its game, with their position and rank from the sign-up and the team they are already on.
   */
  async candidates(tid: string) {
    const t = await this.api.get<{ gameId: string | null; seasonId: string | null }>(`/tournaments/${encodeURIComponent(tid)}`);
    const [reserve, season, b] = await Promise.all([
      this.api.get<{ data: { playerId: string; discordId?: string | null; position: string | null; rank: string | null; player: { name: string; uid: string | null } }[] }>(
        `/special/reserve/private${t.gameId ? `?gameId=${encodeURIComponent(t.gameId)}` : ""}`,
      ).then((r) => r.data),
      t.seasonId ? this.api.get<{ players: { id: string; name: string; uid: string | null }[] }>(`/special/seasons/${encodeURIComponent(t.seasonId)}`) : null,
      this.bracket(tid),
    ]);
    const takenBy = new Map(b.teams.flatMap((e) => e.roster.map((p) => [p.playerId, e.name] as const)));
    const signUp = new Map(reserve.map((r) => [r.playerId, r]));
    const people = season ? season.players.map((p) => ({ id: p.id, name: p.name, uid: p.uid })) : reserve.map((r) => ({ id: r.playerId, name: r.player.name, uid: r.player.uid }));
    return people.map((p) => {
      const r = signUp.get(p.id);
      const label = [p.name, p.uid ? `UID ${p.uid}` : null, r?.position ? positionLabel(r.position) : null, r?.rank ? `แรงค์ ${r.rank}` : null].filter(Boolean).join(" · ");
      return { playerId: p.id, name: p.name, label, takenBy: takenBy.get(p.id) ?? null };
    });
  }

  /** /tour addteam: an organizer makes a team from the list, no names or UIDs typed. */
  private async addPickedTeam(i: ChatInputCommandInteraction, tour: TourConfig) {
    const picks = [...new Set([1, 2, 3, 4, 5].map((n) => i.options.getString(`pick${n}`)).filter((x): x is string => Boolean(x)))];
    const list = await this.candidates(tour.tournamentId);
    const byId = new Map(list.map((c) => [c.playerId, c]));
    const unknown = picks.filter((id) => !byId.has(id));
    if (unknown.length) return `เลือกผู้เล่นจากรายการที่ขึ้นให้เลือก (ไม่พบ ${unknown.length} คนในรายชื่อ)`;
    const taken = picks.map((id) => byId.get(id)!).filter((c) => c.takenBy);
    if (taken.length) return `${taken.map((c) => `${c.name} อยู่ทีม ${c.takenBy}`).join(", ")} แล้ว`;
    const entry = await this.api.post<Entry>(`/tournaments/${tour.tournamentId}/registrations`, {
      teamName: i.options.getString("team", true),
      captainDiscordId: i.options.getUser("captain")?.id ?? null,
      players: picks.map((playerId) => ({ playerId })),
      override: true,
    });
    await this.refreshPanel(i.client, tour);
    const b = await this.bracket(tour.tournamentId);
    if (b.status === "DRAFT") await this.postDraft(i.client, tour, b);
    return { content: `✅ เพิ่มทีม **${entry.name}** แล้ว\n${rosterLines(entry)}`, allowedMentions: { parse: [] } };
  }

  private async announceSignup(client: Client, tour: TourConfig, entry: Entry) {
    const channel = await client.channels.fetch(tour.announceChannelId).catch(() => null);
    if (channel?.isSendable()) await channel.send({ content: `📝 ทีม **${entry.name}** สมัครแล้ว (หัวหน้าทีม <@${entry.captainDiscordId}>)`, allowedMentions: { parse: [] } }).catch(() => null);
  }

  private async roster(i: ChatInputCommandInteraction, info: MemberInfo) {
    const tour = this.pick(i.guildId!, i.options.getString("tournament"));
    if (!tour) return void (await i.reply({ ephemeral: true, content: "ยังไม่มีทัวร์นาเมนต์ในเซิร์ฟเวอร์นี้" }));
    const sub = i.options.getSubcommand();
    const b = await this.bracket(tour.tournamentId);
    const named = i.options.getString("team");
    const organizer = this.isOrganizer(tour, i.user.id, info);
    const team = named ? this.findTeam(b, named) : TourManager.teamOf(b, i.user.id);
    if (!team) return void (await i.reply({ ephemeral: true, content: named ? "ไม่พบทีมนี้ในทัวร์นาเมนต์" : "คุณยังไม่ได้อยู่ในทีมไหนของทัวร์นาเมนต์นี้" }));
    if (sub === "view") {
      return void (await i.reply({
        ephemeral: true,
        content: `**${team.name}**${b.rosterLocked ? " (ล็อกรายชื่อแล้ว)" : ""}\n${rosterLines(team)}`,
        allowedMentions: { parse: [] },
      }));
    }
    const isCaptain = team.captainDiscordId === i.user.id;
    if (!isCaptain && !organizer) return void (await i.reply({ ephemeral: true, content: "เปลี่ยนรายชื่อได้เฉพาะหัวหน้าทีม" }));
    if (named && !organizer && !isCaptain) return void (await i.reply({ ephemeral: true, content: "แก้ทีมอื่นได้เฉพาะผู้จัด" }));
    const body =
      sub === "captain"
        ? { players: team.roster.map((r) => ({ name: r.name, discordId: r.discordId })), captainDiscordId: (i.options.getUser("user", true) as User).id, override: organizer && !isCaptain }
        : { players: this.rosterFrom(i), override: organizer && !isCaptain };
    await i.deferReply({ ephemeral: true });
    const updated = await this.api.put<Entry>(`/tournaments/${tour.tournamentId}/entries/${team.id}/roster`, body);
    await this.refreshTeamRooms(i.client, tour);
    await this.refreshPanel(i.client, tour);
    await i.editReply({ content: `✅ อัปเดตทีม **${updated.name}** แล้ว\n${rosterLines(updated)}`, allowedMentions: { parse: [] } });
  }

  async onAutocomplete(i: AutocompleteInteraction) {
    const focused = i.options.getFocused(true);
    const q = String(focused.value).toLowerCase();
    try {
      if (focused.name === "event") {
        // Tournaments on the website that are not finished and not already run from another server.
        const res = await this.api.get<{ data: { id: string; name: string; status: string; startDate: string }[] }>(
          `/tournaments?limit=50${q ? `&search=${encodeURIComponent(q)}` : ""}`,
        );
        const free = res.data.filter((t) => t.status !== "COMPLETED" && (this.tours.get(t.id)?.guildId ?? i.guildId) === i.guildId);
        return void (await i.respond(
          free.slice(0, 25).map((t) => ({ name: `${t.name}${this.tours.get(t.id) ? " (ใช้ในเซิร์ฟเวอร์นี้แล้ว)" : ""}`.slice(0, 100), value: t.id })),
        ));
      }
      if (focused.name === "season") return void (await i.respond(await seasonChoices(this.api, q)));
      if (focused.name === "tournament") {
        const list = this.toursIn(i.guildId!);
        const names = await Promise.all(list.map((t) => this.bracket(t.tournamentId).then((b) => ({ id: t.tournamentId, name: b.name, status: b.status })).catch(() => null)));
        const label = { NONE: "รับสมัคร", DRAFT: "ร่างสาย", LIVE: "กำลังแข่ง", DONE: "จบแล้ว" } as const;
        return void (await i.respond(
          names.filter((x): x is NonNullable<typeof x> => x !== null && x.name.toLowerCase().includes(q)).slice(0, 25).map((x) => ({ name: `${x.name} (${label[x.status]})`.slice(0, 100), value: x.id })),
        ));
      }
      const tour = this.pick(i.guildId!, i.options.getString("tournament"));
      if (!tour) return void (await i.respond([]));
      if (focused.name.startsWith("pick")) {
        // Players not on a team yet and not picked in another box, matched by name, UID, position or rank.
        const chosen = new Set([1, 2, 3, 4, 5].map((n) => `pick${n}`).filter((n) => n !== focused.name).map((n) => i.options.getString(n)).filter(Boolean));
        const list = (await this.candidates(tour.tournamentId)).filter((c) => !c.takenBy && !chosen.has(c.playerId));
        return void (await i.respond(
          list
            .filter((c) => !q || c.label.toLowerCase().includes(q))
            .slice(0, 25)
            .map((c) => ({ name: c.label.slice(0, 100), value: c.playerId })),
        ));
      }
      const b = await this.bracket(tour.tournamentId);
      if (focused.name === "round") {
        const rounds = new Map<string, { label: string; numbers: number[] }>();
        for (const m of b.matches) {
          if (m.status === "DONE" || m.status === "SKIPPED") continue;
          const key = `${m.stage}:${m.round}`;
          const r = rounds.get(key) ?? { label: m.label, numbers: [] };
          r.numbers.push(m.number);
          rounds.set(key, r);
        }
        return void (await i.respond(
          [...rounds.entries()]
            .filter(([, r]) => r.label.toLowerCase().includes(q))
            .slice(0, 25)
            .map(([key, r]) => {
              const lo = Math.min(...r.numbers);
              const hi = Math.max(...r.numbers);
              return { name: `${r.label} (${lo === hi ? `M${lo}` : `M${lo}-M${hi}`})`.slice(0, 100), value: key };
            }),
        ));
      }
      return void (await i.respond(b.teams.filter((t) => t.name.toLowerCase().includes(q)).slice(0, 25).map((t) => ({ name: t.name.slice(0, 100), value: t.id }))));
    } catch {
      await i.respond([]).catch(() => null);
    }
  }

  // ---------- Seeding ----------

  /** Swaps two teams in the draft: their places in the first round (elimination) or in the seed order. */
  private async swap(tid: string, x: string, y: string) {
    const b = await this.bracket(tid);
    if (b.status !== "DRAFT") throw new ApiError(409, "not draft", { th: b.status === "NONE" ? "ยังไม่ได้จัดสาย ใช้ /tour seed ก่อน" : "เริ่มแข่งแล้ว สลับสายไม่ได้" });
    const a = this.findTeam(b, x);
    const c = this.findTeam(b, y);
    if (!a || !c) throw new ApiError(404, "team", { th: "ไม่พบทีมนี้ในทัวร์นาเมนต์" });
    if (a.id === c.id) throw new ApiError(400, "same", { th: "เลือกสองทีมที่ต่างกัน" });
    const swap = (id: string | null) => (id === a.id ? c.id : id === c.id ? a.id : id);
    if (b.positions) return this.api.post<Bracket>(`/tournaments/${tid}/bracket/seed`, { method: "manual", positions: b.positions.map(swap) });
    const order = [...b.teams].sort((p, q) => (p.seed ?? 0) - (q.seed ?? 0)).map((t) => swap(t.id)!);
    return this.api.post<Bracket>(`/tournaments/${tid}/bracket/seed`, { method: "manual", order });
  }

  private async postDraft(client: Client, tour: TourConfig, b: Bracket) {
    const payload = { embeds: [draftEmbed(b, this.siteUrl)], components: draftButtons(tour.tournamentId, this.siteUrl), allowedMentions: { parse: [] } };
    const old = tour.draft ? await this.fetchMessage(client, tour.draft.channelId, tour.draft.messageId) : null;
    if (old) {
      await old.edit(payload);
      return;
    }
    const channel = await client.channels.fetch(tour.announceChannelId).catch(() => null);
    if (!channel?.isSendable()) return;
    const msg = await channel.send(payload);
    this.save(tour.tournamentId, { draft: { channelId: channel.id, messageId: msg.id } });
  }

  private async start(client: Client, tour: TourConfig) {
    const b = await this.api.post<Bracket>(`/tournaments/${tour.tournamentId}/bracket/start`, {});
    // Announced here, so the next sync does not announce the start again as a website change.
    this.save(tour.tournamentId, { seen: { ...this.tours.get(tour.tournamentId)?.seen, status: "LIVE" }, postedKey: JSON.stringify(bracketPostKey(b)) });
    const draft = tour.draft ? await this.fetchMessage(client, tour.draft.channelId, tour.draft.messageId) : null;
    await draft?.edit({ embeds: [overviewEmbed(b, this.siteUrl)], components: [] }).catch(() => null);
    await this.refreshPanel(client, this.tours.get(tour.tournamentId)!);
    const channel = await client.channels.fetch(tour.announceChannelId).catch(() => null);
    if (channel?.isSendable()) {
      await channel.send({ content: `🏁 **${b.name}** เริ่มแข่งแล้ว! ห้องแข่งของแต่ละคู่จะขึ้นในหมวดของทัวร์นี้ (เห็นเฉพาะผู้เล่นสองทีมและผู้จัด)`, embeds: [overviewEmbed(b, this.siteUrl)], allowedMentions: { parse: [] } }).catch(() => null);
    }
    await this.sync(client, tour.tournamentId);
    return "✅ เริ่มแข่งแล้ว สร้างห้องให้คู่ที่พร้อมแข่งแล้ว";
  }

  // ---------- Buttons and modals ----------

  async onButton(i: ButtonInteraction, info: MemberInfo) {
    const [, action, tid, ref, extra, force] = i.customId.split(":");
    // Feedback: anyone (players and viewers), for any tournament on the website.
    if (action === "tfb") return void (await i.showModal(feedbackModal(tid)).catch((e) => this.log("feedback modal failed:", e instanceof Error ? e.message : e)));
    const tour = this.tours.get(tid);
    if (!tour) return void (await i.reply({ ephemeral: true, content: "ไม่พบทัวร์นาเมนต์นี้ในบอท (อาจถูกลบไปแล้ว)" }));
    const organizer = this.isOrganizer(tour, i.user.id, info);
    try {
      if (action === "tpa") {
        if (!organizer) return void (await i.reply({ ephemeral: true, content: "ปุ่มนี้สำหรับผู้จัดเท่านั้น" }));
        await this.api.post(`/production/tournaments/${encodeURIComponent(tid)}/apply`, {});
        return void (await i.update(productionMessage(await this.production(tid), "all")));
      }
      if (action === "treg" || action === "tmy" || action === "ted" || action === "tcp" || action === "twd") return await this.teamButton(i, tour, action, ref, extra, organizer);
      if (action === "tso" || action === "tsx" || action === "tdw" || action === "tdc") return await this.soloButton(i, tour, action, ref, organizer);
      if (action === "tsp") return void (await i.showModal(rankProofModal(tid, ref, Number(extra), Number(force))));
      if (action === "ttn") {
        const b = await this.bracket(tid);
        const team = b.teams.find((t) => t.captainDiscordId === i.user.id);
        if (!team) return void (await i.reply({ ephemeral: true, content: "ปุ่มนี้สำหรับหัวหน้าทีม (👑 ในรายชื่อทีม) เท่านั้น ถ้าอยากเปลี่ยนชื่อให้บอกหัวหน้าทีมของคุณ" }));
        if (b.rosterLocked || b.status === "DONE") return void (await i.reply({ ephemeral: true, content: "🔒 แมตช์แรกเริ่มแล้ว ตั้งชื่อทีมไม่ได้แล้ว ถ้าต้องเปลี่ยนให้ติดต่อผู้จัด" }));
        return void (await i.showModal(teamNameModal(tid, shortTeamName(team.name, b.name))));
      }
      if (action === "tba" || action === "tbs") return await this.onBuilder(i, action, tid, ref);
      if (action === "tls") {
        const [b, solo] = await Promise.all([this.bracket(tid), this.soloView(tid).catch(() => null)]);
        const subs = solo?.drawn ? (solo.substitutes ?? []) : [];
        const subText = subs.length ? `\n\n**ตัวสำรอง (${subs.length} คน)**\n${subs.map((s, n) => `${n + 1}. ${s.nickname || s.name} · ${positionLabel(s.position)} · ${s.rank}`).join("\n")}` : "";
        const text = (b.teams.map((t) => `**${t.name}**\n${rosterLines(t)}`).join("\n\n") || "ยังไม่มีทีมสมัคร") + subText;
        return void (await i.reply({ ephemeral: true, content: text.slice(0, 1900), allowedMentions: { parse: [] } }));
      }
      if (action === "tep" || action === "ten") {
        if (!organizer) return void (await i.reply({ ephemeral: true, content: "ปุ่มนี้สำหรับผู้จัดและแอดมิน" }));
        if (action === "tep") return void (await i.reply({ ephemeral: true, content: endQuestion(await this.bracket(tid)), components: endButtons(tid) }));
        await i.deferReply({ ephemeral: true });
        const done = await this.endTour(i.client, tour, ref === "clean" || ref === "force", i.user.id, ref === "force");
        return void (await i.editReply(done));
      }
      if (action === "tsd" || action === "tst") {
        if (!organizer) return void (await i.reply({ ephemeral: true, content: "เฉพาะผู้จัด" }));
        await i.deferReply({ ephemeral: true });
        if (action === "tst") return void (await i.editReply(await this.start(i.client, tour)));
        const b = await this.api.post<Bracket>(`/tournaments/${tid}/bracket/seed`, { method: ref });
        await this.postDraft(i.client, tour, b);
        return void (await i.editReply(ref === "random" ? "🔀 สุ่มสายใหม่แล้ว" : "📊 เรียงตาม Ranking แล้ว"));
      }

      const b = await this.bracket(tid);
      const m = b.matches.find((x) => x.id === ref);
      if (!m) return void (await i.reply({ ephemeral: true, content: "ไม่พบแมตช์นี้ในสาย" }));
      const team = TourManager.teamOf(b, i.user.id);
      const inMatch = team && (team.id === m.teamA?.id || team.id === m.teamB?.id) ? team : null;
      if (b.status === "DONE" && m.status !== "DONE" && (action === "tci" || action === "tsr" || action === "two")) {
        return void (await i.reply({ ephemeral: true, content: "ทัวร์นาเมนต์จบแล้ว แมตช์นี้ไม่ได้แข่ง" }));
      }

      switch (action) {
        case "tci": {
          if (!inMatch) return void (await i.reply({ ephemeral: true, content: "เช็คอินได้เฉพาะผู้เล่นของสองทีมนี้" }));
          const slot = await this.api.post<BracketMatch>(`/tournaments/${tid}/bracket/matches/${m.id}/checkin`, { teamId: inMatch.id });
          const at = inMatch.id === slot.teamA?.id ? slot.checkInA : slot.checkInB;
          const late = at && slot.deadline && new Date(at) > new Date(slot.deadline);
          await i.reply({ content: `✋ ทีม **${inMatch.name}** เช็คอินแล้ว${late ? " (หลังเวลาที่กำหนด)" : ""} โดย <@${i.user.id}>`, allowedMentions: { parse: [] } });
          await this.refreshHeader(i.client, tour, b, slot);
          return;
        }
        case "tsr": {
          if (!inMatch && !organizer) return void (await i.reply({ ephemeral: true, content: "ส่งผลได้เฉพาะผู้เล่นของสองทีมนี้หรือผู้จัด" }));
          if (m.status !== "READY" || !m.teamA || !m.teamB) return void (await i.reply({ ephemeral: true, content: m.status === "DONE" ? "แมตช์นี้มีผลแล้ว ถ้าผลผิดกด ⚠️ แจ้งผู้จัด" : "แมตช์นี้ยังไม่พร้อม" }));
          return void (await i.showModal(resultModal(tid, b, m)));
        }
        case "two": {
          if (!inMatch) return void (await i.reply({ ephemeral: true, content: "เฉพาะผู้เล่นของสองทีมนี้" }));
          await i.deferReply();
          await this.api.post(`/tournaments/${tid}/bracket/matches/${m.id}/walkover`, { teamId: inMatch.id, mode: "claim" });
          await i.editReply({ content: `🏳️ ทีม **${inMatch.name}** ขอชนะบาย: อีกทีมมาไม่ทันเวลา\nถ้าไม่ถูกต้อง อีกทีมกด ⚠️ แจ้งผู้จัด ผู้จัดจะตัดสินอีกครั้ง`, allowedMentions: { parse: [] } });
          await this.sync(i.client, tid);
          return;
        }
        case "tdp": {
          if (!inMatch && !organizer) return void (await i.reply({ ephemeral: true, content: "เฉพาะผู้เล่นของสองทีมนี้" }));
          const modal = new ModalBuilder()
            .setCustomId(`tr:tdm:${tid}:${m.id}`)
            .setTitle(`แจ้งผู้จัด M${m.number}`)
            .addComponents(
              new ActionRowBuilder<TextInputBuilder>().addComponents(
                new TextInputBuilder().setCustomId("note").setLabel("เกิดอะไรขึ้น").setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(true),
              ),
            );
          return void (await i.showModal(modal));
        }
        case "tad": {
          if (!organizer) return void (await i.reply({ ephemeral: true, content: "ปุ่มนี้สำหรับผู้จัด" }));
          return void (await i.reply({ ephemeral: true, content: `🛠️ M${m.number} · ${m.label}: ตัดสินให้ทีมชนะ (บาย/แก้ผล) หรือยกเลิกผลให้แข่งใหม่`, components: organizerButtons(tid, m) }));
        }
        case "taw":
        case "tro":
        case "trs": {
          if (!organizer) return void (await i.reply({ ephemeral: true, content: "ปุ่มนี้สำหรับผู้จัด" }));
          await i.deferReply({ ephemeral: true });
          if (action === "trs") {
            await this.api.post(`/tournaments/${tid}/bracket/matches/${m.id}/dispute`, { resolved: true });
            await this.refreshHeader(i.client, tour, b, { ...m, disputed: false });
            await this.roomSay(i.client, tour, m.id, `✅ ผู้จัด <@${i.user.id}> ปิดเรื่องแย้งแล้ว ผลเดิมยังคงอยู่`);
            return void (await i.editReply("ปิดเรื่องแย้งแล้ว"));
          }
          const isForce = (action === "taw" ? force : extra) === "f";
          if (action === "tro") return void (await i.editReply(await this.reopenReply(i.client, tour, m, isForce, i.user.id)));
          const winner = extra === "A" ? m.teamA : m.teamB;
          if (!winner) return void (await i.editReply("แมตช์นี้ยังไม่มีทีมฝั่งนั้น"));
          return void (await i.editReply(await this.decideReply(i.client, tour, m, winner.id, isForce, i.user.id)));
        }
      }
    } catch (e) {
      this.log("tour button failed:", e instanceof Error ? e.message : e);
      const text = `❌ ${thaiError(e)}`;
      if (i.deferred || i.replied) await i.editReply({ content: text }).catch(() => null);
      else await i.reply({ ephemeral: true, content: text }).catch(() => null);
    }
  }

  async onModal(i: ModalSubmitInteraction) {
    const [, action, tid, ref] = i.customId.split(":");
    if (action === "tfm") return submitFeedbackModal(this.api, i, tid, this.siteUrl);
    if (action === "trm" || action === "tcm") return this.teamModal(i, action, tid, ref);
    if (action === "tbm") return this.onBuilder(i, action, tid, ref, i.customId.split(":")[4]);
    if (action === "tsu") return this.soloSubmit(i, tid, ref);
    if (action === "tsq") return this.soloSubmit(i, tid, ref, i.customId.split(":").slice(4).map(Number) as [number, number]);
    if (action === "ttm") return this.nameTeam(i, tid);
    if (action !== "tdm") return;
    const tour = this.tours.get(tid);
    if (!tour) return void (await i.reply({ ephemeral: true, content: "ไม่พบทัวร์นาเมนต์นี้" }));
    try {
      const note = i.fields.getTextInputValue("note").trim();
      const b = await this.bracket(tid);
      const team = TourManager.teamOf(b, i.user.id);
      const slot = await this.api.post<BracketMatch>(`/tournaments/${tid}/bracket/matches/${ref}/dispute`, { note: `${team ? `${team.name}: ` : ""}${note}`.slice(0, 500) });
      const ping = tour.organizerRoleId ? `<@&${tour.organizerRoleId}>` : `<@${tour.ownerId}>`;
      await i.reply({
        content: `⚠️ ${ping} <@${i.user.id}>${team ? ` (ทีม ${team.name})` : ""} แจ้งปัญหา M${slot.number}:\n> ${note.replace(/\n/g, "\n> ")}\nผู้จัดเลือกได้จากปุ่มด้านล่าง`,
        components: organizerButtons(tid, slot),
        allowedMentions: { users: [tour.ownerId], roles: tour.organizerRoleId ? [tour.organizerRoleId] : [] },
      });
      await this.refreshHeader(i.client, tour, b, slot);
    } catch (e) {
      await i.reply({ ephemeral: true, content: `❌ ${thaiError(e)}` }).catch(() => null);
    }
  }

  // ---------- SOLO: players sign up alone, organizers draw the teams ----------

  /** The captain's new team name: saved on the website; rooms, roles and posts follow on the next sync. */
  private async nameTeam(i: ModalSubmitInteraction, tid: string) {
    const tour = this.tours.get(tid);
    if (!tour) return void (await i.reply({ ephemeral: true, content: "ไม่พบทัวร์นาเมนต์นี้" }));
    await i.deferReply({ ephemeral: true });
    try {
      const name = i.fields.getTextInputValue("name").trim();
      const saved = await this.api.put<{ data: { teamId: string; name: string; before: string } }>(`/members/${i.user.id}/tournaments/${tid}/team-name`, { name });
      const { teamId, before } = saved.data;
      await i.editReply({ content: `✅ ตั้งชื่อทีมเป็น **${saved.data.name}** แล้ว ชื่อห้องและยศในดิสคอร์ดจะเปลี่ยนตามในไม่กี่นาที`, allowedMentions: { parse: [] } });
      const room = this.tours.get(tid)?.teamRooms?.[teamId];
      const channel = room ? await i.client.channels.fetch(room.id).catch(() => null) : null;
      if (channel?.isSendable()) await channel.send({ content: `✏️ <@${i.user.id}> ตั้งชื่อทีมใหม่: **${shortTeamName(before, tour.name ?? "")}** → **${saved.data.name}**`, allowedMentions: { parse: [] } }).catch(() => null);
      await this.refreshPanel(i.client, this.tours.get(tid)!).catch((e) => this.log("panel after team name failed:", e?.message));
      await this.sync(i.client, tid).catch((e) => this.log("sync after team name failed:", e?.message));
    } catch (e) {
      await i.editReply({ content: `❌ ${thaiError(e)}`, allowedMentions: { parse: [] } }).catch(() => null);
    }
  }

  private soloView(tid: string) {
    return this.api.get<SoloView>(`/tournaments/${tid}/solo`);
  }

  /** The member's characters that can play this tournament's game. */
  private async charactersOf(discordId: string, tid: string): Promise<Character[]> {
    const [{ data }, t] = await Promise.all([
      this.api.get<{ data: (Character & { gameId?: string | null })[] }>(`/players/discord/${discordId}`),
      this.api.get<{ gameId?: string | null }>(`/tournaments/${tid}`),
    ]);
    return data.filter((c) => !t.gameId || !c.gameId || c.gameId === t.gameId);
  }

  private async soloButton(i: ButtonInteraction, tour: TourConfig, action: string, extra: string | undefined, organizer: boolean) {
    const tid = tour.tournamentId;
    if (action === "tso") {
      const v = await this.soloView(tid);
      if (v.entryMode !== "SOLO") return void (await i.reply({ ephemeral: true, content: "ทัวร์นี้สมัครเป็นทีม กด 📝 สมัครทีม แทน" }));
      const current = v.signups.find((s) => s.discordId === i.user.id);
      if (v.drawn) {
        // After the draw: only substitutes, while the organizer has sign-ups open again.
        if (current?.onTeam) return void (await i.reply({ ephemeral: true, content: "คุณอยู่ในทีมแล้ว แก้ข้อมูลไม่ได้ ติดต่อผู้จัด" }));
        if (!v.substitutesOpen) return void (await i.reply({ ephemeral: true, content: "ผู้จัดสุ่มทีมแล้ว ตอนนี้ปิดรับตัวสำรอง ติดต่อผู้จัด" }));
      } else if (!v.registrationOpen) return void (await i.reply({ ephemeral: true, content: "🔒 ปิดรับลงชื่อแล้ว" }));
      // A new sign-up gives the athlete's own Facebook first; editing an existing one does not ask again.
      if (!current && this.facebookGate && !(await this.facebookGate(i, `tr:tso:${tid}`))) return;
      return void (await i.showModal(soloModal(tid, v, await this.charactersOf(i.user.id, tid), current)));
    }
    if (action === "tsx") {
      await i.deferReply({ ephemeral: true });
      const v = await this.soloView(tid);
      const mine = v.signups.find((s) => s.discordId === i.user.id);
      if (!mine) return void (await i.editReply("คุณยังไม่ได้ลงชื่อในทัวร์นี้"));
      if (v.drawn && mine.onTeam) return void (await i.editReply("คุณอยู่ในทีมแล้ว ถอนชื่อเองไม่ได้ ติดต่อผู้จัด"));
      await this.api.delete(`/members/${i.user.id}/solo/${tid}`);
      await this.refreshPanel(i.client, tour);
      return void (await i.editReply("🚪 ถอนชื่อแล้ว"));
    }
    if (!organizer) return void (await i.reply({ ephemeral: true, content: "ปุ่มนี้สำหรับผู้จัด" }));
    const key = `${i.user.id}:${tid}`;
    if (action === "tdw") {
      // Pressed on the panel: a private reply. Pressed on a previous draw: replace it.
      if (i.message.flags.has(MessageFlags.Ephemeral)) await i.deferUpdate();
      else await i.deferReply({ ephemeral: true });
      const [v, d] = await Promise.all([this.soloView(tid), this.api.post<SoloDraw>(`/tournaments/${tid}/solo/draw`, {})]);
      const message = await i.editReply(drawView(tid, d, v.drawn));
      if (this.soloDraws.size >= 200) this.soloDraws.delete(this.soloDraws.keys().next().value!);
      this.soloDraws.set(`${key}:${message.id}`, d);
      return;
    }
    // tdc: save the draw.
    const previewKey = `${key}:${i.message.id}`;
    const draw = this.soloDraws.get(previewKey);
    if (!draw) return void (await i.reply({ ephemeral: true, content: "ไม่พบผลสุ่มนี้แล้ว กด 🎲 สุ่มทีม ใหม่อีกครั้ง" }));
    await i.deferUpdate();
    try {
      await this.api.post(`/tournaments/${tid}/solo/teams`, { teams: draw.teams.map((t) => t.players.map((p) => p.playerId)), revision: draw.revision, replace: extra === "r" });
    } catch (e) {
      if (e instanceof ApiError && (e.details as { needsReplace?: boolean } | undefined)?.needsReplace) {
        const d = await this.api.post<SoloDraw>(`/tournaments/${tid}/solo/draw`, {});
        this.soloDraws.set(previewKey, d);
        return void (await i.editReply(drawView(tid, d, true)));
      }
      if (e instanceof ApiError && (e.details as { staleDraw?: boolean } | undefined)?.staleDraw) {
        this.soloDraws.delete(previewKey);
        return void (await i.editReply({ content: "รายชื่อหรือข้อมูลผู้เล่นเปลี่ยนแล้ว กดสุ่มทีมใหม่จากประกาศ", embeds: [], components: [] }));
      }
      throw e;
    }
    this.soloDraws.delete(previewKey);
    await this.refreshPanel(i.client, tour);
    const b = await this.bracket(tid);
    const players = b.teams.flatMap((t) => t.roster.map((r) => r.discordId)).filter((x): x is string => Boolean(x));
    const channel = await i.client.channels.fetch(tour.announceChannelId).catch(() => null);
    if (channel?.isSendable()) {
      await channel
        .send({
          content: [`🎲 **สุ่มทีม ${b.name} แล้ว!**`, ...b.teams.map((t) => `**${t.name}**: ${t.roster.map((r) => (r.discordId ? `<@${r.discordId}>` : r.name)).join(", ")}`)].join("\n").slice(0, 1900),
          allowedMentions: { users: players },
        })
        .catch(() => null);
    }
    await i.editReply({ content: `✅ บันทึก ${b.teams.length} ทีมแล้ว ขั้นต่อไป: จัดสาย \`/tour seed\` → ตรวจ/แก้ แล้วกดยืนยันเริ่มแข่ง`, embeds: [], components: [] });
  }

  /** The sign-up form: links a new character first when needed, then signs up with position and rank. */
  /** Copies the rank screenshot attached to the form to the website; null when none was attached. */
  private async rankProof(i: ModalSubmitInteraction): Promise<string | null> {
    let files;
    try {
      files = i.fields.getUploadedFiles("proof");
    } catch {
      return null;
    }
    const all = [...(files ?? new Map()).values()];
    const [img] = imageAttachments(all.map((a) => ({ url: a.url, name: a.name, contentType: a.contentType, size: a.size })));
    if (!img) {
      if (all.length) throw new ApiError(400, "Not an image", { th: "รูปแรงค์ต้องเป็นไฟล์ png, jpg, webp หรือ gif" });
      return null;
    }
    if (img.size > 8 * 1024 * 1024) throw new ApiError(413, "Image is too large (max 8 MB)", { th: "รูปแรงค์ใหญ่เกิน 8 MB" });
    return this.api.upload(await this.download(img.url), img.name, img.mediaType);
  }

  /**
   * The sign-up form (tsu), or its second step with only the rank picture (tsq, for a new member whose first
   * form was full: then picked carries the position and rank picked in step one, by their place in the lists).
   */
  private async soloSubmit(i: ModalSubmitInteraction, tid: string, playerId: string | undefined, picked?: [number, number]) {
    const tour = this.tours.get(tid);
    if (!tour) return void (await i.reply({ ephemeral: true, content: "ไม่พบทัวร์นาเมนต์นี้" }));
    const text = (id: string) => {
      try {
        return i.fields.getTextInputValue(id).trim();
      } catch {
        return null;
      }
    };
    const pick = (id: string) => {
      try {
        return i.fields.getStringSelectValues(id)[0] ?? null;
      } catch {
        return null;
      }
    };
    try {
      await i.deferReply({ ephemeral: true });
      let id = playerId ?? pick("player");
      const uid = text("uid");
      if (!id && uid) {
        const t = await this.api.get<{ gameId?: string | null }>(`/tournaments/${tid}`);
        const p = await this.api.post<{ id: string; name: string; pending?: boolean }>(`/players/discord/${i.user.id}/claim`, { uid, server: text("server") || undefined, name: text("name") || undefined, gameId: t.gameId ?? undefined, discordName: (i.user.globalName || i.user.username || "").slice(0, 100) || undefined });
        if (p.pending) return void (await i.editReply(`⏳ ตัวละคร **${p.name}** (UID ${uid}) มีอยู่แล้ว ส่งคำขอผูกให้ผู้จัดอนุมัติแล้ว อนุมัติเมื่อไหร่กด 🙋 ลงชื่ออีกครั้ง (จะแจ้งทาง DM)`));
        id = p.id;
      }
      if (!id) return void (await i.editReply("เลือกตัวละครที่จะลงก่อน"));
      let position = pick("position");
      let rank = pick("rank");
      if (picked) {
        position = POSITIONS[picked[0]]?.value ?? null;
        rank = (await this.soloView(tid)).ranks[picked[1]]?.name ?? null;
        if (!position || !rank) return void (await i.editReply("ข้อมูลตำแหน่งหรือแรงค์เปลี่ยนไปแล้ว กด 🙋 ลงชื่ออีกครั้ง"));
      }
      const proof = await this.rankProof(i);
      if (!proof && uid && !picked) {
        // The first form had no room for the picture: one more step, with the position and rank kept on the button.
        const ranks = (await this.soloView(tid)).ranks;
        const p = POSITIONS.findIndex((x) => x.value === position);
        const r = ranks.findIndex((x) => x.name === rank);
        return void (await i.editReply({ content: "📷 ขั้นสุดท้าย: กดปุ่มด้านล่างแล้วแนบรูปหน้าแรงค์ในเกมตอนนี้ (ผู้จัดใช้ตรวจตอนสุ่มทีม)", components: [rankProofButton(tid, id, p, r)] }));
      }
      const v = await this.api.post<SoloView>(`/members/${i.user.id}/solo/${tid}`, { playerId: id, position, rank, name: text("rename") || undefined, ...(proof ? { rankProofUrl: proof } : {}) });
      const me = v.signups.find((s) => s.playerId === id);
      await this.refreshPanel(i.client, tour);
      const asSub = v.drawn ? " เป็นตัวสำรอง (ถ้ามีคนในทีมถอนตัว ผู้จัดจะเรียกเข้าทีม)" : "";
      await i.editReply(me ? `✅ ลงชื่อแล้ว${asSub}: **${me.nickname || me.name}** · ${positionLabel(me.position)} · ${me.rank}\nกด 🙋 อีกครั้งเพื่อแก้ไข` : `✅ ลงชื่อแล้ว${asSub}`);
    } catch (e) {
      const msg = `❌ ${thaiError(e)}`;
      if (i.deferred || i.replied) await i.editReply(msg).catch(() => null);
      else await i.reply({ ephemeral: true, content: msg }).catch(() => null);
    }
  }

  // ---------- Teams on their own: sign up, change the roster, hand over, withdraw ----------

  private async teamButton(i: ButtonInteraction, tour: TourConfig, action: string, teamId: string | undefined, extra: string | undefined, organizer: boolean) {
    const tid = tour.tournamentId;
    const b = await this.bracket(tid);
    const mine = TourManager.teamOf(b, i.user.id);
    if (action === "treg") {
      if (!b.registrationOpen || b.status === "LIVE" || b.status === "DONE") return void (await i.reply({ ephemeral: true, content: "🔒 ปิดรับสมัครแล้ว" }));
      if (mine) {
        const lead = mine.captainDiscordId === i.user.id;
        return void (await i.reply({
          ephemeral: true,
          content: `คุณอยู่ในทีม **${mine.name}** แล้ว${lead ? " (หัวหน้าทีม)" : ""} หนึ่งคนลงได้ทีมเดียว`,
          components: lead ? captainButtons(tid, mine, b) : [],
          allowedMentions: { parse: [] },
        }));
      }
      if (b.maxTeams && b.teams.length >= b.maxTeams) return void (await i.reply({ ephemeral: true, content: `ทีมเต็มแล้ว (${b.maxTeams} ทีม)` }));
      if (this.facebookGate && !(await this.facebookGate(i, `tr:treg:${tid}`))) return;
      return void (await i.showModal(teamModal(tid, b, this.builders.get(`${i.user.id}:${tid}:new`))));
    }
    if (action === "tmy") {
      if (!mine) {
        const hint = organizer ? "\nผู้จัดแก้ทีมอื่นได้ด้วย `/roster set team:` หรือบนเว็บ" : "";
        return void (await i.reply({ ephemeral: true, content: `คุณยังไม่ได้อยู่ในทีมไหน กด 📝 สมัครทีม เพื่อสมัคร${hint}` }));
      }
      const lead = mine.captainDiscordId === i.user.id;
      const status = b.rosterLocked ? "\n🔒 ล็อกรายชื่อแล้วเพราะแมตช์แรกเริ่มแล้ว ถ้าต้องเปลี่ยนให้ติดต่อผู้จัด" : lead ? "" : "\nเปลี่ยนรายชื่อได้เฉพาะหัวหน้าทีม";
      return void (await i.reply({
        ephemeral: true,
        content: `**${mine.name}**${lead ? " (คุณเป็นหัวหน้าทีม)" : ""}\n${rosterLines(mine)}${status}`.slice(0, 1900),
        components: lead ? captainButtons(tid, mine, b) : [],
        allowedMentions: { parse: [] },
      }));
    }

    // The rest are captain-only, on their own team.
    const team = b.teams.find((t) => t.id === teamId);
    if (!team) return void (await i.reply({ ephemeral: true, content: "ไม่พบทีมนี้ในทัวร์นาเมนต์ (อาจถอนไปแล้ว)" }));
    if (team.captainDiscordId !== i.user.id) return void (await i.reply({ ephemeral: true, content: "ปุ่มนี้สำหรับหัวหน้าทีมเท่านั้น" }));
    if (action === "ted") {
      if (b.rosterLocked) return void (await i.reply({ ephemeral: true, content: "🔒 ล็อกรายชื่อแล้ว ติดต่อผู้จัดถ้าต้องเปลี่ยน" }));
      // Start from the team as it is now, unless a change is already in progress.
      const key = `${i.user.id}:${tid}:${team.id}`;
      const d = this.builders.get(key) ?? {
        team: team.name,
        tag: team.tag ?? "",
        players: team.roster.map((r) => ({ name: r.name, uid: r.uid ?? "", server: r.server ?? "" })),
        members: teamMemberIds(team).filter((id) => id !== team.captainDiscordId),
      };
      this.builders.set(key, d);
      return void (await i.reply({ ephemeral: true, ...builderView(tid, team.id, b, d) }));
    }
    if (action === "tcp") {
      if (b.rosterLocked) return void (await i.reply({ ephemeral: true, content: "🔒 ล็อกรายชื่อแล้ว ติดต่อผู้จัดถ้าต้องเปลี่ยน" }));
      const modal = new ModalBuilder()
        .setCustomId(`tr:tcm:${tid}:${team.id}`)
        .setTitle(`โอนหัวหน้าทีม ${team.name}`.slice(0, 45))
        .addLabelComponents(
          new LabelBuilder()
            .setLabel("หัวหน้าทีมคนใหม่")
            .setDescription("คุณจะยังอยู่ในทีมและเข้าห้องแข่งได้ แต่แก้รายชื่อไม่ได้แล้ว")
            .setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId("captain").setRequired(true).setMinValues(1).setMaxValues(1)),
        );
      return void (await i.showModal(modal));
    }
    // twd: withdraw, after a confirm press.
    if (b.status === "LIVE" || b.status === "DONE") return void (await i.reply({ ephemeral: true, content: "เริ่มแข่งแล้ว ถอนทีมไม่ได้ ติดต่อผู้จัด" }));
    if (extra !== "y") {
      return void (await i.reply({
        ephemeral: true,
        content: `ถอนทีม **${team.name}** ออกจาก ${b.name} แน่ใจไหม? รายชื่อทั้งหมดจะถูกลบ ถ้าจะลงอีกต้องสมัครใหม่`,
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`tr:twd:${tid}:${team.id}:y`).setLabel("ยืนยันถอนทีม").setEmoji("🚪").setStyle(ButtonStyle.Danger)),
        ],
        allowedMentions: { parse: [] },
      }));
    }
    await i.deferReply({ ephemeral: true });
    await this.api.delete(`/tournaments/${tid}/entries/${team.id}`);
    await this.refreshPanel(i.client, tour);
    await i.editReply({ content: `🚪 ถอนทีม **${team.name}** แล้ว`, allowedMentions: { parse: [] } });
    const channel = await i.client.channels.fetch(tour.announceChannelId).catch(() => null);
    if (channel?.isSendable()) await channel.send({ content: `🚪 ทีม **${team.name}** ถอนตัว`, allowedMentions: { parse: [] } }).catch(() => null);
  }

  private async teamModal(i: ModalSubmitInteraction, action: string, tid: string, teamId: string | undefined) {
    const tour = this.tours.get(tid);
    if (!tour) return void (await i.reply({ ephemeral: true, content: "ไม่พบทัวร์นาเมนต์นี้" }));
    try {
      if (action === "tcm") {
        const user = i.fields.getSelectedUsers("captain", true).first();
        if (!user) return void (await i.reply({ ephemeral: true, content: "เลือกหัวหน้าทีมคนใหม่" }));
        if (user.bot) return void (await i.reply({ ephemeral: true, content: `${user.username} เป็นบอท` }));
        await i.deferReply({ ephemeral: true });
        const b = await this.bracket(tid);
        const team = b.teams.find((t) => t.id === teamId);
        if (!team || team.captainDiscordId !== i.user.id) return void (await i.editReply("เฉพาะหัวหน้าทีมเท่านั้น"));
        if (user.id === i.user.id) return void (await i.editReply("คุณเป็นหัวหน้าทีมอยู่แล้ว"));
        const updated = await this.api.put<Entry>(`/tournaments/${tid}/entries/${team.id}/roster`, {
          players: team.roster.map((r) => ({ name: r.name, discordId: r.discordId, uid: r.uid ?? null, server: r.server ?? null })),
          captainDiscordId: user.id,
          // The old captain stays on the team.
          memberDiscordIds: [...(team.memberDiscordIds ?? []), i.user.id],
        });
        await this.refreshTeamRooms(i.client, tour);
        return void (await i.editReply({ content: `👑 โอนหัวหน้าทีม **${updated.name}** ให้ <@${user.id}> แล้ว`, allowedMentions: { parse: [] } }));
      }

      // trm: sign-up step 1, the team's name (and the first player).
      const key = `${i.user.id}:${tid}:new`;
      const d: Builder = this.builders.get(key) ?? { team: "", tag: "", players: [], members: [] };
      d.team = i.fields.getTextInputValue("team").trim();
      d.tag = i.fields.getTextInputValue("tag").trim();
      this.builders.set(key, d);
      if (!d.players.length) {
        const typed = { name: i.fields.getTextInputValue("name"), uid: i.fields.getTextInputValue("uid"), server: i.fields.getTextInputValue("server") };
        const p = checkPlayer(typed);
        if ("error" in p) {
          d.typed = typed;
          return void (await i.reply(retryReply(p.error, `tr:treg:${tid}`)));
        }
        d.typed = undefined;
        d.players.push(p);
      }
      const b = await this.bracket(tid);
      return void (await this.showBuilder(i, b, tid, "new", d));
    } catch (e) {
      this.log("team form failed:", e instanceof Error ? e.message : e);
      if (i.deferred || i.replied) await i.editReply({ content: `❌ ${thaiError(e)}` }).catch(() => null);
      else await i.reply({ ephemeral: true, content: `❌ ${thaiError(e)}` }).catch(() => null);
    }
  }

  // ---------- Putting a team together one player at a time ----------

  /** Shows the team being built: in place when the form was opened from it, otherwise as a new private message. */
  private async showBuilder(i: ModalSubmitInteraction | ButtonInteraction | AnySelectMenuInteraction, b: Bracket, tid: string, key: string, d: Builder, note = "") {
    const view = builderView(tid, key, b, d, note);
    // Only the private builder message is replaced; a form opened from the public sign-up post answers privately.
    const source = i.isModalSubmit() ? (i.isFromMessage() ? i.message : null) : i.message;
    if (source?.flags?.has(MessageFlags.Ephemeral)) return void (await (i as ButtonInteraction).update(view));
    await i.reply({ ephemeral: true, ...view });
  }

  /** Buttons, menus and forms of the team builder: tba (add), tbe (change), tbr (remove), tbu (Discord teammates), tbm (a player's form), tbs (send). */
  async onBuilder(i: ButtonInteraction | AnySelectMenuInteraction | ModalSubmitInteraction, action: string, tid: string, key: string, index?: string) {
    const tour = this.tours.get(tid);
    if (!tour) return void (await i.reply({ ephemeral: true, content: "ไม่พบทัวร์นาเมนต์นี้" }));
    const d = this.builders.get(`${i.user.id}:${tid}:${key}`);
    if (!d) {
      const again = key === "new" ? "กด 📝 สมัครทีม ใหม่อีกครั้ง" : "กด ⚙️ จัดการทีมของฉัน → แก้รายชื่อ ใหม่อีกครั้ง";
      return void (await i.reply({ ephemeral: true, content: `ฟอร์มนี้หมดอายุแล้ว (บอทอาจรีสตาร์ท) ${again}` }));
    }
    try {
      const b = await this.bracket(tid);
      if (action === "tba") {
        if (d.players.length >= b.rosterMax) return void (await i.reply({ ephemeral: true, content: `ทีมละไม่เกิน ${b.rosterMax} คน` }));
        return void (await (i as ButtonInteraction).showModal(playerModal(tid, key, "n", d.typed ?? { server: d.players.at(-1)?.server })));
      }
      if (action === "tbe" || action === "tbr") {
        const at = Number((i as StringSelectMenuInteraction).values[0]);
        const p = d.players[at];
        if (!p) return void (await this.showBuilder(i, b, tid, key, d));
        if (action === "tbe") return void (await (i as StringSelectMenuInteraction).showModal(playerModal(tid, key, at, p)));
        d.players.splice(at, 1);
        return void (await this.showBuilder(i, b, tid, key, d, `🗑️ ลบ ${p.name} แล้ว`));
      }
      if (action === "tbu") {
        const picked = [...(i as UserSelectMenuInteraction).users.values()];
        const bots = picked.filter((u) => u.bot);
        d.members = picked.filter((u) => !u.bot && u.id !== i.user.id).map((u) => u.id);
        return void (await this.showBuilder(i, b, tid, key, d, bots.length ? `⚠️ ${bots.map((u) => u.username).join(", ")} เป็นบอท ไม่ได้ใส่ให้` : ""));
      }
      if (action === "tbm") {
        const m = i as ModalSubmitInteraction;
        const typed = { name: m.fields.getTextInputValue("name"), uid: m.fields.getTextInputValue("uid"), server: m.fields.getTextInputValue("server") };
        const at = index === "n" ? d.players.length : Number(index);
        const p = checkPlayer(typed);
        const clash = "error" in p ? null : d.players.find((x, n) => n !== at && x.uid === p.uid && x.server.toLowerCase() === p.server.toLowerCase());
        if ("error" in p || clash) {
          if (index === "n") d.typed = typed;
          const problem = "error" in p ? p.error : `UID ${clash!.uid} (${clash!.server}) ใส่ไว้แล้วเป็น ${clash!.name}`;
          return void (await this.showBuilder(i, b, tid, key, d, `❌ ${problem} กด ➕ เพิ่มผู้เล่น อีกครั้ง (ข้อมูลที่กรอกไว้ยังอยู่)`));
        }
        if (index === "n" && d.players.length >= b.rosterMax) return void (await this.showBuilder(i, b, tid, key, d, `❌ ทีมละไม่เกิน ${b.rosterMax} คน`));
        d.typed = undefined;
        d.players[at] = p;
        return void (await this.showBuilder(i, b, tid, key, d, `${index === "n" ? "➕ เพิ่ม" : "✏️ แก้"} ${p.name} แล้ว`));
      }
      // tbs: send.
      const players = d.players.map((p) => ({ name: p.name, uid: p.uid || null, server: p.server || null, discordId: null }));
      if (key === "new") {
        if (!b.registrationOpen || b.status === "LIVE" || b.status === "DONE") return void (await i.reply({ ephemeral: true, content: "🔒 ปิดรับสมัครแล้ว" }));
        const entry = await this.api.post<Entry>(`/tournaments/${tid}/registrations`, {
          teamName: d.team,
          tag: d.tag || null,
          captainDiscordId: i.user.id,
          memberDiscordIds: d.members,
          players,
        });
        this.builders.delete(`${i.user.id}:${tid}:${key}`);
        await (i as ButtonInteraction).update({
          content: `✅ สมัครทีม **${entry.name}** แล้ว คุณเป็นหัวหน้าทีม\n${rosterLines(entry)}\n\nแก้รายชื่อได้จากปุ่มด้านล่าง หรือปุ่ม ⚙️ จัดการทีมของฉัน ในประกาศรับสมัคร (ก่อนแมตช์แรกเริ่ม)`.slice(0, 1900),
          components: captainButtons(tid, entry, await this.bracket(tid)),
          allowedMentions: { parse: [] },
        });
        await this.refreshPanel(i.client, tour);
        await this.announceSignup(i.client, tour, entry);
        return;
      }
      const team = b.teams.find((t) => t.id === key);
      if (!team || team.captainDiscordId !== i.user.id) return void (await i.reply({ ephemeral: true, content: "เฉพาะหัวหน้าทีมเท่านั้น" }));
      const updated = await this.api.put<Entry>(`/tournaments/${tid}/entries/${team.id}/roster`, { players, memberDiscordIds: d.members });
      this.builders.delete(`${i.user.id}:${tid}:${key}`);
      await (i as ButtonInteraction).update({ content: `✅ อัปเดตทีม **${updated.name}** แล้ว\n${rosterLines(updated)}`.slice(0, 1900), components: [], allowedMentions: { parse: [] } });
      await this.refreshTeamRooms(i.client, tour);
      await this.refreshPanel(i.client, tour);
    } catch (e) {
      this.log("team builder failed:", e instanceof Error ? e.message : e);
      const content = `❌ ${thaiError(e)}\nแก้ในฟอร์มด้านบนแล้วกดส่งใหม่ได้เลย`;
      if (i.deferred || i.replied) await i.followUp({ ephemeral: true, content }).catch(() => null);
      else await i.reply({ ephemeral: true, content }).catch(() => null);
    }
  }

  /** Organizer decides a match for one team; returns what to tell them (with confirm buttons when later results would be wiped). */
  private async decideReply(client: Client, tour: TourConfig, m: BracketMatch, teamId: string, force: boolean, by: string): Promise<{ content: string; components?: ActionRowBuilder<ButtonBuilder>[] }> {
    try {
      const slot = await this.api.post<BracketMatch>(`/tournaments/${tour.tournamentId}/bracket/matches/${m.id}/walkover`, { teamId, mode: "organizer", force });
      const name = slot.teamA?.id === teamId ? slot.teamA?.name : slot.teamB?.name;
      await this.roomSay(client, tour, m.id, `🛠️ ผู้จัด <@${by}> ตัดสินให้ **${name}** ชนะ M${m.number}`);
      await this.sync(client, tour.tournamentId);
      return { content: `✅ ตัดสินให้ ${name} ชนะ M${m.number} แล้ว` };
    } catch (e) {
      const affected = this.affected(e);
      if (affected) return { content: `⚠️ ${thaiError(e)}\nกดปุ่ม ${m.teamA?.id === teamId ? "แรก" : "ที่สอง"} อีกครั้งด้านล่างเพื่อยืนยัน`, components: organizerButtons(tour.tournamentId, m, true) };
      throw e;
    }
  }

  private async reopenReply(client: Client, tour: TourConfig, m: BracketMatch, force: boolean, by: string): Promise<{ content: string; components?: ActionRowBuilder<ButtonBuilder>[] }> {
    try {
      await this.api.post(`/tournaments/${tour.tournamentId}/bracket/matches/${m.id}/reopen`, { force });
      await this.roomSay(client, tour, m.id, `↩️ ผู้จัด <@${by}> ยกเลิกผล M${m.number} ให้แข่งใหม่ (เช็คอินใหม่ด้วย)`);
      this.saidReopen.add(m.id);
      await this.sync(client, tour.tournamentId);
      return { content: `✅ ยกเลิกผล M${m.number} แล้ว` };
    } catch (e) {
      if (this.affected(e)) return { content: `⚠️ ${thaiError(e)}\nกด ↩️ อีกครั้งด้านล่างเพื่อยืนยัน`, components: organizerButtons(tour.tournamentId, m, true) };
      throw e;
    }
  }

  private affected(e: unknown) {
    return e instanceof ApiError && e.status === 409 && Array.isArray((e.details as { affected?: unknown } | undefined)?.affected);
  }

  // ---------- Keeping Discord in step with the bracket ----------

  /** Creates rooms for matches that became ready, posts results, reminders and the champion. */
  sync(client: Client, only?: string): Promise<void> {
    // Finished tournaments are looked at every few minutes too, so deleting one on the website clears its posts here.
    const everything = only === undefined && this.syncRounds++ % ALL_TOURS_EVERY === 0;
    const ids = only ? [only] : this.tours.entries().filter(([, t]) => everything || !t.finished || Object.values(t.rooms).some((r) => !r.closed)).map(([id]) => id);
    return Promise.all(
      ids.map((id) => {
        // One sync per tournament at a time; asks during a sync run once, right after it. However many
        // asks arrive (the 30 s timer, every website change, buttons), at most one waits: a slow sync used
        // to grow an endless line of syncs, each reading the whole bracket from the API again.
        const waiting = this.syncQueued.get(id);
        if (waiting) return waiting;
        const running = this.syncing.get(id) ?? Promise.resolve();
        const next = running
          .then(() => {
            this.syncQueued.delete(id);
            return this.syncOne(client, id);
          })
          .catch((e) => this.log("sync failed:", e instanceof Error ? e.message : e));
        this.syncQueued.set(id, next);
        this.syncing.set(id, next);
        return next;
      }),
    ).then(() => undefined);
  }

  private save(tid: string, patch: Partial<TourConfig>) {
    const cur = this.tours.get(tid);
    if (cur) this.tours.set(tid, { ...cur, ...patch });
  }

  private saveRoom(tid: string, slotId: string, patch: Partial<Room> | null) {
    const cur = this.tours.get(tid);
    if (!cur) return;
    const rooms = { ...cur.rooms };
    if (patch === null) delete rooms[slotId];
    else rooms[slotId] = { ...rooms[slotId], ...patch };
    this.tours.set(tid, { ...cur, rooms });
  }

  private async syncOne(client: Client, tid: string) {
    const tour = this.tours.get(tid);
    if (!tour) return;
    let b: Bracket;
    try {
      b = await this.bracket(tid);
    } catch (e) {
      // Only a "no such tournament" answer counts: a wrong API address must never wipe the posts and rooms.
      if (e instanceof ApiError && e.status === 404 && e.message === "Tournament not found") await this.forget(client, tour);
      return;
    }
    if (tour.name !== b.name) this.save(tid, { name: b.name });
    await this.followWebsite(client, tid, b);
    if (b.status !== "DONE") await this.syncTeamRoles(client, this.tours.get(tid)!, b).catch((e) => this.log("team roles failed:", e?.message));
    if (b.status !== "LIVE" && b.status !== "DONE") return;
    const now = this.now().getTime();
    await this.dropOrphanRooms(client, tid, b).catch((e) => this.log("old room cleanup failed:", e?.message));
    // Team rooms first, so their category sits above the match rooms.
    if (b.status === "LIVE") await this.ensureTeamTextRooms(client, this.tours.get(tid)!, b).catch((e) => this.log("team room create failed:", e?.message));

    for (const m of b.matches) {
      const room = this.tours.get(tid)!.rooms[m.id];
      const teamsNow = m.teamA && m.teamB ? `${m.teamA.id}|${m.teamB.id}` : null;
      if (room && teamsNow !== `${room.teamAId}|${room.teamBId}`) {
        // An earlier result was changed and these teams no longer meet here.
        await this.roomSay(client, tour, m.id, "↩️ ผลรอบก่อนถูกแก้ แมตช์นี้ถูกยกเลิก ทีมที่ได้แข่งจริงจะได้ห้องใหม่");
        await this.lockRoom(client, room);
        this.saveRoom(tid, m.id, null);
      }
      if (b.status === "DONE" && m.status !== "DONE") {
        // The tournament was ended before this match was played: no new room, and an open one is closed.
        if (room && !room.closed) {
          await this.roomSay(client, tour, m.id, "🏁 ผู้จัดจบทัวร์นาเมนต์แล้ว แมตช์นี้ไม่ได้แข่ง");
          await this.refreshHeader(client, tour, b, m, true);
          this.saveRoom(tid, m.id, { closed: true });
          await this.removeTeamVoices(client, tid, m.id);
          await this.moveToDone(client, this.tours.get(tid)!, b, m.id).catch((e) => this.log("room move failed:", e?.message));
        }
        continue;
      }
      if (!room || teamsNow !== `${room.teamAId}|${room.teamBId}`) {
        if (m.status === "READY" && m.teamA && m.teamB) await this.createRoom(client, this.tours.get(tid)!, b, m);
        continue;
      }
      if (m.status === "DONE" && !room.closed) {
        const black = walkoverBlacklistLine(b, m, true);
        await this.roomSay(client, tour, m.id, [resultLine(m), black?.text, "ห้องนี้กับห้องเสียงรวมย้ายไปหมวด ✅ แข่งจบแล้ว (ด้านล่าง) ยังเปิดอยู่ ถ้ามีปัญหากด ⚠️ แจ้งผู้จัด"].filter(Boolean).join("\n"), black?.users ?? []);
        await this.refreshHeader(client, tour, b, m, true);
        this.saveRoom(tid, m.id, { closed: true });
        await this.removeTeamVoices(client, tid, m.id);
        await this.moveToDone(client, this.tours.get(tid)!, b, m.id).catch((e) => this.log("room move failed:", e?.message));
      } else if (m.status === "READY" && room.closed) {
        await this.refreshHeader(client, tour, b, m);
        // Reopened on the website: say so in the room (the bot's own button already did).
        if (!this.saidReopen.delete(m.id)) await this.roomSay(client, tour, m.id, `↩️ ผู้จัดยกเลิกผล M${m.number} ให้แข่งใหม่ (เช็คอินใหม่ด้วย)`);
        this.saveRoom(tid, m.id, { closed: false, lateNotice: null, reminded: false, disputed: m.disputed });
        await this.moveBack(client, this.tours.get(tid)!, b, m.id).catch((e) => this.log("room move failed:", e?.message));
        await this.restoreTeamVoices(client, tour, m.id, m);
      } else if (m.status === "READY") {
        // Rooms made before teams had their own voice rooms get them now.
        if (room.teamVoice === undefined) await this.restoreTeamVoices(client, tour, m.id, m);
        // A dispute raised or settled (on the website too): the header shows it.
        if (Boolean(room.disputed) !== m.disputed) {
          await this.refreshHeader(client, tour, b, m);
          this.saveRoom(tid, m.id, { disputed: m.disputed });
        }
        if ((m.scheduledAt ?? null) !== room.scheduledAt) {
          await this.refreshHeader(client, tour, b, m);
          await this.roomSay(client, tour, m.id, m.scheduledAt ? `⏰ เวลาแข่งใหม่: ${when(m.scheduledAt, "F")} (${when(m.scheduledAt, "R")})` : "⏰ ยกเลิกเวลาแข่งเดิม รอผู้จัดตั้งเวลาใหม่");
          this.saveRoom(tid, m.id, { scheduledAt: m.scheduledAt ?? null, reminded: false, lateNotice: null });
          continue;
        }
        const start = m.scheduledAt ? new Date(m.scheduledAt).getTime() : null;
        if (start !== null && !room.reminded && now >= start - REMIND_BEFORE && now < start + b.lateMinutes * 60_000) {
          await this.roomSay(client, tour, m.id, `⏰ ใกล้ถึงเวลาแข่ง (${when(m.scheduledAt!, "R")}) ${room.memberIds.map((id) => `<@${id}>`).join(" ")}\nกด ✋ เช็คอินเมื่อพร้อม`, room.memberIds);
          this.saveRoom(tid, m.id, { reminded: true });
        }
        if (m.deadline && now >= new Date(m.deadline).getTime()) {
          const onTime = (at: string | null) => Boolean(at && new Date(at) <= new Date(m.deadline!));
          // A team that checked in (even late) can claim the match if the other did not arrive on time.
          const claimant = m.checkInA && !onTime(m.checkInB) ? m.teamA! : m.checkInB && !onTime(m.checkInA) ? m.teamB! : null;
          const bothLate = !onTime(m.checkInA) && !onTime(m.checkInB);
          const key = claimant && !(m.checkInA && m.checkInB && bothLate) ? `claim:${claimant.id}` : !m.checkInA && !m.checkInB ? "none" : null;
          if (key && key !== room.lateNotice) {
            if (key === "none") {
              const ping = tour.organizerRoleId ? `<@&${tour.organizerRoleId}>` : `<@${tour.ownerId}>`;
              await this.roomSay(client, tour, m.id, `⌛ เกินเวลาแล้ว ทั้งสองทีมยังไม่เช็คอิน ${ping} โปรดตัดสิน`, tour.organizerRoleId ? [] : [tour.ownerId], tour.organizerRoleId ? [tour.organizerRoleId] : []);
            } else {
              const missing = claimant!.id === m.teamA!.id ? m.teamB! : m.teamA!;
              await this.roomSay(client, tour, m.id, `⌛ เกินเวลาแล้ว ทีม **${missing.name}** ไม่ได้เช็คอินทันเวลา\nทีม **${claimant!.name}** กด 🏳️ ขอชนะบาย ได้เลย`, teamMemberIds(claimant));
            }
            this.saveRoom(tid, m.id, { lateNotice: key });
          }
        }
      }
    }

    // Players who joined the server after their room was made (or rejoined) are let in; the check is
    // light (one member lookup per player) but there is no need to run it on every 5-second nudge.
    if (b.status === "LIVE") await this.ensureTeamTextRooms(client, this.tours.get(tid)!, b).catch((e) => this.log("team room create failed:", e?.message));
    if (b.status === "LIVE") await this.sortRooms(client, this.tours.get(tid)!, b).catch((e) => this.log("room sort failed:", e?.message));
    if (b.status === "LIVE" && now - (this.memberChecks.get(tid) ?? 0) >= MEMBER_CHECK_MS) {
      this.memberChecks.set(tid, now);
      await this.refreshTeamRooms(client, this.tours.get(tid)!, b).catch((e) => this.log("room refresh failed:", e?.message));
      await this.postContactButtons(client, this.tours.get(tid)!).catch((e) => this.log("contact button failed:", e?.message));
    }

    // Announcements: each finished match once, then the champion.
    const fresh = this.tours.get(tid)!;
    const announced = new Set(fresh.announced);
    const newlyDone = b.matches.filter((m) => m.status === "DONE" && m.outcome !== "BYE" && !announced.has(m.id));
    const undone = fresh.announced.filter((id) => b.matches.find((m) => m.id === id)?.status !== "DONE");
    if (newlyDone.length || undone.length) {
      const channel = await client.channels.fetch(fresh.announceChannelId).catch(() => null);
      for (const m of newlyDone) {
        const next = (code: string | null) => b.matches.find((x) => x.code === code);
        const winner = m.winnerId === m.teamA?.id ? m.teamA : m.teamB;
        const loser = m.winnerId === m.teamA?.id ? m.teamB : m.teamA;
        const wNext = next(m.winnerTo);
        const lNext = next(m.loserTo);
        const extra = [
          wNext && winner ? `➡️ ${winner.name} ไป M${wNext.number} (${wNext.label})` : "",
          lNext && loser ? `⬇️ ${loser.name} ไป M${lNext.number} (${lNext.label})` : "",
          walkoverBlacklistLine(b, m)?.text ?? "",
        ].filter(Boolean);
        if (channel?.isSendable()) await channel.send({ content: [resultLine(m), ...extra].join("\n"), allowedMentions: { parse: [] } }).catch(() => null);
        announced.add(m.id);
      }
      for (const id of undone) announced.delete(id);
      this.save(tid, { announced: [...announced] });
    }
    if (b.status === "DONE" && !fresh.finished) {
      const channel = await client.channels.fetch(fresh.announceChannelId).catch(() => null);
      if (channel?.isSendable()) await channel.send({ embeds: [championEmbed(b, this.siteUrl)], allowedMentions: { parse: [] } }).catch(() => null);
      this.save(tid, { finished: true });
    } else if (b.status === "LIVE" && fresh.finished) {
      this.save(tid, { finished: false });
    }
    // Last, so a bracket posted anew sits below the result lines it shows.
    await this.refreshOverview(client, this.tours.get(tid)!, b).catch((e) => this.log("overview refresh failed:", e?.message));
    await this.sweepRoomNotices(client, this.tours.get(tid)!, b).catch((e) => this.log("notice cleanup failed:", e?.message));
  }

  /**
   * Changes made on the website rather than through the bot: the sign-up post, the draft and the rooms
   * follow them (teams added or removed, registration opened or closed, the draw, the start, a reset,
   * roster changes). The first look after the bot starts only remembers what is there.
   */
  private async followWebsite(client: Client, tid: string, b: Bracket) {
    const tour = this.tours.get(tid)!;
    const seen = tour.seen;
    const now = {
      status: b.status,
      panel: JSON.stringify([b.name, b.coverUrl ?? null, b.registrationOpen, b.status, b.maxTeams, b.teams.map((t) => [t.id, t.name, t.roster.length])]),
      draft: b.status === "DRAFT" ? JSON.stringify([b.positions, b.teams.map((t) => [t.id, t.seed]), b.matches.map((m) => [m.code, m.teamA?.id ?? null, m.teamB?.id ?? null])]) : null,
      roster: JSON.stringify(b.teams.map((t) => [t.id, teamMemberIds(t)])),
      names: JSON.stringify(b.teams.map((t) => [t.id, t.name])),
    };
    this.save(tid, { seen: now });
    if (!seen) return;
    const announce = async (content: string, embeds: APIEmbed[] = []) => {
      const channel = await client.channels.fetch(tour.announceChannelId).catch(() => null);
      if (channel?.isSendable()) await channel.send({ content, embeds, allowedMentions: { parse: [] } }).catch(() => null);
    };
    if (b.status === "LIVE" && seen.status !== undefined && seen.status !== "LIVE" && seen.status !== "DONE") {
      // Started on the website: the same as the bot's start button.
      const draft = tour.draft ? await this.fetchMessage(client, tour.draft.channelId, tour.draft.messageId) : null;
      await draft?.edit({ embeds: [overviewEmbed(b, this.siteUrl)], components: [] }).catch(() => null);
      // The start is announced with the bracket just below; the bracket post itself is reposted from the first result on.
      this.save(tid, { postedKey: JSON.stringify(bracketPostKey(b)) });
      await announce(`🏁 **${b.name}** เริ่มแข่งแล้ว! ห้องแข่งของแต่ละคู่จะขึ้นในหมวดของทัวร์นี้ (เห็นเฉพาะผู้เล่นสองทีมและผู้จัด)`, [overviewEmbed(b, this.siteUrl)]);
    }
    if ((b.status === "NONE" || b.status === "DRAFT") && (seen.status === "LIVE" || seen.status === "DONE")) {
      // The bracket was reset on the website: its match rooms mean nothing any more. The teams stay, so
      // their own rooms, roles and what was said there are kept for the new draw.
      const rooms = await this.cleanup(client, this.tours.get(tid)!, true);
      this.save(tid, { announced: [], finished: false });
      await announce(`↩️ ผู้จัดรีเซ็ตสายแข่ง **${b.name}**${rooms ? ` ลบห้องแข่งเดิม ${rooms} ห้อง` : ""} รอจัดสายใหม่`);
    }
    if (now.draft && now.draft !== seen.draft) await this.postDraft(client, this.tours.get(tid)!, b).catch((e) => this.log("draft post failed:", e?.message));
    if (b.status === "NONE" && tour.draft) {
      const draft = await this.fetchMessage(client, tour.draft.channelId, tour.draft.messageId);
      await draft?.delete().catch(() => null);
      this.save(tid, { draft: null });
    }
    if (now.panel !== seen.panel && tour.panel) await this.refreshPanel(client, this.tours.get(tid)!);
    // Substitute sign-ups opened after the draw: the sign-up post is far up by now, so say it at the bottom too.
    const wasOpen = (() => { try { return seen.panel === undefined || Boolean((JSON.parse(seen.panel) as unknown[])[1]); } catch { return true; } })();
    if (b.registrationOpen && !wasOpen && b.teams.length > 0 && b.status !== "DONE") {
      const solo = await this.soloView(tid).catch(() => null);
      if (solo?.drawn && solo.substitutesOpen) {
        const channel = await client.channels.fetch(tour.announceChannelId).catch(() => null);
        if (channel?.isSendable()) {
          await channel.send({
            content: `📝 **${b.name}** เปิดรับสมัครตัวสำรองเพิ่มแล้ว! คนที่ยังไม่มีทีมกด 🙋 **สมัครตัวสำรอง** ด้านล่าง ถ้ามีคนในทีมถอนตัว ผู้จัดจะเรียกตัวสำรองเข้าทีม`,
            components: drawnButtons(tid, true),
            allowedMentions: { parse: [] },
          }).catch(() => null);
        }
      }
    }
    if (now.roster !== seen.roster && b.status === "LIVE") await this.refreshTeamRooms(client, this.tours.get(tid)!).catch((e) => this.log("room refresh failed:", e?.message));
    if (seen.names !== undefined && now.names !== seen.names && b.status === "LIVE") await this.renameRooms(client, this.tours.get(tid)!, b).catch((e) => this.log("room rename failed:", e?.message));
  }

  /** A team renamed on the website: its open match rooms take the new name (channel, topic and header). */
  private async renameRooms(client: Client, tour: TourConfig, b: Bracket) {
    for (const [slotId, room] of Object.entries(tour.rooms)) {
      if (room.closed) continue;
      const m = b.matches.find((x) => x.id === slotId);
      if (!m?.teamA || !m.teamB) continue;
      const names = matchRoomNames(b.name, m.number, m.teamA.name, m.teamB.name);
      const name = names.text;
      const channel = await client.channels.fetch(room.channelId).catch(() => null);
      if (channel && "edit" in channel && "name" in channel && channel.name !== name) {
        await (channel as { edit(o: { name: string; topic: string }): Promise<unknown> })
          .edit({ name, topic: `${b.name} · M${m.number} ${m.label} · ${m.teamA.name} vs ${m.teamB.name}`.slice(0, 1024) })
          .catch((e) => this.log("room rename failed:", e?.message));
      }
      const voice = room.voiceChannelId ? await client.channels.fetch(room.voiceChannelId).catch(() => null) : null;
      if (voice && "edit" in voice && "name" in voice && voice.name !== names.voice) {
        await (voice as { edit(o: { name: string }): Promise<unknown> }).edit({ name: names.voice }).catch((e) => this.log("voice rename failed:", e?.message));
      }
      await this.refreshHeader(client, tour, b, m);
    }
  }

  /** The tournament was deleted on the website: its sign-up post, draft and match rooms go too. */
  private async forget(client: Client, tour: TourConfig) {
    const panel = tour.panel ? await this.fetchMessage(client, tour.panel.channelId, tour.panel.messageId) : null;
    const title = tour.name ?? null;
    await panel?.delete().catch(() => null);
    const draft = tour.draft ? await this.fetchMessage(client, tour.draft.channelId, tour.draft.messageId) : null;
    await draft?.delete().catch(() => null);
    const rooms = await this.cleanup(client, tour);
    this.tours.delete(tour.tournamentId);
    this.log(`tournament ${tour.tournamentId} was deleted on the website; removed its post and ${rooms} rooms`);
    if (!panel && !rooms) return;
    const channel = await client.channels.fetch(tour.announceChannelId).catch(() => null);
    if (channel?.isSendable()) await channel.send({ content: `🗑️ ผู้จัดลบทัวร์นาเมนต์${title ? ` **${title}**` : ""} ออกจากเว็บแล้ว ประกาศรับสมัคร${rooms ? `และห้องแข่ง ${rooms} ห้อง` : ""}ถูกลบตามไปด้วย`, allowedMentions: { parse: [] } }).catch(() => null);
  }

  private async fetchMessage(client: Client, channelId: string, messageId: string) {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    return channel?.isTextBased() ? await channel.messages.fetch(messageId).catch(() => null) : null;
  }

  /** Posts in a match room; mentions only the given users and roles. */
  private async roomSay(client: Client, tour: TourConfig, slotId: string, content: string, users: string[] = [], roles: string[] = []) {
    const room = this.tours.get(tour.tournamentId)?.rooms[slotId];
    if (!room) return;
    const channel = await client.channels.fetch(room.channelId).catch(() => null);
    if (channel?.isSendable()) await channel.send({ content, allowedMentions: { users, roles } }).catch((e) => this.log("room message failed:", e?.message));
  }

  private async refreshHeader(client: Client, tour: TourConfig, b: Bracket, m: BracketMatch, done = m.status === "DONE") {
    const room = this.tours.get(tour.tournamentId)?.rooms[m.id];
    if (!room) return;
    const header = await this.fetchMessage(client, room.channelId, room.headerId);
    await header?.edit({ embeds: [roomEmbed(b, m)], components: roomButtons(tour.tournamentId, m, done), allowedMentions: { parse: [] } }).catch((e) => this.log("header edit failed:", e?.message));
  }

  private async guild(client: Client, tour: TourConfig): Promise<Guild | null> {
    return client.guilds.fetch(tour.guildId).catch(() => null);
  }

  /** Discord accounts that should see a match room and are in the server. */
  private async roomMembers(guild: Guild, tour: TourConfig, m: BracketMatch) {
    const wanted = [...new Set([...teamMemberIds(m.teamA), ...teamMemberIds(m.teamB)])];
    const present = await Promise.all(wanted.map((id) => guild.members.fetch(id).then(() => id).catch(() => null)));
    return present.filter((x): x is string => x !== null && x !== tour.ownerId);
  }

  /** A category of this kind (team rooms or match rooms) with room for `slots` more channels. */
  private async categoryFor(guild: Guild, tour: TourConfig, b: Bracket, slots: number, kind: CategoryKind) {
    // Read afresh: a caller making several rooms in a row holds an older copy of the tournament.
    const cats = (this.tours.get(tour.tournamentId)?.categories ?? tour.categories).map((c) => ({ ...c }));
    let cat = cats.find((c) => (c.kind ?? kind) === kind && c.count + slots <= CATEGORY_LIMIT);
    if (!cat) {
      // Discord takes at most 50 channels in a category: a big tournament gets "⚔️ ห้องแข่ง 2", "⚔️ ห้องแข่ง 3"...
      const same = cats.filter((c) => c.kind === kind).length;
      const created = await guild.channels.create({
        name: `${CATEGORY_TITLE[kind]}${same ? ` ${same + 1}` : ""} · ${b.name}`.slice(0, 100),
        type: ChannelType.GuildCategory,
      });
      cat = { id: created.id, count: 0, kind };
      cats.push(cat);
    }
    cat.count += slots;
    this.save(tour.tournamentId, { categories: cats });
    return cat.id;
  }

  private async createRoom(client: Client, tour: TourConfig, b: Bracket, m: BracketMatch) {
    const guild = await this.guild(client, tour);
    if (!guild) return;
    // What was made before a failure is taken down again, so a retry doesn't leave half-made rooms behind.
    let made: { delete(): Promise<unknown> }[] = [];
    let parent: string | null = null;
    try {
      const members = (await this.roomMembers(guild, tour, m)).filter((id) => id !== client.user!.id && id !== guild.id);
      const overwrites: OverwriteResolvable[] = [
        { id: guild.id, deny: [PermissionFlagsBits.ViewChannel], type: OverwriteType.Role },
        // Discord refuses Manage Roles in an overwrite unless the bot is an administrator; its server role already lets it manage the room.
        { id: client.user!.id, allow: ROOM_ALLOW, type: OverwriteType.Member },
        { id: tour.ownerId, allow: ROOM_ALLOW, type: OverwriteType.Member },
        ...(tour.organizerRoleId ? [{ id: tour.organizerRoleId, allow: ROOM_ALLOW, type: OverwriteType.Role }] : []),
        ...members.map((id) => ({ id, allow: ROOM_ALLOW, type: OverwriteType.Member })),
        ...this.roleIdsOf(tour.tournamentId, [m.teamA, m.teamB]).map((id) => ({ id, allow: ROOM_ALLOW, type: OverwriteType.Role })),
      ];
      parent = await this.categoryFor(guild, tour, b, ROOM_SLOTS, "match");
      const names = matchRoomNames(b.name, m.number, m.teamA!.name, m.teamB!.name);
      const channel = await guild.channels.create({
        name: names.text,
        type: ChannelType.GuildText,
        parent,
        topic: `${b.name} · M${m.number} ${m.label} · ${m.teamA!.name} vs ${m.teamB!.name}`.slice(0, 1024),
        permissionOverwrites: overwrites,
      });
      made.push(channel);
      // The voice room sits right under the text room; a failure here (no Connect/Speak permission) keeps the text room.
      const voice = await guild.channels
        .create({
          name: names.voice,
          type: ChannelType.GuildVoice,
          parent,
          permissionOverwrites: [
            { id: guild.id, deny: [PermissionFlagsBits.ViewChannel], type: OverwriteType.Role },
            { id: client.user!.id, allow: VOICE_ALLOW, type: OverwriteType.Member },
            { id: tour.ownerId, allow: VOICE_ALLOW, type: OverwriteType.Member },
            ...(tour.organizerRoleId ? [{ id: tour.organizerRoleId, allow: VOICE_ALLOW, type: OverwriteType.Role }] : []),
            ...members.map((id) => ({ id, allow: VOICE_ALLOW, type: OverwriteType.Member })),
            ...this.roleIdsOf(tour.tournamentId, [m.teamA, m.teamB]).map((id) => ({ id, allow: VOICE_ALLOW, type: OverwriteType.Role })),
          ],
        })
        .catch((e) => {
          this.log("voice room create failed:", e instanceof Error ? e.message : e);
          return null;
        });
      if (voice) made.push(voice);
      const teamVoice = { A: await this.createTeamVoice(client, guild, tour, m, "A", parent), B: await this.createTeamVoice(client, guild, tour, m, "B", parent) };
      for (const v of [teamVoice.A, teamVoice.B]) if (v) made.push({ delete: () => this.deleteChannel(client, v.id) });
      const voiceLines = voice
        ? [
            `🔊 ห้องเสียงรวม (ทั้งสองทีมกับผู้จัด ใช้คุยก่อนเริ่มเกมหรือแจ้งปัญหา): <#${voice.id}>`,
            ...(["A", "B"] as const).map((side) => {
              const v = teamVoice[side];
              const team = side === "A" ? m.teamA! : m.teamB!;
              return v ? `🔒 ห้องเสียงทีม ${team.name} (เห็นเฉพาะทีมนี้): <#${v.id}>` : "";
            }),
          ].filter(Boolean)
        : ["⚠️ สร้างห้องเสียงไม่ได้ บอทต้องมีสิทธิ์ Connect และ Speak (เชิญบอทใหม่ด้วยลิงก์ล่าสุด)"];
      const header = await channel.send({
        content: [`🏀 ${members.map((id) => `<@${id}>`).join(" ")} ห้องแข่ง M${m.number} พร้อมแล้ว`, ...voiceLines].join("\n"),
        embeds: [roomEmbed(b, m)],
        components: roomButtons(tour.tournamentId, m),
        allowedMentions: { users: members },
      });
      await header.pin().catch(() => null);
      this.saveRoom(tour.tournamentId, m.id, {
        channelId: channel.id,
        voiceChannelId: voice?.id ?? null,
        teamVoice,
        headerId: header.id,
        teamAId: m.teamA!.id,
        teamBId: m.teamB!.id,
        memberIds: members,
        scheduledAt: m.scheduledAt ?? null,
        closed: false,
        reminded: false,
        lateNotice: null,
      });
      this.roomFailures.delete(`${tour.tournamentId}:${m.id}`);
      made = [];
      // The website alerts both teams too, with a link to this room. Sent after the room is saved and
      // not waited for, so a slow or failing API never holds up or repeats the room.
      void this.api
        .post(`/tournaments/${tour.tournamentId}/bracket/matches/${m.id}/room-ready`, { url: `https://discord.com/channels/${guild.id}/${channel.id}` })
        .catch((e) => this.log("room alert failed:", e instanceof Error ? e.message : e));
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      this.log(`room create failed (M${m.number}):`, reason, (e as { rawError?: unknown })?.rawError ? JSON.stringify((e as { rawError?: unknown }).rawError) : "");
      for (const c of made) await c.delete().catch(() => null);
      if (parent) this.releaseCategory(tour.tournamentId, parent, ROOM_SLOTS);
      // Tried again on every sync; the organizers hear about it once per distinct problem.
      const key = `${tour.tournamentId}:${m.id}`;
      if (this.roomFailures.get(key) === reason) return;
      this.roomFailures.set(key, reason);
      const channel = await client.channels.fetch(tour.announceChannelId).catch(() => null);
      if (channel?.isSendable()) await channel.send({ content: `⚠️ สร้างห้องแข่ง M${m.number} ไม่ได้: ${roomError(reason)}\nบอทจะลองใหม่เองทุก 30 วินาที`, allowedMentions: { parse: [] } }).catch(() => null);
    }
  }

  /**
   * Puts the tournament's rooms in order: team rooms (ทีม 1, ทีม 2, ...), then match rooms by match number,
   * and each match's voice rooms (shared, then each team's) by match number. Discord always lists a
   * category's text channels above its voice channels, so a match's text and voice rooms can't sit side by side.
   */
  private async sortRooms(client: Client, tour: TourConfig, b: Bracket) {
    const byName = (x: { name: string }, y: { name: string }) => x.name.localeCompare(y.name, "th", { numeric: true });
    const teamTexts = [...b.teams].sort(byName).map((t) => tour.teamRooms?.[t.id]?.id);
    const matches = Object.entries(tour.rooms)
      .map(([slotId, room]) => ({ room, number: b.matches.find((x) => x.id === slotId)?.number ?? Number.MAX_SAFE_INTEGER }))
      .sort((x, y) => x.number - y.number);
    const order = [
      ...teamTexts,
      ...matches.map((x) => x.room.channelId),
      ...matches.flatMap((x) => [x.room.voiceChannelId, x.room.teamVoice?.A?.id, x.room.teamVoice?.B?.id]),
    ].filter((id): id is string => Boolean(id));
    const key = order.join(",");
    if (!order.length || this.roomOrder.get(tour.tournamentId) === key) return;
    const guild = await this.guild(client, tour);
    if (!guild) return;
    const found: { id: string; parentId: string | null; rawPosition: number }[] = [];
    for (const id of order) {
      const c = await client.channels.fetch(id).catch(() => null);
      if (c && "rawPosition" in c && "parentId" in c) found.push({ id, parentId: (c as { parentId: string | null }).parentId, rawPosition: (c as { rawPosition: number }).rawPosition });
    }
    // Each category on its own: its rooms take the positions 0, 1, 2, ... in the wanted order.
    const moves: { channel: string; position: number }[] = [];
    for (const parent of new Set(found.map((c) => c.parentId))) {
      const list = found.filter((c) => c.parentId === parent);
      const inOrder = list.every((c, n) => n === 0 || list[n - 1].rawPosition < c.rawPosition);
      if (!inOrder) list.forEach((c, n) => moves.push({ channel: c.id, position: n }));
    }
    if (moves.length) await guild.channels.setPositions(moves);
    this.roomOrder.set(tour.tournamentId, key);
  }

  /** One team's private voice room: that team, the organizers and the bot. Null when Discord refuses it. */
  private async createTeamVoice(client: Client, guild: Guild, tour: TourConfig, m: BracketMatch, side: "A" | "B", parent: string | null): Promise<TeamVoice | null> {
    const team = side === "A" ? m.teamA : m.teamB;
    if (!team) return null;
    const memberIds = await this.presentMembers(client, guild, tour, team);
    const channel = await guild.channels
      .create({
        name: `🔒 แมตช์ ${m.number} ${shortTeamName(team.name, tour.name ?? "")}`.slice(0, 100),
        type: ChannelType.GuildVoice,
        parent,
        permissionOverwrites: [
          { id: guild.id, deny: [PermissionFlagsBits.ViewChannel], type: OverwriteType.Role },
          { id: client.user!.id, allow: VOICE_ALLOW, type: OverwriteType.Member },
          { id: tour.ownerId, allow: VOICE_ALLOW, type: OverwriteType.Member },
          ...(tour.organizerRoleId ? [{ id: tour.organizerRoleId, allow: VOICE_ALLOW, type: OverwriteType.Role }] : []),
          ...memberIds.map((id) => ({ id, allow: VOICE_ALLOW, type: OverwriteType.Member })),
          ...this.roleIdsOf(tour.tournamentId, [team]).map((id) => ({ id, allow: VOICE_ALLOW, type: OverwriteType.Role })),
        ],
      })
      .catch((e) => {
        this.log("team voice room create failed:", e instanceof Error ? e.message : e);
        return null;
      });
    return channel ? { id: channel.id, memberIds } : null;
  }

  /** A team's Discord accounts that are in the server (not the bot or the tournament owner, who are let in anyway). */
  private async presentMembers(client: Client, guild: Guild, tour: TourConfig, team: Entry) {
    const ids = teamMemberIds(team).filter((id) => id !== tour.ownerId && id !== client.user!.id && id !== guild.id);
    const present = await Promise.all(ids.map((id) => guild.members.fetch(id).then(() => id).catch(() => null)));
    return present.filter((x): x is string => x !== null);
  }

  private async deleteChannel(client: Client, id: string | null | undefined) {
    if (!id) return;
    const channel = await client.channels.fetch(id).catch(() => null);
    if (channel && "delete" in channel) await channel.delete().catch(() => null);
  }

  /** The teams' own voice rooms are only needed while the match is open. */
  private async removeTeamVoices(client: Client, tid: string, slotId: string) {
    const room = this.tours.get(tid)?.rooms[slotId];
    if (!room?.teamVoice) return;
    await this.deleteChannel(client, room.teamVoice.A?.id);
    await this.deleteChannel(client, room.teamVoice.B?.id);
    this.saveRoom(tid, slotId, { teamVoice: { A: null, B: null } });
  }

  /** A reopened match gets its teams' voice rooms back, next to its text room. */
  private async restoreTeamVoices(client: Client, tour: TourConfig, slotId: string, m: BracketMatch) {
    const room = this.tours.get(tour.tournamentId)?.rooms[slotId];
    const guild = await this.guild(client, tour);
    if (!room || !guild) return;
    const text = await client.channels.fetch(room.channelId).catch(() => null);
    const parent = text && "parentId" in text ? ((text as { parentId: string | null }).parentId ?? null) : null;
    const teamVoice = {
      A: room.teamVoice?.A ?? (await this.createTeamVoice(client, guild, tour, m, "A", parent)),
      B: room.teamVoice?.B ?? (await this.createTeamVoice(client, guild, tour, m, "B", parent)),
    };
    this.saveRoom(tour.tournamentId, slotId, { teamVoice });
    const lines = (["A", "B"] as const).flatMap((side) => {
      const v = teamVoice[side];
      return v && v.id !== room.teamVoice?.[side]?.id ? [`🔒 ห้องเสียงทีม ${(side === "A" ? m.teamA : m.teamB)?.name} (เห็นเฉพาะทีมนี้): <#${v.id}>`] : [];
    });
    if (lines.length) await this.roomSay(client, tour, slotId, lines.join("\n"));
  }

  /**
   * A finished match's text and shared voice rooms move to the "✅ แข่งจบแล้ว" category at the bottom, so the
   * list shows the matches still to play. Nothing is deleted: the chat and access stay (to report a problem).
   */
  private async moveToDone(client: Client, tour: TourConfig, b: Bracket, slotId: string) {
    const room = tour.rooms[slotId];
    if (!room?.closed || room.doneCategoryId) return;
    const guild = await this.guild(client, tour);
    if (!guild) return;
    const cats = (this.tours.get(tour.tournamentId)?.doneCategories ?? []).map((c) => ({ ...c }));
    let cat: { id: string; count: number } | undefined;
    for (const c of cats.filter((x) => x.count + 2 <= CATEGORY_LIMIT)) {
      if (await client.channels.fetch(c.id).catch(() => null)) { cat = c; break; }
    }
    if (!cat) {
      const created = await guild.channels.create({
        name: `✅ แข่งจบแล้ว · ${b.name}${cats.length ? ` (${cats.length + 1})` : ""}`.slice(0, 100),
        type: ChannelType.GuildCategory,
        // Players see only their own rooms anyway; the empty category itself stays hidden from everyone else.
        permissionOverwrites: [
          { id: guild.id, deny: [PermissionFlagsBits.ViewChannel], type: OverwriteType.Role },
          { id: client.user!.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels], type: OverwriteType.Member },
        ],
      });
      cat = { id: created.id, count: 0 };
      cats.push(cat);
    }
    for (const id of [room.channelId, room.voiceChannelId]) {
      const c = id ? await client.channels.fetch(id).catch(() => null) : null;
      if (c && "setParent" in c) {
        await (c as { setParent(p: string, o: { lockPermissions: boolean }): Promise<unknown> }).setParent(cat.id, { lockPermissions: false });
        cat.count++;
      }
    }
    this.save(tour.tournamentId, { doneCategories: cats });
    this.saveRoom(tour.tournamentId, slotId, { doneCategoryId: cat.id });
    await this.recountCategories(client, tour.tournamentId);
  }

  /** A reopened match's rooms come back up to the tournament's category. */
  private async moveBack(client: Client, tour: TourConfig, b: Bracket, slotId: string) {
    const room = tour.rooms[slotId];
    if (!room?.doneCategoryId) return;
    const guild = await this.guild(client, tour);
    if (!guild) return;
    const parent = await this.categoryFor(guild, tour, b, ROOM_SLOTS, "match");
    for (const id of [room.channelId, room.voiceChannelId]) {
      const c = id ? await client.channels.fetch(id).catch(() => null) : null;
      if (c && "setParent" in c) await (c as { setParent(p: string, o: { lockPermissions: boolean }): Promise<unknown> }).setParent(parent, { lockPermissions: false });
    }
    const done = this.tours.get(tour.tournamentId)?.doneCategories ?? [];
    this.save(tour.tournamentId, { doneCategories: done.map((c) => (c.id === room.doneCategoryId ? { ...c, count: Math.max(0, c.count - 2) } : c)) });
    this.saveRoom(tour.tournamentId, slotId, { doneCategoryId: null });
  }

  /** Gives back the channel slots a failed room had taken in its category. */
  private releaseCategory(tid: string, categoryId: string, slots: number) {
    const cur = this.tours.get(tid);
    if (!cur) return;
    this.save(tid, { categories: cur.categories.map((c) => (c.id === categoryId ? { ...c, count: Math.max(0, c.count - slots) } : c)) });
  }

  /**
   * The bracket post in the announcement channel (the draft, turned into the overview at the start)
   * follows the website: results, times and teams moved on by a result. Posted again if it was deleted.
   */
  private async refreshOverview(client: Client, tour: TourConfig, b: Bracket) {
    if (b.status !== "LIVE" && b.status !== "DONE") return;
    const tid = tour.tournamentId;
    const embed: APIEmbed = overviewEmbed(b, this.siteUrl);
    const sig = JSON.stringify(embed) + JSON.stringify(bracketPictureKey(b)) + b.status;
    // A new pairing or result is posted again at the bottom of the room, so it is seen; smaller changes
    // (a start time) edit the post in place. Results that come in close together share one new post.
    const key = JSON.stringify(bracketPostKey(b));
    const now = this.now().getTime();
    // A finished tournament from before this was added keeps its post where it is.
    if (tour.postedKey === undefined && b.status === "DONE") this.save(tid, { postedKey: key });
    const posted = this.tours.get(tid)?.postedKey;
    const repost = Boolean(tour.draft) && posted !== key && now - (this.reposts.get(tid) ?? 0) >= REPOST_GAP_MS;
    if (!repost && this.overviews.get(tid) === sig) return;
    // The picture of the bracket, drawn like the website's. A picture that fails is left out: the text still goes up.
    const png = await this.drawBracket(b).catch((e) => {
      this.log("bracket picture failed:", e?.message);
      return null;
    });
    const files = png ? [{ attachment: png, name: BRACKET_PNG }] : [];
    // The organizers' way to end the tournament and clear its rooms (the bot checks who presses it).
    const components = [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`tr:tep:${tid}`).setLabel(b.status === "DONE" ? "ลบห้องแข่ง (ผู้จัด)" : "จบทัวร์นาเมนต์ (ผู้จัด)").setEmoji("🏁").setStyle(ButtonStyle.Secondary),
      ),
    ];
    const payload = { embeds: [png ? { ...embed, image: { url: `attachment://${BRACKET_PNG}` } } : embed], files, attachments: [], components, allowedMentions: { parse: [] } };
    const old = tour.draft ? await this.fetchMessage(client, tour.draft.channelId, tour.draft.messageId) : null;
    let msg = old;
    if (old && !repost) {
      await old.edit(payload);
    } else {
      const channel = await client.channels.fetch(tour.announceChannelId).catch(() => null);
      if (!channel?.isSendable()) return;
      msg = await channel.send(payload);
      this.save(tid, { draft: { channelId: channel.id, messageId: msg.id }, postedKey: key });
      this.reposts.set(tid, now);
      // Only once the new post is up: the bot's own previous bracket post goes, so there is just one.
      if (old && old.id !== msg.id) {
        await old.unpin().catch(() => null);
        await old.delete().catch((e: any) => this.log("old bracket post not deleted:", e?.message));
      }
    }
    // Pinned, so it stays easy to find under the prediction cards and results.
    if (msg !== old || !this.overviews.has(tid)) await msg?.pin().catch(() => null);
    this.overviews.set(tid, sig);
  }

  /** Draws the bracket picture (swapped out in tests). */
  drawBracket: (b: Bracket) => Promise<Buffer | null> = bracketPng;

  private roleIdsOf(tid: string, teams: (Entry | null | undefined)[]) {
    const roles = this.tours.get(tid)?.teamRoles ?? {};
    return teams.flatMap((t) => (t && roles[t.id] ? [roles[t.id].id] : []));
  }

  /**
   * Every team gets its own Discord role, handed to its players who are in the server (also those who
   * join later), so they show up as a team and the team's rooms open for them. Fully automatic: made
   * once the teams are known, renamed with the team, taken back from removed players, deleted at cleanup.
   * Checked when the teams change and once a minute for late joiners.
   */
  private async syncTeamRoles(client: Client, tour: TourConfig, b: Bracket) {
    const tid = tour.tournamentId;
    if (!b.teams.length || b.teams.length > MAX_TEAM_ROLES) return;
    const sig = JSON.stringify(b.teams.map((t) => [t.id, t.name, teamMemberIds(t)]));
    const now = this.now().getTime();
    const last = this.roleChecks.get(tid);
    if (last && last.sig === sig && now - last.at < MEMBER_CHECK_MS) return;
    this.roleChecks.set(tid, { at: now, sig });
    const guild = await this.guild(client, tour);
    if (!guild) return;
    const short = shortTeamNames(b.teams.map((t) => t.name));
    const roles = { ...(this.tours.get(tid)!.teamRoles ?? {}) };
    for (const team of b.teams) {
      const name = `ทีม ${short.get(team.name) ?? team.name}`.replace(/^ทีม ทีม /, "ทีม ").slice(0, 100);
      let role: { id: string; name: string; memberIds: string[] } | undefined = roles[team.id];
      const key = `${tid}:role:${team.id}`;
      try {
        // A role deleted by hand in Discord is made again (its old id would break every room it opens).
        const existing = role ? await guild.roles.fetch(role.id).catch(() => null) : null;
        if (role && !existing) role = undefined;
        if (!role) {
          const made = await guild.roles.create({ name, mentionable: false, reason: `${b.name}: ยศทีม (บอทแจกให้อัตโนมัติ)` });
          role = { id: made.id, name, memberIds: [] };
          roles[team.id] = role;
          this.save(tid, { teamRoles: { ...roles } });
          await this.openRoomsToRole(client, tid, team.id, role.id);
        } else if (role.name !== name) {
          await existing?.edit({ name }).catch(() => null);
          role = { ...role, name };
          roles[team.id] = role;
        }
        const wanted = await this.presentMembers(client, guild, tour, team);
        for (const id of wanted.filter((x) => !role!.memberIds.includes(x))) {
          const member = await guild.members.fetch(id).catch(() => null);
          await member?.roles.add(role.id).catch((e) => this.log("role add failed:", e?.message));
        }
        for (const id of role.memberIds.filter((x) => !wanted.includes(x))) {
          const member = await guild.members.fetch(id).catch(() => null);
          await member?.roles.remove(role.id).catch(() => null);
        }
        roles[team.id] = { ...role, memberIds: wanted };
        this.roomFailures.delete(key);
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        if (this.roomFailures.get(key) !== reason) this.log(`team role failed (${team.name}):`, reason);
        this.roomFailures.set(key, reason);
      }
    }
    // Teams that are gone (withdrawn, or the draw was redone): their roles go too.
    for (const [teamId, role] of Object.entries(roles)) {
      if (b.teams.some((t) => t.id === teamId)) continue;
      const r = await guild.roles.fetch(role.id).catch(() => null);
      await r?.delete().catch(() => null);
      delete roles[teamId];
    }
    this.save(tid, { teamRoles: roles });
  }

  /** A team's new role opens the rooms the team already has (its text room, match rooms and voice rooms). */
  private async openRoomsToRole(client: Client, tid: string, teamId: string, roleId: string) {
    const tour = this.tours.get(tid)!;
    const text = { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true };
    const open = async (id: string | null | undefined, perms: Record<string, boolean>) => {
      const channel = id ? await client.channels.fetch(id).catch(() => null) : null;
      if (channel && "permissionOverwrites" in channel) await channel.permissionOverwrites.edit(roleId, perms, { type: OverwriteType.Role }).catch(() => null);
    };
    await open(tour.teamRooms?.[teamId]?.id, text);
    for (const room of Object.values(tour.rooms)) {
      const side = room.teamAId === teamId ? "A" : room.teamBId === teamId ? "B" : null;
      if (!side || room.closed) continue;
      await open(room.channelId, text);
      await open(room.voiceChannelId, VOICE_EDIT);
      await open(room.teamVoice?.[side]?.id, VOICE_EDIT);
    }
  }

  /**
   * Once a match room exists, the bot's own "⚠️ สร้างห้องแข่ง M… ไม่ได้" notices about it are deleted from the
   * announcement channel (also those posted before this was added). No other message is touched.
   */
  private async sweepRoomNotices(client: Client, tour: TourConfig, b: Bracket) {
    const done = this.sweptNotices.get(tour.tournamentId) ?? new Set<number>();
    this.sweptNotices.set(tour.tournamentId, done);
    const made = b.matches.filter((m) => tour.rooms[m.id] && !done.has(m.number)).map((m) => m.number);
    if (!made.length) return;
    const channel = await client.channels.fetch(tour.announceChannelId).catch(() => null);
    if (!channel?.isTextBased()) return;
    const recent = await channel.messages.fetch({ limit: 100 }).catch(() => null);
    if (!recent) return;
    for (const msg of recent.values()) {
      if (msg.author?.id !== client.user!.id) continue;
      const n = /^⚠️ สร้างห้องแข่ง M(\d+) ไม่ได้/.exec(msg.content ?? "");
      if (n && made.includes(Number(n[1]))) await msg.delete().catch(() => null);
    }
    for (const n of made) done.add(n);
  }

  /**
   * Rooms of matches that are no longer in the bracket (it was rebuilt on the website faster than the bot
   * looked, so the reset itself was never seen): their channels are deleted, as a reset would have done,
   * and the categories are counted again from what is really in them. Team rooms are never touched.
   */
  private async dropOrphanRooms(client: Client, tid: string, b: Bracket) {
    const tour = this.tours.get(tid)!;
    // Only a whole bracket is trusted to say rooms are gone: an empty or cut-short answer deletes nothing
    // (any elimination bracket has at least one match per team but one; a round robin has more).
    if (b.teams.length < 2 || b.matches.length < b.teams.length - 1) return;
    const ids = new Set(b.matches.map((m) => m.id));
    const orphans = Object.entries(tour.rooms).filter(([slotId]) => !ids.has(slotId));
    if (!orphans.length) return;
    for (const [, room] of orphans) {
      for (const id of [room.channelId, room.voiceChannelId, room.teamVoice?.A?.id, room.teamVoice?.B?.id]) await this.deleteChannel(client, id);
    }
    const rooms = { ...tour.rooms };
    for (const [slotId] of orphans) delete rooms[slotId];
    this.save(tid, { rooms });
    this.log(`removed ${orphans.length} rooms of matches no longer in the bracket of ${b.name}`);
    await this.recountCategories(client, tid);
  }

  /** Sets each category's count to what is really in it (categories are never deleted here). */
  private async recountCategories(client: Client, tid: string) {
    const tour = this.tours.get(tid)!;
    const ids = [
      ...Object.values(tour.rooms).flatMap((r) => [r.channelId, r.voiceChannelId, r.teamVoice?.A?.id, r.teamVoice?.B?.id]),
      ...Object.values(tour.teamRooms ?? {}).map((v) => v.id),
    ].filter((x): x is string => Boolean(x));
    const counts = new Map<string, number>();
    for (const id of ids) {
      const channel = await client.channels.fetch(id).catch(() => null);
      const parent = channel && "parentId" in channel ? (channel as { parentId: string | null }).parentId : null;
      if (parent) counts.set(parent, (counts.get(parent) ?? 0) + 1);
    }
    const kept: { id: string; count: number }[] = [];
    for (const cat of tour.categories) {
      const channel = await client.channels.fetch(cat.id).catch(() => null);
      if (!channel) continue;
      // Everything in the category counts towards Discord's 50, the organizer's own channels too.
      const children = "children" in channel ? (channel as unknown as { children: { cache: { size: number } } }).children.cache.size : 0;
      kept.push({ ...cat, count: Math.max(counts.get(cat.id) ?? 0, children) });
    }
    this.save(tid, { categories: kept });
  }

  /** Every team in a running tournament gets its own private text room, once. */
  private async ensureTeamTextRooms(client: Client, tour: TourConfig, b: Bracket) {
    const missing = b.teams.filter((t) => !this.tours.get(tour.tournamentId)?.teamRooms?.[t.id]);
    if (!missing.length) return;
    const guild = await this.guild(client, tour);
    if (!guild) return;
    // Drawn SOLO teams: the captain can still name the team from its room until the first match starts.
    const canName = !b.rosterLocked && (await this.soloView(tour.tournamentId).catch(() => null))?.entryMode === "SOLO";
    for (const team of missing) {
      const key = `${tour.tournamentId}:team:${team.id}`;
      let parent: string | null = null;
      try {
        const memberIds = await this.presentMembers(client, guild, tour, team);
        parent = await this.categoryFor(guild, tour, b, 1, "team");
        const channel = await guild.channels.create({
          name: teamRoomName(team.name, b.name),
          type: ChannelType.GuildText,
          parent,
          topic: `${b.name} · ห้องส่วนตัวของทีม ${team.name} (เห็นเฉพาะทีมนี้และผู้จัด)`.slice(0, 1024),
          permissionOverwrites: [
            { id: guild.id, deny: [PermissionFlagsBits.ViewChannel], type: OverwriteType.Role },
            { id: client.user!.id, allow: ROOM_ALLOW, type: OverwriteType.Member },
            { id: tour.ownerId, allow: ROOM_ALLOW, type: OverwriteType.Member },
            ...(tour.organizerRoleId ? [{ id: tour.organizerRoleId, allow: ROOM_ALLOW, type: OverwriteType.Role }] : []),
            ...memberIds.map((id) => ({ id, allow: ROOM_ALLOW, type: OverwriteType.Member })),
            ...this.roleIdsOf(tour.tournamentId, [team]).map((id) => ({ id, allow: ROOM_ALLOW, type: OverwriteType.Role })),
          ],
        });
        const cur = this.tours.get(tour.tournamentId)!;
        this.save(tour.tournamentId, { teamRooms: { ...cur.teamRooms, [team.id]: { id: channel.id, memberIds } } });
        this.roomFailures.delete(key);
        if (channel.isSendable()) {
          const sent = await channel
            .send({
              content: `${WELCOME_MARK} **${team.name}** ใน ${b.name} (เห็นเฉพาะทีมนี้และผู้จัด) ${memberIds.map((id) => `<@${id}>`).join(" ")}\nกด **ใส่ Facebook ของฉัน** ให้เพื่อนทักได้ แล้วกด **Facebook เพื่อนร่วมทีม** เพื่อดูของเพื่อน (เห็นคนเดียว)`,
              allowedMentions: { users: memberIds },
              components: [teammatesButton(tour.tournamentId), ...(canName && team.captainDiscordId ? [new ActionRowBuilder<ButtonBuilder>().addComponents(teamNameButton(tour.tournamentId))] : [])],
            })
            .catch(() => null);
          if (sent) this.markContactPosted(tour.tournamentId, team.id); // the welcome carries the buttons; it is never removed
        }
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        if (parent) this.releaseCategory(tour.tournamentId, parent, 1);
        if (this.roomFailures.get(key) !== reason) this.log(`team room create failed (${team.name}):`, reason);
        this.roomFailures.set(key, reason);
      }
    }
  }

  private markContactPosted(tid: string, teamId: string, messageId?: string) {
    const rooms = this.tours.get(tid)?.teamRooms;
    const room = rooms?.[teamId];
    if (room) this.save(tid, { teamRooms: { ...rooms, [teamId]: { ...room, contactPosted: true, contactVersion: CONTACT_VERSION, contactMessageId: messageId } } });
  }

  /**
   * Team rooms keep one Facebook message of ours with the current buttons. A room whose buttons are older is
   * brought up to date once: our message is edited in place (no ping), any other standalone Facebook message of
   * ours is removed, and only a room with no current buttons at all gets a new one. The room's welcome message
   * and anything players wrote are left alone.
   */
  private async postContactButtons(client: Client, tour: TourConfig) {
    const tid = tour.tournamentId;
    for (const [teamId, room] of Object.entries(this.tours.get(tid)?.teamRooms ?? {})) {
      const had = room.contactVersion ?? (room.contactPosted ? 1 : 0);
      if (had >= CONTACT_VERSION) continue;
      const channel = await client.channels.fetch(room.id).catch(() => null);
      if (!channel?.isSendable() || !("messages" in channel)) continue;
      const payload = { content: CONTACT_TEXT, components: [teammatesButton(tid)], allowedMentions: { parse: [] as [] } };
      let keep: string | undefined;
      if (room.contactMessageId) {
        const msg = await channel.messages.fetch(room.contactMessageId).catch(() => null);
        if (msg && (await msg.edit(payload).catch(() => null))) keep = msg.id;
      }
      const tidied = await this.removeOldContactMessages(client, channel as TextChannel, keep);
      if (!tidied) continue; // history could not be read: try again on a later pass rather than post a second one
      if (!keep && (had < 2 || room.contactMessageId)) {
        const sent = await channel.send(payload).catch(() => null);
        if (!sent) continue;
        keep = sent.id;
      }
      this.markContactPosted(tid, teamId, keep);
    }
  }

  /** Deletes our standalone Facebook-button messages in a team room except `keep`; never the welcome or anyone else's. */
  private async removeOldContactMessages(client: Client, channel: { messages: TextChannel["messages"] }, keep?: string) {
    let before: string | undefined;
    for (let page = 0; page < 5; page++) {
      const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
      if (!batch) return false;
      for (const msg of batch.values()) {
        if (msg.id === keep || msg.author?.id !== client.user!.id) continue;
        if ((msg.content ?? "").startsWith(WELCOME_MARK)) continue;
        const ids = msg.components.flatMap((r: any) => ("components" in r ? r.components : [])).map((c: any) => c.customId ?? c.custom_id ?? "");
        if (ids.some((x: string) => x.startsWith("fb:team:"))) await msg.delete().catch(() => null);
      }
      if (batch.size < 100) break;
      before = [...batch.values()].at(-1)?.id;
    }
    return true;
  }

  /** Each team's text room follows that team's roster and who is in the server, and its name. */
  private async refreshTeamTextRooms(client: Client, guild: Guild, tour: TourConfig, b: Bracket) {
    const rooms = this.tours.get(tour.tournamentId)?.teamRooms;
    if (!rooms) return;
    const next = { ...rooms };
    for (const [teamId, v] of Object.entries(rooms)) {
      const team = b.teams.find((t) => t.id === teamId);
      const channel = await client.channels.fetch(v.id).catch(() => null);
      if (!team || !channel || !("permissionOverwrites" in channel)) continue;
      const name = teamRoomName(team.name, b.name);
      if ("name" in channel && channel.name !== name && "edit" in channel) await (channel as { edit(o: { name: string }): Promise<unknown> }).edit({ name }).catch(() => null);
      const wanted = await this.presentMembers(client, guild, tour, team);
      if (wanted.join() === v.memberIds.join()) continue;
      const add = wanted.filter((x) => !v.memberIds.includes(x));
      for (const id of add) await channel.permissionOverwrites.edit(id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true }, MEMBER).catch(() => null);
      for (const id of v.memberIds.filter((x) => !wanted.includes(x))) await channel.permissionOverwrites.delete(id).catch(() => null);
      next[teamId] = { ...v, memberIds: wanted };
      if (add.length && channel.isSendable()) await channel.send({ content: `👋 ยินดีต้อนรับ ${add.map((id) => `<@${id}>`).join(" ")}`, allowedMentions: { users: add } }).catch(() => null);
    }
    this.save(tour.tournamentId, { teamRooms: next });
  }

  /** After a roster change, or a player joining the server: open rooms let in the new players and stop showing the removed ones. */
  private async refreshTeamRooms(client: Client, tour: TourConfig, bracket?: Bracket) {
    const guild = await this.guild(client, tour);
    if (!guild) return;
    const b = bracket ?? (await this.bracket(tour.tournamentId));
    await this.refreshTeamTextRooms(client, guild, tour, b);
    for (const [slotId, room] of Object.entries(this.tours.get(tour.tournamentId)!.rooms)) {
      if (room.closed) continue;
      const m = b.matches.find((x) => x.id === slotId);
      if (!m) continue;
      await this.refreshTeamVoices(client, guild, tour, slotId, m);
      const wanted = await this.roomMembers(guild, tour, m);
      if (wanted.join() === room.memberIds.join()) continue;
      const channel = await client.channels.fetch(room.channelId).catch(() => null);
      if (!channel || !("permissionOverwrites" in channel)) continue;
      const add = wanted.filter((id) => !room.memberIds.includes(id));
      const remove = room.memberIds.filter((id) => !wanted.includes(id));
      for (const id of add) await channel.permissionOverwrites.edit(id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true }, MEMBER).catch(() => null);
      for (const id of remove) await channel.permissionOverwrites.delete(id).catch(() => null);
      const voice = room.voiceChannelId ? await client.channels.fetch(room.voiceChannelId).catch(() => null) : null;
      if (voice && "permissionOverwrites" in voice) {
        for (const id of add) await voice.permissionOverwrites.edit(id, VOICE_EDIT, MEMBER).catch(() => null);
        for (const id of remove) await voice.permissionOverwrites.delete(id).catch(() => null);
      }
      this.saveRoom(tour.tournamentId, slotId, { memberIds: wanted });
      await this.refreshHeader(client, tour, b, m);
      if (add.length) await this.roomSay(client, tour, slotId, `👥 รายชื่อเปลี่ยน: ยินดีต้อนรับ ${add.map((id) => `<@${id}>`).join(" ")}`, add);
    }
  }

  /** Each team's voice room follows that team's roster. */
  private async refreshTeamVoices(client: Client, guild: Guild, tour: TourConfig, slotId: string, m: BracketMatch) {
    const room = this.tours.get(tour.tournamentId)?.rooms[slotId];
    if (!room?.teamVoice) return;
    const next = { ...room.teamVoice };
    for (const side of ["A", "B"] as const) {
      const v = room.teamVoice[side];
      const team = side === "A" ? m.teamA : m.teamB;
      if (!v || !team) continue;
      const wanted = await this.presentMembers(client, guild, tour, team);
      if (wanted.join() === v.memberIds.join()) continue;
      const channel = await client.channels.fetch(v.id).catch(() => null);
      if (!channel || !("permissionOverwrites" in channel)) continue;
      for (const id of wanted.filter((x) => !v.memberIds.includes(x))) await channel.permissionOverwrites.edit(id, VOICE_EDIT, MEMBER).catch(() => null);
      for (const id of v.memberIds.filter((x) => !wanted.includes(x))) await channel.permissionOverwrites.delete(id).catch(() => null);
      next[side] = { ...v, memberIds: wanted };
    }
    this.saveRoom(tour.tournamentId, slotId, { teamVoice: next });
  }

  private async lockRoom(client: Client, room: Room) {
    const channel = await client.channels.fetch(room.channelId).catch(() => null);
    if (channel && "permissionOverwrites" in channel) for (const id of room.memberIds) await channel.permissionOverwrites.edit(id, { SendMessages: false }, MEMBER).catch(() => null);
    const voice = room.voiceChannelId ? await client.channels.fetch(room.voiceChannelId).catch(() => null) : null;
    // A voice room keeps nothing worth reading, so a cancelled match's ones go.
    if (voice && "delete" in voice) await voice.delete().catch(() => null);
    await this.deleteChannel(client, room.teamVoice?.A?.id);
    await this.deleteChannel(client, room.teamVoice?.B?.id);
  }

  private async refreshPanel(client: Client, tour: TourConfig) {
    const b = await this.bracket(tour.tournamentId).catch(() => null);
    if (!b) return;
    const open = b.registrationOpen && b.status !== "LIVE" && b.status !== "DONE";
    const solo = await this.soloView(tour.tournamentId).catch(() => null);
    const payload =
      solo?.entryMode === "SOLO"
        ? solo.drawn
          ? { embeds: [drawnPanel(b, this.siteUrl, solo)], components: drawnButtons(tour.tournamentId, Boolean(solo.substitutesOpen), !b.rosterLocked && b.status !== "DONE"), allowedMentions: { parse: [] } }
          : { embeds: [soloPanel(b, solo, this.siteUrl)], components: soloButtons(tour.tournamentId, open && solo.registrationOpen, b.status !== "LIVE" && b.status !== "DONE"), allowedMentions: { parse: [] } }
        : { embeds: [registrationPanel(b, this.siteUrl)], components: panelButtons(tour.tournamentId, open), allowedMentions: { parse: [] } };
    if (tour.name !== b.name) this.save(tour.tournamentId, { name: b.name });
    const fresh = this.tours.get(tour.tournamentId)!;
    const old = fresh.panel ? await this.fetchMessage(client, fresh.panel.channelId, fresh.panel.messageId) : null;
    if (old) {
      await old.edit(payload).catch(() => null);
      return;
    }
    const channel = await client.channels.fetch(fresh.announceChannelId).catch(() => null);
    if (!channel?.isSendable()) return;
    const msg = await channel.send(payload);
    this.save(tour.tournamentId, { panel: { channelId: channel.id, messageId: msg.id } });
  }

  /** Ends the tournament now (unplayed matches stay unplayed), closes the rooms, and deletes them when asked. */
  private async endTour(client: Client, tour: TourConfig, clean: boolean, by: string, force = false): Promise<string | { content: string; components: ActionRowBuilder<ButtonBuilder>[] }> {
    const tid = tour.tournamentId;
    const before = await this.bracket(tid);
    if (before.status !== "LIVE" && before.status !== "DONE") return "ยังไม่ได้เริ่มแข่ง จบทัวร์ไม่ได้ (ถ้าจะยกเลิก ให้ลบทัวร์บนเว็บ)";
    let text = "ทัวร์นี้จบแล้ว";
    if (before.status === "LIVE") {
      await this.api.post(`/tournaments/${tid}/bracket/end`, {});
      const left = before.matches.filter((m) => m.status === "READY" || m.status === "PENDING").length;
      const channel = await client.channels.fetch(tour.announceChannelId).catch(() => null);
      if (channel?.isSendable()) await channel.send({ content: `🏁 ผู้จัด <@${by}> จบทัวร์ **${before.name}** แล้ว${left ? ` (ไม่ได้แข่ง ${left} แมตช์)` : ""}`, allowedMentions: { parse: [] } }).catch(() => null);
      text = `🏁 จบทัวร์ ${before.name} แล้ว`;
    }
    // Closes the open rooms and posts the final standings.
    await this.sync(client, tid);
    await this.refreshPanel(client, this.tours.get(tid)!);
    if (!clean) return `${text} ห้องแข่งยังอยู่ ลบทีหลังได้ด้วย /tour cleanup`;
    return this.keepThenClean(client, tid, text, force);
  }

  /**
   * Copies every picture in the match rooms to the website, then deletes the rooms. When a picture can't be
   * copied, nothing is deleted: the organizer is told and can delete anyway with the button.
   */
  private async keepThenClean(client: Client, tid: string, text: string, force: boolean) {
    let keptLine = "";
    if (!force) {
      const pics = await this.keepRoomPictures(client, this.tours.get(tid)!, await this.bracket(tid));
      keptLine = pics.kept ? ` เก็บรูปขึ้นเว็บเพิ่ม ${pics.kept} รูป` : "";
      if (pics.failed) {
        return {
          content: `${text}\n⚠️ เก็บรูปขึ้นเว็บไม่ได้ ${pics.failed} รูป (${pics.where.join(", ")})${keptLine ? `,${keptLine}` : ""} ห้องยังไม่ถูกลบ ลองกดจบ/ลบอีกครั้งทีหลัง หรือกดปุ่มด้านล่างเพื่อลบเลย`,
          components: forceCleanButtons(tid),
        };
      }
    }
    const n = await this.cleanup(client, this.tours.get(tid)!);
    return `${text} ลบห้องแข่งแล้ว ${n} ห้อง${keptLine}`;
  }

  /** Every picture posted in the tournament's match rooms goes onto its match on the website (once each). */
  private async keepRoomPictures(client: Client, tour: TourConfig, b: Bracket) {
    let kept = 0;
    let failed = 0;
    const where = new Set<string>();
    for (const [slotId, room] of Object.entries(tour.rooms)) {
      const m = b.matches.find((x) => x.id === slotId);
      // A match with no recorded series (not played, a walkover) has nowhere to keep pictures.
      if (!m?.matchId) continue;
      const channel = await client.channels.fetch(room.channelId).catch(() => null);
      if (!channel?.isTextBased()) continue;
      for (const img of await this.roomPictures(channel as unknown as PictureChannel)) {
        try {
          if (img.size > 8 * 1024 * 1024) throw new Error("larger than 8 MB");
          const url = await this.api.upload(await this.download(img.url), img.name, img.mediaType);
          const r = await this.api.post<{ kept: boolean }>(`/matches/${m.matchId}/pictures`, { url });
          if (r.kept) kept++;
        } catch (e) {
          failed++;
          where.add(`M${m.number}`);
          this.log(`keeping a picture of M${m.number} failed:`, e instanceof Error ? e.message : e);
        }
      }
    }
    return { kept, failed, where: [...where] };
  }

  /** The pictures posted in a room, oldest messages included (up to 2,000 messages). */
  private async roomPictures(channel: PictureChannel) {
    const out: (ReturnType<typeof imageAttachments>[number])[] = [];
    const seen = new Set<string>();
    let before: string | undefined;
    for (let page = 0; page < 20; page++) {
      const batch = await channel.messages.fetch(before ? { limit: 100, before } : { limit: 100 }).catch(() => null);
      if (!batch) break;
      const list = [...batch.values()].filter((msg) => !seen.has(msg.id));
      for (const msg of list) {
        seen.add(msg.id);
        out.push(...imageAttachments([...msg.attachments.values()].map((a) => ({ url: a.url, name: a.name, contentType: a.contentType, size: a.size }))));
      }
      if (list.length < 100) break;
      before = list.reduce((oldest, msg) => (BigInt(msg.id) < BigInt(oldest) ? msg.id : oldest), list[0].id);
    }
    return out;
  }

  /** Deletes the match rooms, and (unless keepTeams) each team's own room and role too. */
  private async cleanup(client: Client, tour: TourConfig, keepTeams = false) {
    let n = 0;
    const fresh = this.tours.get(tour.tournamentId)!;
    for (const room of Object.values(fresh.rooms)) {
      const channel = await client.channels.fetch(room.channelId).catch(() => null);
      if (channel && "delete" in channel) {
        await channel.delete().catch(() => null);
        n++;
      }
      await this.deleteChannel(client, room.voiceChannelId);
      await this.deleteChannel(client, room.teamVoice?.A?.id);
      await this.deleteChannel(client, room.teamVoice?.B?.id);
    }
    if (keepTeams) {
      // Only the team rooms are left: the categories hold just those now.
      const counts = new Map<string, number>();
      for (const v of Object.values(fresh.teamRooms ?? {})) {
        const channel = await client.channels.fetch(v.id).catch(() => null);
        const parent = channel && "parentId" in channel ? (channel as { parentId: string | null }).parentId : null;
        if (parent) counts.set(parent, (counts.get(parent) ?? 0) + 1);
      }
      // The finished-match categories are empty now.
      for (const cat of fresh.doneCategories ?? []) {
        const channel = await client.channels.fetch(cat.id).catch(() => null);
        if (channel && "children" in channel && (channel as unknown as { children: { cache: { size: number } } }).children.cache.size === 0 && "delete" in channel) await channel.delete().catch(() => null);
      }
      this.save(tour.tournamentId, { rooms: {}, doneCategories: [], categories: fresh.categories.map((c) => ({ ...c, count: counts.get(c.id) ?? 0 })) });
      this.overviews.delete(tour.tournamentId);
      return n;
    }
    for (const v of Object.values(fresh.teamRooms ?? {})) {
      await this.deleteChannel(client, v.id);
    }
    const guild = Object.keys(fresh.teamRoles ?? {}).length ? await this.guild(client, fresh) : null;
    for (const role of Object.values(fresh.teamRoles ?? {})) {
      const r = await guild?.roles.fetch(role.id).catch(() => null);
      await r?.delete().catch(() => null);
    }
    this.roleChecks.delete(tour.tournamentId);
    for (const cat of [...fresh.categories, ...(fresh.doneCategories ?? [])]) {
      const channel = await client.channels.fetch(cat.id).catch(() => null);
      // Only remove categories the bot filled and that are now empty.
      if (channel && "children" in channel && (channel as unknown as { children: { cache: { size: number } } }).children.cache.size === 0 && "delete" in channel) await channel.delete().catch(() => null);
    }
    this.save(tour.tournamentId, { rooms: {}, teamRooms: {}, teamRoles: {}, categories: [], doneCategories: [] });
    this.overviews.delete(tour.tournamentId);
    return n;
  }
}
