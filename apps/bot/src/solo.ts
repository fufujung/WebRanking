/**
 * SOLO tournaments in Discord: players sign up alone with their position and in-game rank,
 * then an organizer draws balanced teams (the API does the balancing) and confirms them.
 */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, FileUploadBuilder, LabelBuilder, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, type APIEmbed } from "discord.js";
import { coverThumbnail, fitEmbed, GREEN, GREY, isPublicUrl, RED, siteLink } from "./format.js";
import { FORMAT_NAMES, bestOfText, when } from "./tourFormat.js";
import type { Bracket } from "./types.js";

import { POSITIONS, positionLabel, type SoloPosition } from "./positions.js";
export { POSITIONS, positionLabel, type SoloPosition };

const positionShort = (p: string) => POSITIONS.find((x) => x.value === p)?.short ?? p;

export interface SoloSignup {
  playerId: string;
  name: string;
  nickname: string | null;
  uid: string | null;
  server: string | null;
  mmr: number;
  discordId: string | null;
  position: SoloPosition;
  rank: string;
  /** Plays on a drawn team of this tournament. */
  onTeam?: boolean;
  /** The screenshot of the rank the player gave with the sign-up (organizers check it). */
  rankProofUrl?: string | null;
}

export interface SoloView {
  entryMode: "TEAM" | "SOLO";
  teamSize: number;
  maxTeams?: number | null;
  ranks: { name: string; iconUrl: string | null }[];
  registrationOpen: boolean;
  drawn: boolean;
  /** Teams are drawn and the organizer takes substitutes: players not on a team can still sign up. */
  substitutesOpen?: boolean;
  signups: SoloSignup[];
  /** After the draw: everyone signed up who is not on a team. */
  substitutes?: SoloSignup[];
}

export interface SoloDraw {
  revision: string;
  teams: { players: SoloSignup[]; rankTotal: number; mmrAverage: number; positionsOk: boolean }[];
  reserves: SoloSignup[];
}

/** One of the member's characters, offered in the sign-up form. */
export interface Character {
  id: string;
  name: string;
  uid: string | null;
  server: string | null;
}

const signupLine = (s: SoloSignup, n: number) => `${n}. ${s.discordId ? `<@${s.discordId}> ` : ""}**${s.nickname || s.name}** · ${positionShort(s.position)} · ${s.rank}`;

/** The announcement while players sign up. */
export function soloPanel(b: Bracket, v: SoloView, siteUrl?: string): APIEmbed {
  const link = siteLink(siteUrl, `/tournaments/${b.tournamentId}`);
  const open = v.registrationOpen && !v.drawn && b.status !== "LIVE" && b.status !== "DONE";
  const teams = Math.min(Math.floor(v.signups.length / v.teamSize), v.maxTeams === undefined ? (b.maxTeams ?? Infinity) : (v.maxTeams ?? Infinity));
  const reserves = v.signups.length - teams * v.teamSize;
  return fitEmbed({
    title: `Solo Tournament · ${open ? "🙋 เปิดรับลงชื่อเดี่ยว" : "🔒 ปิดรับลงชื่อ"}: ${b.name}`,
    url: isPublicUrl(link) ? link : undefined,
    color: open ? RED : GREY,
    thumbnail: coverThumbnail(b.coverUrl, siteUrl),
    description: [
      `รูปแบบ: **${b.format ? FORMAT_NAMES[b.format] : "-"}** · ${bestOfText(b)}`,
      `เริ่มแข่ง: ${when(b.startDate, "F")}`,
      `สุ่มจัดทีมละ **${v.teamSize} คน** ให้แรงค์รวมแต่ละทีมใกล้กัน และทุกทีมมี Guard, Forward, Center`,
      "",
      "**วิธีลงชื่อ:** กดปุ่ม 🙋 **ลงชื่อเดี่ยว** ด้านล่าง เลือกตำแหน่งที่เล่น (All Around = ได้ทุกตำแหน่ง) และแรงค์ในเกมตอนนี้",
      "ครั้งแรกให้ใส่ชื่อตัวละคร UID และ Server ด้วย **ชื่อต้องพิมพ์ให้ตรงกับในเกมทุกตัว** (ภาษาไทยได้) บอทใช้ชื่อนี้จับคู่แต้มรายคน",
      "กดอีกครั้งเพื่อแก้ตำแหน่งหรือแรงค์ หรือกด 🚪 **ถอนชื่อ** ได้จนกว่าผู้จัดจะสุ่มทีม",
    ].join("\n"),
    fields: [
      {
        name: `ลงชื่อแล้ว (${v.signups.length} คน${teams >= 2 ? ` · ได้ ${teams} ทีม` : ""}${reserves ? ` · สำรอง ${reserves} คน` : ""})`,
        value: v.signups.map((s, i) => signupLine(s, i + 1)).join("\n") || "ยังไม่มี",
      },
    ],
  });
}

/** After the draw: the teams as saved, and whether substitutes can still sign up. */
export function drawnPanel(b: Bracket, siteUrl?: string, v?: Pick<SoloView, "substitutesOpen" | "substitutes">): APIEmbed {
  const link = siteLink(siteUrl, `/tournaments/${b.tournamentId}`);
  const subs = v?.substitutes ?? [];
  return fitEmbed({
    title: `Solo Tournament · 🎲 สุ่มทีมแล้ว: ${b.name}`,
    url: isPublicUrl(link) ? link : undefined,
    color: GREEN,
    thumbnail: coverThumbnail(b.coverUrl, siteUrl),
    description: [
      `รูปแบบ: **${b.format ? FORMAT_NAMES[b.format] : "-"}** · ${bestOfText(b)}`,
      `เริ่มแข่ง: ${when(b.startDate, "F")}`,
      ...(v?.substitutesOpen
        ? ["", `📝 **เปิดรับสมัครตัวสำรอง** (ตอนนี้ ${subs.length} คน) กดปุ่ม 🙋 **สมัครตัวสำรอง** ด้านล่าง`, "ถ้ามีคนในทีมถอนตัว ผู้จัดจะเรียกตัวสำรองเข้าทีมแทน"]
        : subs.length ? ["", `ตัวสำรอง ${subs.length} คน`] : []),
      ...(b.rosterLocked ? [] : ["", "✏️ **หัวหน้าทีม** (👑) กด **ตั้งชื่อทีม** ด้านล่างได้จนกว่าแมตช์แรกจะเริ่ม ชื่อห้องและยศในดิสคอร์ดจะเปลี่ยนตาม"]),
    ].join("\n"),
    fields: b.teams.map((t) => ({
      name: t.name,
      value: t.roster.map((r) => `${r.discordId && r.discordId === t.captainDiscordId ? "👑 " : ""}${r.discordId ? `<@${r.discordId}> ` : ""}${r.name}`).join("\n") || "-",
      inline: true,
    })),
  });
}

export function soloButtons(tid: string, open: boolean, canWithdraw = open) {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`tr:tso:${tid}`).setLabel("ลงชื่อเดี่ยว / แก้ไข").setEmoji("🙋").setStyle(ButtonStyle.Success).setDisabled(!open),
      new ButtonBuilder().setCustomId(`tr:tsx:${tid}`).setLabel("ถอนชื่อ").setEmoji("🚪").setStyle(ButtonStyle.Secondary).setDisabled(!canWithdraw),
      new ButtonBuilder().setCustomId(`tr:tdw:${tid}`).setLabel("สุ่มทีม (ผู้จัด)").setEmoji("🎲").setStyle(ButtonStyle.Primary),
    ),
  ];
}

/** A drawn team's captain names it (tr:ttn opens the form, tr:ttm saves it). */
export function teamNameButton(tid: string) {
  return new ButtonBuilder().setCustomId(`tr:ttn:${tid}`).setLabel("ตั้งชื่อทีม (หัวหน้าทีม)").setEmoji("✏️").setStyle(ButtonStyle.Primary);
}

export function teamNameModal(tid: string, current: string) {
  return new ModalBuilder()
    .setCustomId(`tr:ttm:${tid}`)
    .setTitle("ตั้งชื่อทีม")
    .addLabelComponents(
      new LabelBuilder()
        .setLabel("ชื่อทีม")
        .setDescription("ไม่เกิน 30 ตัว ห้ามซ้ำทีมอื่น เปลี่ยนได้จนกว่าแมตช์แรกจะเริ่ม")
        .setTextInputComponent(new TextInputBuilder().setCustomId("name").setStyle(TextInputStyle.Short).setRequired(true).setMinLength(1).setMaxLength(30).setPlaceholder("เช่น Blue Sharks").setValue(current.slice(0, 30))),
    );
}

export function drawnButtons(tid: string, substitutesOpen = false, canName = false) {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...(canName ? [teamNameButton(tid)] : []),
      ...(substitutesOpen
        ? [
            new ButtonBuilder().setCustomId(`tr:tso:${tid}`).setLabel("สมัครตัวสำรอง").setEmoji("🙋").setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`tr:tsx:${tid}`).setLabel("ถอนชื่อตัวสำรอง").setEmoji("🚪").setStyle(ButtonStyle.Secondary),
          ]
        : []),
      new ButtonBuilder().setCustomId(`tr:tls:${tid}`).setLabel("ดูทีมและรายชื่อ").setEmoji("👥").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`tr:tdw:${tid}`).setLabel("สุ่มทีมใหม่ (ผู้จัด)").setEmoji("🎲").setStyle(ButtonStyle.Secondary),
    ),
  ];
}

const box = (id: string, max: number, placeholder: string) => new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(max).setPlaceholder(placeholder);

/**
 * The sign-up form. A member with no character yet types name, UID and server; one with several
 * picks which one plays. Position and rank are dropdowns, filled in when changing a sign-up.
 */
export function soloModal(tid: string, v: SoloView, characters: Character[], current?: SoloSignup) {
  const single = characters.length === 1 ? characters[0] : null;
  const modal = new ModalBuilder().setCustomId(`tr:tsu:${tid}${single ? `:${single.id}` : ""}`).setTitle((current ? "แก้ไขการลงชื่อ" : single ? `ลงชื่อเดี่ยว: ${single.name}` : "ลงชื่อเดี่ยว").slice(0, 45));
  const labels: LabelBuilder[] = [];
  if (!characters.length) {
    labels.push(
      new LabelBuilder().setLabel("ชื่อตัวละคร").setDescription("พิมพ์ให้ตรงกับในเกมทุกตัว ภาษาไทยได้ บอทใช้จับคู่แต้มรายคน").setTextInputComponent(box("name", 100, "เช่น Bank")),
      new LabelBuilder().setLabel("UID").setTextInputComponent(box("uid", 40, "เช่น 812345678")),
      new LabelBuilder().setLabel("Server").setTextInputComponent(box("server", 40, "เช่น Asia")),
    );
  } else if (!single) {
    labels.push(
      new LabelBuilder().setLabel("ตัวละครที่จะลง").setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
          .setCustomId("player")
          .setRequired(true)
          .addOptions(
            characters.slice(0, 25).map((c) => ({
              label: c.name.slice(0, 100),
              value: c.id,
              default: current?.playerId === c.id,
              ...(c.uid ? { description: `UID ${c.uid}${c.server ? ` · ${c.server}` : ""}`.slice(0, 100) } : {}),
            })),
          ),
      ),
    );
  }
  if (current && characters.length) {
    // Renames the character already signed up; ignored when switching to another character.
    labels.push(
      new LabelBuilder()
        .setLabel("ชื่อในเกม")
        .setDescription("ให้ตรงกับในเกมตอนนี้ทุกตัว บอทใช้จับคู่แต้ม (UID เปลี่ยนไม่ได้ ติดต่อผู้จัด)")
        .setTextInputComponent(box("rename", 100, "ชื่อในเกมตอนนี้").setValue(current.name.slice(0, 100))),
    );
  }
  labels.push(
    new LabelBuilder().setLabel("ตำแหน่งที่เล่น").setStringSelectMenuComponent(
      new StringSelectMenuBuilder()
        .setCustomId("position")
        .setRequired(true)
        .addOptions(POSITIONS.map((p) => ({ label: p.label, value: p.value, default: current?.position === p.value }))),
    ),
    new LabelBuilder().setLabel("แรงค์ในเกมตอนนี้").setDescription("เรียงจากต่ำไปสูง").setStringSelectMenuComponent(
      new StringSelectMenuBuilder()
        .setCustomId("rank")
        .setRequired(true)
        .addOptions(v.ranks.slice(0, 25).map((r) => ({ label: r.name.slice(0, 100), value: r.name, default: current?.rank === r.name }))),
    ),
  );
  // A form holds 5 fields: a new member's (name, UID, server, position, rank) is full, so the picture comes next (rankProofModal).
  if (labels.length < 5) labels.push(rankProofLabel(Boolean(current)));
  return modal.addLabelComponents(...labels);
}

/** The rank screenshot field. Needed for a new sign-up; when changing one, only with a new rank. */
function rankProofLabel(editing: boolean) {
  return new LabelBuilder()
    .setLabel("รูปหน้าแรงค์ในเกม")
    .setDescription(editing ? "แนบใหม่เฉพาะตอนเปลี่ยนแรงค์ (ไม่เปลี่ยนก็เว้นไว้ได้)" : "แคปหน้าจอที่เห็นแรงค์ตอนนี้ ผู้จัดใช้ตรวจตอนสุ่มทีม")
    .setFileUploadComponent(new FileUploadBuilder().setCustomId("proof").setRequired(!editing).setMinValues(editing ? 0 : 1).setMaxValues(1));
}

/** The second step for a member whose first form was full: just the rank screenshot. Ids: tr:tsq:tournament:player:position#:rank#. */
export function rankProofModal(tid: string, playerId: string, position: number, rank: number) {
  return new ModalBuilder()
    .setCustomId(`tr:tsq:${tid}:${playerId}:${position}:${rank}`)
    .setTitle("แนบรูปแรงค์ (ขั้นสุดท้าย)")
    .addLabelComponents(rankProofLabel(false));
}

/** The button that opens rankProofModal. */
export function rankProofButton(tid: string, playerId: string, position: number, rank: number) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`tr:tsp:${tid}:${playerId}:${position}:${rank}`).setLabel("แนบรูปแรงค์").setEmoji("📷").setStyle(ButtonStyle.Primary),
  );
}

/** What the organizer sees (only them) after a draw: the teams, and buttons to draw again or save. */
export function drawView(tid: string, d: SoloDraw, replace = false) {
  const embed = fitEmbed({
    title: "🎲 ผลสุ่มทีม (ยังไม่บันทึก)",
    color: 0xf5b400,
    description: [
      "ทีมคละแรงค์ให้ใกล้กัน และพยายามให้ทุกทีมมี Guard, Forward, Center ครบ",
      d.reserves.length ? `ตัวสำรอง (ลงชื่อหลังสุด): ${d.reserves.map((s) => s.nickname || s.name).join(", ")}` : "",
      replace ? "⚠️ มีทีมที่สุ่มไว้แล้ว กดยืนยันจะแทนที่ทีมเดิม" : "",
    ]
      .filter(Boolean)
      .join("\n"),
    fields: d.teams.map((t, i) => ({
      name: `ทีม ${i + 1}${t.positionsOk ? "" : " ⚠️ ตำแหน่งไม่ครบ"}`,
      value: [...t.players.map((s) => `${positionShort(s.position)} · ${s.nickname || s.name} (${s.rank})`), `MMR เฉลี่ย ${t.mmrAverage}`].join("\n"),
      inline: true,
    })),
  });
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`tr:tdw:${tid}`).setLabel("สุ่มใหม่").setEmoji("🎲").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(`tr:tdc:${tid}${replace ? ":r" : ""}`)
          .setLabel(replace ? "ยืนยัน แทนที่ทีมเดิม" : "ยืนยันทีมชุดนี้")
          .setEmoji("✅")
          .setStyle(replace ? ButtonStyle.Danger : ButtonStyle.Success),
      ),
    ],
    allowedMentions: { parse: [] as never[] },
  };
}
