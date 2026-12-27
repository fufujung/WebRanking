/**
 * Teammates' Facebook in Discord (ช่องทางติดต่อเพื่อนร่วมทีม), the same as the website's /me:
 * /facebook team shows the caller's teammates in every tournament not finished yet, /facebook set saves
 * the caller's own link, /facebook hide hides it from teammates. The Facebook button in each team's private room
 * shows that tournament's team. Every answer is ephemeral (only the caller sees it), and the API checks the
 * caller is on the team, so a button pressed by someone else shows nothing.
 */
import {
  ActionRowBuilder,
  ApplicationCommandOptionType as O,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ApplicationCommandData,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
} from "discord.js";
import { thaiError, type Api } from "./api.js";
import { siteLink } from "./format.js";
import { FACEBOOK_LOGO_PNG } from "./facebookLogo.js";

export const facebookCommand: ApplicationCommandData = {
  name: "facebook",
  description: "Facebook ของเพื่อนร่วมทีม และลิงก์ Facebook ของคุณ (เห็นคนเดียว)",
  dmPermission: false,
  options: [
    { type: O.Subcommand, name: "team", description: "ดู Facebook ของเพื่อนร่วมทีมในรายการที่กำลังแข่ง" },
    {
      type: O.Subcommand,
      name: "set",
      description: "ใส่ลิงก์ Facebook ของคุณ ให้เพื่อนร่วมทีมทักได้ (เว้นว่างเพื่อลบ)",
      options: [{ type: O.String, name: "link", description: "เช่น https://www.facebook.com/ชื่อของคุณ (เว้นว่าง = ลบ)", maxLength: 300 }],
    },
    {
      type: O.Subcommand,
      name: "hide",
      description: "ซ่อนหรือแสดง Facebook ของคุณให้เพื่อนร่วมทีม",
      options: [{ type: O.Boolean, name: "hidden", description: "True = ซ่อนจากเพื่อนร่วมทีม, False = แสดง", required: true }],
    },
  ],
};

interface Contact {
  facebook: string | null;
  facebookUrl: string | null;
  hideFacebook: boolean;
  source: "own" | "reserve" | null;
  /** Only in the athlete's own contact (organizers see it too, teammates never). */
  phone?: string | null;
}
interface TeamView {
  tournament: { id: string; name: string };
  team: { id: string; name: string };
  members: { name: string; discordId: string | null; isMe: boolean; facebook: string | null; facebookUrl: string | null }[];
}

/** The bot's own Facebook emoji, once uploaded (see ensureFacebookEmoji). */
let appEmoji: { name: string; id: string } | null = null;

/**
 * The Facebook icon on buttons. Discord has no built-in Facebook emoji, so the bot uploads the logo as
 * its own application emoji when it starts (ensureFacebookEmoji). FACEBOOK_EMOJI ("<:facebook:123…>" or
 * just an id) picks another one; if neither is there the blue book 📘 stands in.
 */
export function facebookEmoji(value = process.env.FACEBOOK_EMOJI?.trim()) {
  const custom = value?.match(/^<a?:(\w{2,32}):(\d{15,25})>$/);
  if (custom) return { name: custom[1], id: custom[2] };
  if (value && /^\d{15,25}$/.test(value)) return { name: "facebook", id: value };
  return appEmoji ? { ...appEmoji } : { name: "📘" };
}

/** Uses this emoji for the Facebook buttons from now on (null goes back to 📘). */
export function useFacebookEmoji(emoji: { name: string; id: string } | null) {
  appEmoji = emoji;
}

interface EmojiStore {
  fetch(): Promise<{ values(): Iterable<{ id: string; name: string | null }> }>;
  create(options: { attachment: Buffer; name: string }): Promise<{ id: string; name: string | null }>;
}

/**
 * Finds the bot's "facebook" application emoji, uploading the logo the first time. Application emojis
 * belong to the bot and work in every server it is in. A failure only leaves 📘 on the buttons.
 */
export async function ensureFacebookEmoji(emojis: EmojiStore | undefined, log: (...a: unknown[]) => void = console.error) {
  if (!emojis || process.env.FACEBOOK_EMOJI?.trim()) return;
  try {
    const all = await emojis.fetch();
    let found = [...all.values()].find((e) => e.name === "facebook");
    if (!found) found = await emojis.create({ attachment: FACEBOOK_LOGO_PNG, name: "facebook" });
    useFacebookEmoji({ name: found.name ?? "facebook", id: found.id });
  } catch (e) {
    log("[bot] Facebook emoji upload failed, using 📘:", e instanceof Error ? e.message : e);
  }
}

/** The buttons posted in a team's private room: put in my own Facebook (first), and see my teammates'. */
export function teammatesButton(tournamentId: string) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    setFacebookButton(),
    new ButtonBuilder().setCustomId(`fb:team:${tournamentId}`).setStyle(ButtonStyle.Primary).setEmoji(facebookEmoji()).setLabel("Facebook เพื่อนร่วมทีม"),
  );
}

/** Opens the one-box form for the presser's own Facebook link; next is the button to carry on with afterwards. */
export function setFacebookButton(next?: string) {
  return new ButtonBuilder().setCustomId(next ? `fb:set:${next}` : "fb:set").setStyle(ButtonStyle.Success).setEmoji(facebookEmoji()).setLabel("ใส่ Facebook ของฉัน");
}

/** The form: one box for a Facebook profile link, filled with what the athlete has already given. */
export function facebookModal(next?: string, current?: string | null) {
  const box = new TextInputBuilder().setCustomId("facebook").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(300).setPlaceholder("https://www.facebook.com/ชื่อของคุณ");
  if (current) box.setValue(current.slice(0, 300));
  return new ModalBuilder()
    .setCustomId((next ? `fb:save:${next}` : "fb:save").slice(0, 100))
    .setTitle("ลิงก์ Facebook ของคุณ")
    .addLabelComponents(new LabelBuilder().setLabel("ลิงก์โปรไฟล์ Facebook").setDescription("เพื่อนร่วมทีมจะเห็นไว้ทักคุยกัน คนอื่นไม่เห็น").setTextInputComponent(box));
}

/**
 * The sign-up form for what is missing: the Facebook link (teammates see it) and/or the phone (only organizers).
 * Saved ones are not asked again. Shares fb:save with the Facebook-only form.
 */
export function signupContactModal(next: string | undefined, current: string | null, needFacebook: boolean, needPhone: boolean) {
  const labels: LabelBuilder[] = [];
  if (needFacebook) {
    const box = new TextInputBuilder().setCustomId("facebook").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(300).setPlaceholder("https://www.facebook.com/ชื่อของคุณ");
    if (current) box.setValue(current.slice(0, 300));
    labels.push(new LabelBuilder().setLabel("ลิงก์โปรไฟล์ Facebook").setDescription("เพื่อนร่วมทีมจะเห็นไว้ทักคุยกัน คนอื่นไม่เห็น").setTextInputComponent(box));
  }
  if (needPhone) {
    labels.push(
      new LabelBuilder()
        .setLabel("เบอร์โทรของคุณ")
        .setDescription("ผู้จัดใช้ติดต่อ เพื่อนร่วมทีมและคนอื่นไม่เห็น ใส่ครั้งเดียว")
        .setTextInputComponent(new TextInputBuilder().setCustomId("phone").setStyle(TextInputStyle.Short).setRequired(true).setMinLength(9).setMaxLength(30).setPlaceholder("เช่น 0812345678")),
    );
  }
  return new ModalBuilder()
    .setCustomId((next ? `fb:save:${next}` : "fb:save").slice(0, 100))
    .setTitle(needFacebook && needPhone ? "ช่องทางติดต่อก่อนสมัคร" : needPhone ? "เบอร์โทรของคุณ" : "ลิงก์ Facebook ของคุณ")
    .addLabelComponents(...labels);
}

/** What a sign-up button carries on with after the Facebook form, with its label. */
const NEXT_LABELS: Record<string, string> = { treg: "สมัครทีมต่อ", tso: "ลงชื่อต่อ" };

/** One link button per teammate with a Facebook link (5 to a row, at most 25): tap to open their profile. */
export function facebookButtons(teams: TeamView[]) {
  const links = teams.flatMap((t) => t.members.filter((m) => !m.isMe && m.facebookUrl).map((m) => ({ name: m.name, url: m.facebookUrl! })));
  const seen = new Set<string>();
  const unique = links.filter((l) => !seen.has(l.url) && seen.add(l.url)).slice(0, 25);
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let i = 0; i < unique.length; i += 5) {
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(unique.slice(i, i + 5).map((l) => new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(l.url).setEmoji(facebookEmoji()).setLabel(l.name.slice(0, 80)))));
  }
  return rows;
}

/** Markdown links break on ) and ], and a link must never ping: names are shown as plain text. */
const plain = (s: string) => s.replace(/[\\`*_~|[\]()<>@#]/g, "").slice(0, 80);

export function teamText(t: TeamView) {
  const lines = t.members.map((m) => {
    const who = `**${plain(m.name)}**${m.isMe ? " (คุณ)" : ""}`;
    const fb = m.facebookUrl ? `[Facebook](<${m.facebookUrl}>)` : m.facebook ? `FB: ${plain(m.facebook)}` : "ยังไม่ใส่ Facebook";
    const dc = m.discordId ? ` · <@${m.discordId}>` : "";
    return `• ${who} · ${fb}${dc}`;
  });
  return `📘 **${plain(t.team.name)}** · ${plain(t.tournament.name)}\n${lines.join("\n")}`;
}

const myText = (c: Contact) =>
  c.facebookUrl ? `Facebook ของคุณ: <${c.facebookUrl}>${c.hideFacebook ? " (ซ่อนจากเพื่อนร่วมทีม)" : ""}` : c.facebook ? `Facebook ของคุณ: ${plain(c.facebook)} (ยังไม่ใช่ลิงก์ ใช้ /facebook set ใส่ลิงก์)` : "คุณยังไม่ได้ใส่ Facebook · ใช้ /facebook set ใส่ลิงก์";

export class ContactManager {
  constructor(
    private readonly api: Api,
    private readonly siteUrl?: string,
  ) {}

  private footer() {
    const link = siteLink(this.siteUrl, "/me#contact");
    return link ? `\nแก้ไขได้ที่หน้าเว็บ ${link}` : "";
  }

  async onCommand(i: ChatInputCommandInteraction) {
    const sub = i.options.getSubcommand();
    try {
      if (sub === "team") {
        const { data } = await this.api.get<{ data: TeamView[] }>(`/members/${i.user.id}/teams`);
        const mine = await this.api.get<{ data: Contact }>(`/members/${i.user.id}/contact`);
        const body = data.length ? data.map(teamText).join("\n\n") : "คุณยังไม่ได้อยู่ในทีมของรายการที่กำลังแข่ง";
        return void (await i.reply({ ephemeral: true, content: `${body}\n\n${myText(mine.data)}${this.footer()}`.slice(0, 1990), components: facebookButtons(data), allowedMentions: { parse: [] } }));
      }
      if (sub === "set") {
        const link = i.options.getString("link")?.trim() ?? "";
        const { data } = await this.api.put<{ data: Contact }>(`/members/${i.user.id}/contact`, { facebook: link });
        const head = link ? "✅ บันทึก Facebook แล้ว เพื่อนร่วมทีมจะเห็นลิงก์นี้" : "🗑️ ลบ Facebook ของคุณแล้ว";
        return void (await i.reply({ ephemeral: true, content: `${head}\n${myText(data)}`, allowedMentions: { parse: [] } }));
      }
      if (sub === "hide") {
        const hidden = i.options.getBoolean("hidden") ?? true;
        const { data } = await this.api.put<{ data: Contact }>(`/members/${i.user.id}/contact`, { hideFacebook: hidden });
        return void (await i.reply({ ephemeral: true, content: `${hidden ? "🙈 ซ่อน Facebook จากเพื่อนร่วมทีมแล้ว (ผู้จัดยังเห็น)" : "👀 เพื่อนร่วมทีมเห็น Facebook ของคุณแล้ว"}\n${myText(data)}`, allowedMentions: { parse: [] } }));
      }
    } catch (e) {
      return void (await i.reply({ ephemeral: true, content: `❌ ${thaiError(e)}` }));
    }
  }

  /** The athlete's own saved Facebook (a link given only for the substitute list does not count yet). */
  private async ownLink(userId: string) {
    const { data } = await this.api.get<{ data: Contact }>(`/members/${userId}/contact`);
    return { saved: data.source === "own" && Boolean(data.facebookUrl), current: data.facebookUrl, phone: Boolean(data.phone) };
  }

  /**
   * Sign-ups need the athlete's own Facebook link and a phone number. Returns true when both are there; otherwise
   * opens a form for what is missing right away (next = the button to press again after it) and returns false.
   */
  async gate(i: ButtonInteraction | ChatInputCommandInteraction, next?: string) {
    try {
      const { saved, current, phone } = await this.ownLink(i.user.id);
      if (saved && phone) return true;
      await i.showModal(signupContactModal(next, current, !saved, !phone));
    } catch (e) {
      await i.reply({ ephemeral: true, content: `❌ ${thaiError(e)}` });
    }
    return false;
  }

  async onModal(i: ModalSubmitInteraction) {
    if (!i.customId.startsWith("fb:save")) return;
    const next = i.customId.slice("fb:save:".length) || undefined;
    try {
      const field = (id: string) => {
        try {
          return i.fields.getTextInputValue(id);
        } catch {
          return undefined;
        }
      };
      const facebook = field("facebook");
      const phone = field("phone");
      const { data } = await this.api.put<{ data: Contact }>(`/members/${i.user.id}/contact`, { ...(facebook !== undefined ? { facebook } : {}), ...(phone !== undefined ? { phone } : {}) });
      const action = next?.split(":")[1] ?? "";
      const label = NEXT_LABELS[action];
      const go = next && label ? [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(next).setStyle(ButtonStyle.Success).setEmoji("📝").setLabel(label))] : [];
      const after = go.length ? "\nกดปุ่มด้านล่างเพื่อสมัครต่อ" : next ? "\nสั่งคำสั่งสมัครอีกครั้งได้เลย" : "";
      const saved = [facebook !== undefined ? `✅ บันทึก Facebook แล้ว เพื่อนร่วมทีมจะเห็นลิงก์นี้\n${myText(data)}` : "", phone !== undefined ? "✅ บันทึกเบอร์โทรแล้ว (เห็นแค่ผู้จัด)" : ""].filter(Boolean).join("\n");
      await i.reply({ ephemeral: true, content: `${saved}${after}`, components: go, allowedMentions: { parse: [] } });
    } catch (e) {
      // From a sign-up, pressing it again asks for what is still missing; otherwise the Facebook form.
      const again = next && NEXT_LABELS[next.split(":")[1] ?? ""] ? new ButtonBuilder().setCustomId(next).setStyle(ButtonStyle.Success).setEmoji("📝").setLabel("ลองอีกครั้ง") : setFacebookButton(next);
      const retry = new ActionRowBuilder<ButtonBuilder>().addComponents(again);
      await i.reply({ ephemeral: true, content: `❌ ${thaiError(e)}`, components: [retry] });
    }
  }

  async onButton(i: ButtonInteraction) {
    const [, action, tid] = i.customId.split(":");
    if (action === "set") {
      const next = i.customId.slice("fb:set:".length) || undefined;
      try {
        const { current } = await this.ownLink(i.user.id);
        return void (await i.showModal(facebookModal(next, current)));
      } catch (e) {
        return void (await i.reply({ ephemeral: true, content: `❌ ${thaiError(e)}` }));
      }
    }
    if (action !== "team" || !tid) return;
    try {
      const { data } = await this.api.get<{ data: TeamView }>(`/members/${i.user.id}/tournaments/${encodeURIComponent(tid)}/team`);
      const mine = data.members.find((m) => m.isMe);
      const missing = Boolean(mine && !mine.facebook);
      const hint = missing ? "\n\nคุณยังไม่ได้ใส่ Facebook · กด ใส่ Facebook ของฉัน ให้เพื่อนทักได้" : "";
      const rows = facebookButtons([data]).slice(0, missing ? 4 : 5);
      if (missing) rows.unshift(new ActionRowBuilder<ButtonBuilder>().addComponents(setFacebookButton()));
      await i.reply({ ephemeral: true, content: `${teamText(data)}${hint}${this.footer()}`.slice(0, 1990), components: rows, allowedMentions: { parse: [] } });
    } catch (e) {
      await i.reply({ ephemeral: true, content: `❌ ${thaiError(e)}` });
    }
  }
}
