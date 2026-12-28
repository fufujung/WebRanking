/**
 * The tournament feedback form in Discord: the organizer posts a panel (/tour feedback), anyone presses
 * "ให้ฟีดแบ็ก" and answers a short form right there (who they are, stars, next season, two comments), or opens
 * the longer form on the website. Answers land in the same place as the website's.
 */
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type APIEmbed,
  type ModalSubmitInteraction,
} from "discord.js";
import { thaiError, type Api } from "./api.js";
import { fitEmbed, GREY, isPublicUrl, RED, siteLink } from "./format.js";

export interface FeedbackStatus {
  tournament: { id: string; name: string };
  open: boolean;
  closed: boolean;
  over: boolean;
  responses: number;
}

type Part = { count: number; overall: number | null; ratings: Record<string, { average: number | null; count: number }> };
export interface FeedbackReport extends FeedbackStatus {
  summary: { total: number; overall: number | null; stars: Record<string, number>; player: Part; viewer: Part; nextSeason: Record<"YES" | "MAYBE" | "NO", number>; channels: Record<string, number> };
  data: { role: "PLAYER" | "VIEWER"; overall: number; liked: string | null; improve: string | null; idea: string | null }[];
}

const PLAYER_LABELS: Record<string, string> = {
  signup: "การสมัคร",
  teamDraw: "ความแฟร์ของการสุ่มทีม",
  schedule: "วันและเวลาแข่ง",
  rooms: "ห้อง Discord และการนัดแข่ง",
  results: "การส่งผลและสถิติ",
  rules: "กติกาและการตัดสิน",
  staff: "การดูแลของทีมงาน",
};
const VIEWER_LABELS: Record<string, string> = {
  stream: "ภาพและเสียงไลฟ์",
  commentary: "การพากย์",
  followWeb: "ติดตามบนเว็บ",
  predict: "เกมทายผลและเชียร์",
  schedule: "วันและเวลาแข่ง",
};
const STAR_WORDS = ["", "แย่มาก", "พอใช้", "โอเค", "ดี", "ดีมาก"];

export const feedbackFormUrl = (siteUrl: string | undefined, tid: string) => siteLink(siteUrl, `/tournaments/${tid}/feedback`);

/** The public post with the buttons: answer here, or the full form on the website. */
export function feedbackPanel(status: FeedbackStatus, siteUrl?: string): { embeds: APIEmbed[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  const url = feedbackFormUrl(siteUrl, status.tournament.id);
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`tr:tfb:${status.tournament.id}`).setLabel("ให้ฟีดแบ็ก").setEmoji("📝").setStyle(ButtonStyle.Primary).setDisabled(!status.open),
  );
  if (isPublicUrl(url)) row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel("ตอบแบบละเอียดบนเว็บ"));
  return {
    embeds: [
      fitEmbed({
        title: `📝 ฟีดแบ็ก · ${status.tournament.name}`,
        url: isPublicUrl(url) ? url : undefined,
        color: status.open ? RED : GREY,
        description: status.open
          ? "ขอบคุณทุกคนที่มาร่วมทัวร์นี้ ทั้งนักกีฬาและคนดู 🙏\nช่วยบอกทีมงานหน่อยว่าอะไรดีแล้ว อะไรควรปรับ เพื่อซีซั่นหน้าที่ดีกว่าเดิม\n\n**กด 📝 ให้ฟีดแบ็ก** ตอบในดิสคอร์ดได้เลย (1 นาที)\nหรือ **ตอบแบบละเอียดบนเว็บ** ให้คะแนนทีละหัวข้อ (2 นาที)\n\nส่งซ้ำได้ คำตอบล่าสุดจะแทนอันเดิม"
          : "ปิดรับฟีดแบ็กแล้ว ขอบคุณทุกคนที่ช่วยตอบ",
        footer: { text: `ตอบแล้ว ${status.responses} คน` },
      }),
    ],
    components: [row],
  };
}

const select = (id: string, options: { label: string; value: string; emoji?: string }[], placeholder: string) =>
  new StringSelectMenuBuilder().setCustomId(id).setRequired(true).setMinValues(1).setMaxValues(1).setPlaceholder(placeholder).addOptions(options);
const box = (id: string, placeholder: string) =>
  new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000).setPlaceholder(placeholder);

/** The short form in Discord (a modal holds at most 5 parts). */
export function feedbackModal(tid: string) {
  return new ModalBuilder()
    .setCustomId(`tr:tfm:${tid}`)
    .setTitle("ฟีดแบ็กทัวร์นาเมนต์")
    .addLabelComponents(
      new LabelBuilder().setLabel("คุณเป็น").setStringSelectMenuComponent(select("role", [{ label: "นักกีฬา (ลงแข่ง)", value: "PLAYER", emoji: "🏀" }, { label: "คนดู / แฟน", value: "VIEWER", emoji: "📺" }], "เลือก")),
      new LabelBuilder()
        .setLabel("ภาพรวมของทัวร์นี้")
        .setStringSelectMenuComponent(select("overall", [5, 4, 3, 2, 1].map((n) => ({ label: `${"★".repeat(n)}${"☆".repeat(5 - n)} ${STAR_WORDS[n]}`, value: String(n) })), "ให้คะแนน 1–5 ดาว")),
      new LabelBuilder()
        .setLabel("ซีซั่นหน้าจะมาอีกไหม (แข่งหรือดู)")
        .setStringSelectMenuComponent(select("next", [{ label: "มาแน่นอน", value: "YES", emoji: "🔥" }, { label: "อาจจะ", value: "MAYBE", emoji: "🤔" }, { label: "ไม่มา", value: "NO", emoji: "👋" }], "เลือก")),
      new LabelBuilder().setLabel("ชอบอะไรในทัวร์นี้ (ไม่บังคับ)").setTextInputComponent(box("liked", "เช่น สุ่มทีมสนุก ไลฟ์มันส์")),
      new LabelBuilder().setLabel("อยากให้ปรับปรุงอะไร (ไม่บังคับ)").setDescription("รวมไอเดียสำหรับซีซั่นหน้าได้เลย").setTextInputComponent(box("improve", "เช่น เวลาแข่ง การนัดห้อง ของรางวัล")),
    );
}

/** Saves the short form for the member who sent it. */
export async function submitFeedbackModal(api: Api, i: ModalSubmitInteraction, tid: string, siteUrl?: string) {
  const pick = (id: string) => {
    try {
      return i.fields.getStringSelectValues(id)[0] ?? null;
    } catch {
      return null;
    }
  };
  const text = (id: string) => {
    try {
      return i.fields.getTextInputValue(id).trim() || null;
    } catch {
      return null;
    }
  };
  await i.deferReply({ ephemeral: true });
  try {
    const out = await api.post<{ updated: boolean }>(`/tournaments/${tid}/feedback`, {
      role: pick("role"),
      overall: Number(pick("overall")),
      nextSeason: pick("next"),
      liked: text("liked"),
      improve: text("improve"),
      discordId: i.user.id,
      discordName: (i.user.globalName || i.user.username || "").slice(0, 60) || null,
      source: "DISCORD",
    });
    const url = feedbackFormUrl(siteUrl, tid);
    const more = isPublicUrl(url) ? `\nอยากให้คะแนนละเอียดทีละหัวข้อ: ${url}` : "";
    await i.editReply(`${out.updated ? "✅ อัปเดตคำตอบแล้ว" : "✅ ส่งแล้ว"} ขอบคุณสำหรับฟีดแบ็ก! ทีมงานจะเอาไปปรับปรุงซีซั่นหน้า 🙏${more}`);
  } catch (e) {
    await i.editReply(`❌ ${thaiError(e)}`);
  }
}

const n2 = (n: number | null) => (n === null ? "–" : n.toFixed(2));

/** The organizer's summary (shown only to them). */
export function feedbackSummaryEmbed(r: FeedbackReport, siteUrl?: string): APIEmbed {
  const s = r.summary;
  const lines = (labels: Record<string, string>, part: Part) =>
    Object.entries(labels)
      .map(([k, label]) => `${label}: **${n2(part.ratings[k]?.average ?? null)}** (${part.ratings[k]?.count ?? 0})`)
      .join("\n");
  const comments = r.data
    .filter((x) => x.improve || x.idea)
    .slice(0, 5)
    .map((x) => `• ${x.role === "PLAYER" ? "🏀" : "📺"} ${(x.improve || x.idea || "").replace(/\s+/g, " ").slice(0, 150)}`)
    .join("\n");
  const admin = siteLink(siteUrl, `/admin/tournaments/${r.tournament.id}#feedback`);
  return fitEmbed({
    title: `📊 สรุปฟีดแบ็ก · ${r.tournament.name}`,
    color: RED,
    description: `${r.open ? "🟢 เปิดรับอยู่" : "🔴 ปิดรับแล้ว"} · ตอบแล้ว **${s.total}** คน · ภาพรวม **${n2(s.overall)}**/5\nซีซั่นหน้า: มาแน่นอน ${s.nextSeason.YES} · อาจจะ ${s.nextSeason.MAYBE} · ไม่ ${s.nextSeason.NO}${admin ? `\nดูทั้งหมด: ${admin}` : ""}`,
    fields: [
      ...(s.player.count ? [{ name: `🏀 นักกีฬา ${s.player.count} คน · ภาพรวม ${n2(s.player.overall)}`, value: lines(PLAYER_LABELS, s.player) }] : []),
      ...(s.viewer.count ? [{ name: `📺 คนดู ${s.viewer.count} คน · ภาพรวม ${n2(s.viewer.overall)}`, value: lines(VIEWER_LABELS, s.viewer) }] : []),
      ...(comments ? [{ name: "ข้อเสนอแนะล่าสุด", value: comments }] : []),
    ],
  });
}
