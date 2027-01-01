/**
 * The production checklist in Discord (/tour checklist): the organizer sees which posts, artworks and live scenes
 * of the tournament are done, with their Google Drive links, and ticks them from a menu. Same list as the
 * website's "เช็กลิสต์งาน" tab. Only organizers see it (the reply is private).
 */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder, type APIEmbedField } from "discord.js";

export type ProductionStage = "PREP" | "SIGNUP" | "BRACKET" | "MATCHDAY" | "RESULTS";
export type ProductionKind = "POST" | "ARTWORK" | "SCENE" | "OTHER";

export interface ProductionItem {
  id: string;
  stage: ProductionStage;
  kind: ProductionKind;
  title: string;
  note: string | null;
  driveUrl: string | null;
  done: boolean;
  doneBy: string | null;
}

export interface ProductionView {
  tournament: { id: string; name: string };
  created: boolean;
  driveUrl: string | null;
  summary: { total: number; done: number; stages: { stage: ProductionStage; total: number; done: number }[]; kinds: { kind: ProductionKind; total: number }[] };
  items: ProductionItem[];
}

export const STAGES: { key: ProductionStage; label: string }[] = [
  { key: "PREP", label: "เตรียมงาน" },
  { key: "SIGNUP", label: "เปิดรับสมัคร" },
  { key: "BRACKET", label: "ประกาศสาย" },
  { key: "MATCHDAY", label: "วันแข่ง · ไลฟ์" },
  { key: "RESULTS", label: "สรุปผล" },
];
const KIND_ICON: Record<ProductionKind, string> = { POST: "📣", ARTWORK: "🎨", SCENE: "🎬", OTHER: "📌" };
const KIND_LABEL: Record<ProductionKind, string> = { POST: "โพสต์", ARTWORK: "อาร์ตเวิร์ก", SCENE: "ซีน", OTHER: "อื่นๆ" };

/** "all" or a stage key, as kept in the menus' ids. */
export type StageFilter = ProductionStage | "all";
export const stageFilter = (v: string | null | undefined): StageFilter => (STAGES.some((s) => s.key === v) ? (v as ProductionStage) : "all");

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** Square brackets and parentheses would break a Discord link. */
const linkText = (s: string) => s.replace(/[[\]()]/g, " ");

function bar(done: number, total: number) {
  const cells = 10;
  const full = total ? Math.round((done / total) * cells) : 0;
  return `${"🟥".repeat(full)}${"⬛".repeat(cells - full)}`;
}

function line(x: ProductionItem) {
  const name = x.driveUrl ? `[${linkText(x.title)}](${x.driveUrl})` : x.title;
  return `${x.done ? "✅" : "⬜"} ${KIND_ICON[x.kind]} ${name}${x.driveUrl ? "" : " · _ยังไม่มีลิงก์_"}`;
}

export function productionEmbed(v: ProductionView, filter: StageFilter) {
  const s = v.summary;
  const embed = new EmbedBuilder().setColor(0xd9121f).setTitle(clip(`📋 เช็กลิสต์งานผลิต · ${v.tournament.name}`, 256));
  if (!v.created) {
    return embed.setDescription("ยังไม่มีเช็กลิสต์ของทัวร์นี้ กดปุ่ม **สร้างเช็กลิสต์จากเทมเพลต** ด้านล่าง (แก้เทมเพลตได้ที่หลังบ้าน เมนู เทมเพลตงานผลิต)");
  }
  const kinds = s.kinds.filter((k) => k.total).map((k) => `${KIND_ICON[k.kind]} ${KIND_LABEL[k.kind]} ${k.total}`).join(" · ");
  embed.setDescription(
    [
      `${bar(s.done, s.total)} ทำแล้ว **${s.done}/${s.total}**`,
      kinds,
      v.driveUrl ? `📁 [โฟลเดอร์ Google Drive ของทัวร์](${v.driveUrl})` : "📁 ยังไม่ได้ใส่ลิงก์โฟลเดอร์ Google Drive (ใส่ได้ที่หลังบ้าน แท็บ เช็กลิสต์งาน)",
    ]
      .filter(Boolean)
      .join("\n"),
  );
  const fields: APIEmbedField[] = [];
  for (const st of STAGES) {
    if (filter !== "all" && filter !== st.key) continue;
    const list = v.items.filter((x) => x.stage === st.key);
    const count = s.stages.find((x) => x.stage === st.key);
    let value = "";
    for (const [n, x] of list.entries()) {
      const next = `${value}${line(x)}\n`;
      if (next.length > 1000) {
        value += `…และอีก ${list.length - n} งาน`;
        break;
      }
      value = next;
    }
    fields.push({ name: `${st.label} (${count?.done ?? 0}/${count?.total ?? 0})`, value: value.trim() || "_ไม่มีงานในช่วงนี้_" });
  }
  embed.addFields(fields.slice(0, 25));
  return embed.setFooter({ text: "เลือกงานจากเมนูด้านล่างเพื่อติ๊ก / เอาติ๊กออก · ใส่ลิงก์ไฟล์ได้ที่หลังบ้าน" });
}

/** Up to 25 items for the tick menu: the chosen stage, else what is still to do first. */
function menuItems(v: ProductionView, filter: StageFilter) {
  const list = v.items.filter((x) => filter === "all" || x.stage === filter);
  return [...list.filter((x) => !x.done), ...list.filter((x) => x.done)].slice(0, 25);
}

export function productionComponents(v: ProductionView, filter: StageFilter) {
  const tid = v.tournament.id;
  if (!v.created) {
    return [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`tr:tpa:${tid}`).setLabel("สร้างเช็กลิสต์จากเทมเพลต").setEmoji("📋").setStyle(ButtonStyle.Primary))];
  }
  const rows: ActionRowBuilder<StringSelectMenuBuilder>[] = [
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`tr:tps:${tid}`)
        .setPlaceholder("ดูช่วงของทัวร์")
        .addOptions(
          { label: "ทุกช่วง", value: "all", default: filter === "all" },
          ...STAGES.map((st) => {
            const c = v.summary.stages.find((x) => x.stage === st.key);
            return { label: `${st.label} (${c?.done ?? 0}/${c?.total ?? 0})`, value: st.key, default: filter === st.key };
          }),
        ),
    ),
  ];
  const items = menuItems(v, filter);
  if (items.length) {
    rows.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`tr:tpt:${tid}:${filter}`)
          .setPlaceholder("ติ๊กว่าเสร็จ / เอาติ๊กออก (เลือกได้หลายงาน)")
          .setMinValues(1)
          .setMaxValues(items.length)
          .addOptions(
            items.map((x) => ({
              label: clip(`${x.done ? "✅" : "⬜"} ${x.title}`, 100),
              value: x.id,
              description: clip(`${KIND_LABEL[x.kind]} · ${STAGES.find((s) => s.key === x.stage)?.label ?? ""}${x.done && x.doneBy ? ` · ติ๊กโดย ${x.doneBy}` : ""}`, 100),
            })),
          ),
      ),
    );
  }
  return rows;
}

export const productionMessage = (v: ProductionView, filter: StageFilter) => ({ embeds: [productionEmbed(v, filter)], components: productionComponents(v, filter) });
