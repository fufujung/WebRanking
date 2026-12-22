/**
 * The prediction game in Discord. Each open match (and the champion pick) gets a card in the announcement
 * channel with a button per team; pressing one asks how many coins. Cards update with the split of coins
 * and close with the result. /coins gives the daily coins, /predict shows the leaderboards and your own
 * picks and prizes, and winners of prizes get a DM with their code.
 *
 * Coins are free and worth nothing: they cannot be bought, sold or cashed out.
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
  type APIEmbed,
  type ApplicationCommandData,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type ModalSubmitInteraction,
} from "discord.js";
import path from "node:path";
import { thaiError, type Api } from "./api.js";
import { fitEmbed, GREY, isPublicUrl, RED, siteLink } from "./format.js";
import { JsonStore } from "./store.js";

export const coinsCommand: ApplicationCommandData = {
  name: "coins",
  description: "รับเหรียญทายผลประจำวัน และดูเหรียญของคุณ",
  dmPermission: false,
};

export const predictCommand: ApplicationCommandData = {
  name: "predict",
  description: "ทายผล: อันดับคนทาย คำทายและรางวัลของคุณ",
  dmPermission: false,
  options: [
    {
      type: O.Subcommand,
      name: "board",
      description: "อันดับคนทาย",
      options: [
        {
          type: O.String,
          name: "tournament",
          description: "รายการ (ไม่ใส่ = เหรียญมากที่สุดรวมทุกรายการ)",
          autocomplete: true,
        },
      ],
    },
    { type: O.Subcommand, name: "me", description: "คำทายและรางวัลของคุณ" },
    { type: O.Subcommand, name: "open", description: "คู่ที่เปิดให้ทายตอนนี้" },
    {
      type: O.Subcommand,
      name: "close",
      description: "ผู้จัด: ปิดรับทายทุกคู่ของรายการ",
      options: [
        {
          type: O.String,
          name: "tournament",
          description: "รายการ",
          required: true,
          autocomplete: true,
        },
      ],
    },
    {
      type: O.Subcommand,
      name: "reopen",
      description: "ผู้จัด: เปิดรับทายทุกคู่ที่ปิดไว้อีกครั้ง",
      options: [
        {
          type: O.String,
          name: "tournament",
          description: "รายการ",
          required: true,
          autocomplete: true,
        },
      ],
    },
    {
      type: O.Subcommand,
      name: "match",
      description: "ผู้จัด: เปิดทายคู่ในสายแข่ง หรือทายแชมป์ (ระบบไม่เปิดให้เอง)",
      options: [
        {
          type: O.String,
          name: "tournament",
          description: "รายการ",
          required: true,
          autocomplete: true,
        },
        {
          type: O.String,
          name: "match",
          description: "คู่ที่จะเปิดทาย",
          required: true,
          autocomplete: true,
        },
      ],
    },
    {
      type: O.Subcommand,
      name: "pair",
      description: "ผู้จัด: สร้างคู่ให้ทายเอง (ทีม A vs ทีม B) เปิดให้ทายทันที",
      options: [
        {
          type: O.String,
          name: "tournament",
          description: "รายการ",
          required: true,
          autocomplete: true,
        },
        {
          type: O.String,
          name: "a",
          description: "ทีม A",
          required: true,
          autocomplete: true,
        },
        {
          type: O.String,
          name: "b",
          description: "ทีม B",
          required: true,
          autocomplete: true,
        },
        {
          type: O.String,
          name: "name",
          description: "ชื่อคู่ เช่น รอบชิง (ไม่ใส่ก็ได้)",
          maxLength: 60,
        },
        {
          type: O.Integer,
          name: "bestof",
          description: "รูปแบบ: BO3/BO5 ทายรายรอบได้ด้วย (ไม่ใส่ = แมตช์เดียว)",
          choices: [
            { name: "แมตช์เดียว", value: 1 },
            { name: "BO3 (3 รอบ)", value: 3 },
            { name: "BO5 (5 รอบ)", value: 5 },
            { name: "BO7 (7 รอบ)", value: 7 },
          ],
        },
      ],
    },
  ],
};

interface Team {
  id: string;
  name: string;
  tag: string | null;
}
export interface MarketView {
  id: string;
  /** CUSTOM: a pair the organizer set up by hand. */
  kind: "MATCH" | "GAME" | "CHAMPION" | "CUSTOM";
  key: string;
  /** "ใครจะเป็นแชมป์", "คู่ที่ 3", or a hand-made pair's name. */
  title?: string;
  game: number | null;
  match: string | null;
  /** A hand-made pair played over rounds (BO3/BO5): its rounds are GAME markets with match = its key. */
  bestOf?: number | null;
  number: number | null;
  status: "OPEN" | "CLOSED" | "SETTLED" | "REFUNDED";
  open: boolean;
  locksAt: string | null;
  winnerTeamId: string | null;
  score: { a: number | null; b: number | null } | null;
  pool: number;
  people: number;
  options: { team: Team; coins: number; people: number; percent: number }[];
  topWinners: { name: string; won: number }[];
}
interface PredictTournament {
  id: string;
  name: string;
  bracketStatus: string;
  open: number;
}
interface Leader {
  rank: number;
  discordId: string;
  name: string;
  coins: number;
  net: number | null;
  correct: number | null;
  picks: number | null;
}
interface WalletView {
  coins: number;
  streak: number;
  dailyClaimed: boolean;
  nextDaily: number;
  welcome: number;
  bets: {
    teamName: string;
    amount: number;
    payout: number | null;
    market: {
      id: string;
      kind: string;
      key: string;
      label: string;
      status: string;
      tournament: { name: string };
    };
  }[];
  rewards: {
    title: string;
    code: string | null;
    status: string;
    place: number | null;
  }[];
}
interface PendingReward {
  id: string;
  discordId: string;
  title: string;
  kind: "CODE" | "ITEM";
  place: number | null;
  note: string | null;
  code: string | null;
  codeLabel: string | null;
  tournamentName: string | null;
}

/** A card the bot posted, so it can be updated and closed later. */
interface Card {
  channelId: string;
  messageId: string;
  tournamentId: string;
  marketId: string;
  /** What the card showed last time, to edit only when something changed. */
  shown: string;
  done: boolean;
  createdAt: number;
}

const bkkTime = (d: string) =>
  new Intl.DateTimeFormat("th-TH", {
    timeZone: "Asia/Bangkok",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(d));
const title = (t: { name: string }, m: MarketView) =>
  m.kind === "CHAMPION"
    ? ` ทายแชมป์ · ${t.name}`
    : m.kind === "CUSTOM"
      ? ` ทายผล ${m.title ?? "คู่พิเศษ"} · ${t.name}`
      : ` ทายผลคู่ที่ ${m.number ?? m.key} · ${t.name}`;
const bar = (percent: number) =>
  "▰".repeat(Math.round(percent / 10)) +
  "▱".repeat(10 - Math.round(percent / 10));

/** The card: teams with how the coins are split, and the result once there is one. */
export function marketEmbed(
  t: { id: string; name: string },
  m: MarketView,
  siteUrl?: string,
  /** A pair played over rounds: "A 2 – 1 B". */
  score = "",
): APIEmbed {
  const link = siteLink(siteUrl, `/predict?t=${t.id}`);
  const done = m.status === "SETTLED" || m.status === "REFUNDED";
  const winner = m.options.find((o) => o.team.id === m.winnerTeamId)?.team.name;
  const state =
    m.status === "SETTLED"
      ? `🏁 ผล: **${winner ?? "-"}** ชนะ${m.score && m.kind === "MATCH" ? ` (${m.score.a ?? "-"}:${m.score.b ?? "-"})` : ""} คนทายถูกแบ่งเหรียญกันแล้ว`
      : m.status === "REFUNDED"
        ? "↩️ คืนเหรียญทุกคนแล้ว (ชนะบาย/ไม่มีการแข่ง หรือไม่มีใครทายถูก)"
        : m.open
          ? `⏳ ทายได้ถึง ${m.locksAt ? `${bkkTime(m.locksAt)} น.` : "ผู้จัดปิดรับ (ก่อนเริ่มแข่ง)"} · กดปุ่มทีมแล้วใส่จำนวนเหรียญ`
          : "🔒 ปิดทายแล้ว รอผล";
  return fitEmbed({
    title: title(t, m),
    url: isPublicUrl(link) ? link : undefined,
    color: done ? GREY : RED,
    description: [
      ...m.options.map(
        (o) =>
          `${o.team.id === m.winnerTeamId ? "✅" : "•"} **${o.team.name}**\n\`${bar(o.percent)}\` ${o.percent}% · ${o.coins} เหรียญ · ${o.people} คน${o.coins > 0 && !done ? ` · ผลตอบแทน x${(Math.floor((m.pool / o.coins) * 100) / 100).toFixed(m.pool / o.coins >= 10 ? 1 : 2)}` : ""}`,
      ),
      "",
      m.bestOf ? `🎯 BO${m.bestOf} ทายรายรอบได้ (กดปุ่มทายรายรอบ)${score ? ` · สกอร์ **${score}**` : ""}` : "",
      `รวม ${m.pool} เหรียญ จาก ${m.people} คน`,
      state,
      m.topWinners.length
        ? `ได้มากสุด: ${m.topWinners.map((w) => `${w.name} +${w.won}`).join(", ")}`
        : "",
    ]
      .filter((x) => x !== undefined)
      .join("\n")
      .trim(),
    footer: {
      text: "เหรียญฟรี ไม่มีมูลค่าเป็นเงิน · รับวันละครั้งด้วย /coins",
    },
  });
}

/**
 * One button per team (Discord allows five in a row), plus "my pick", for a series "per game", and the
 * organizers' close button. A closed card keeps only the organizers' buttons: open again and, for a pair
 * set up by hand, who won.
 */
export function marketButtons(
  m: MarketView,
  games?: { tournamentId: string; count: number },
  tournamentId = games?.tournamentId ?? "",
) {
  const done = m.status === "SETTLED" || m.status === "REFUNDED";
  if (done) return [];
  if (!m.open) {
    if (m.status !== "CLOSED" && m.kind !== "CUSTOM") return [];
    return [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        ...(m.status === "CLOSED"
          ? [
              new ButtonBuilder()
                .setCustomId(`pk:reopen:${m.id}:${tournamentId}`)
                .setLabel("เปิดรับทายอีกครั้ง (ผู้จัด)")
                .setEmoji("🔓")
                .setStyle(ButtonStyle.Secondary),
            ]
          : []),
        ...(m.kind === "CUSTOM"
          ? [
              ...m.options
                .slice(0, 2)
                .map((o) =>
                  new ButtonBuilder()
                    .setCustomId(`pk:win:${m.id}:${o.team.id}:${tournamentId}`)
                    .setLabel(`${o.team.name} ชนะ (ผู้จัด)`.slice(0, 80))
                    .setEmoji("🏁")
                    .setStyle(ButtonStyle.Success),
                ),
              new ButtonBuilder()
                .setCustomId(`pk:void:${m.id}:${tournamentId}`)
                .setLabel("ยกเลิก คืนเหรียญ (ผู้จัด)")
                .setEmoji("↩️")
                .setStyle(ButtonStyle.Secondary),
              ...(m.bestOf ? [roundsButton(m, tournamentId)] : []),
            ]
          : []),
      ),
    ];
  }
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  const teams = m.options.slice(0, 20);
  for (let i = 0; i < teams.length; i += 5) {
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        teams
          .slice(i, i + 5)
          .map((o) =>
            new ButtonBuilder()
              .setCustomId(`pk:bet:${m.id}:${o.team.id}`)
              .setLabel(o.team.name.slice(0, 80))
              .setStyle(ButtonStyle.Primary),
          ),
      ),
    );
  }
  rows.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`pk:mine:${m.id}`)
        .setLabel("คำทายของฉัน")
        .setEmoji("🧾")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`pk:cancel:${m.id}`)
        .setLabel("ยกเลิกคำทาย")
        .setStyle(ButtonStyle.Secondary),
      ...(m.kind === "CUSTOM" && m.bestOf ? [roundsButton(m, tournamentId)] : []),
      ...(games?.count && m.kind === "MATCH"
        ? [
            new ButtonBuilder()
              .setCustomId(`pk:games:${games.tournamentId}:${m.key}`)
              .setLabel(`ทายรายเกม (BO${games.count})`)
              .setEmoji("🎯")
              .setStyle(ButtonStyle.Success),
          ]
        : []),
      new ButtonBuilder()
        .setCustomId(`pk:close:${m.id}:${tournamentId}`)
        .setLabel("ปิดรับทาย (ผู้จัด)")
        .setEmoji("🔒")
        .setStyle(ButtonStyle.Danger),
    ),
  );
  return rows;
}

/** A hand-made pair's rounds, by the pair's id (its key has ":" in it, which customIds split on). */
const roundsButton = (m: MarketView, tournamentId: string) =>
  new ButtonBuilder()
    .setCustomId(`pk:rounds:${tournamentId}:${m.id}`)
    .setLabel(`ทายรายรอบ (BO${m.bestOf})`)
    .setEmoji("🎯")
    .setStyle(ButtonStyle.Success);

/** "A 2 – 1 B": rounds won so far. */
export function roundScore(pair: MarketView, rounds: MarketView[]) {
  const [a, b] = pair.options.map((o) => o.team);
  if (!a || !b || !rounds.length) return "";
  const wins = (id: string) => rounds.filter((r) => r.winnerTeamId === id).length;
  return `${a.name} ${wins(a.id)} – ${wins(b.id)} ${b.name}`;
}

/** The games of a series that are still open for this match card, so its "per game" button knows how many there are. */
const gamesOf = (markets: MarketView[], m: MarketView) =>
  markets.filter((g) => g.kind === "GAME" && g.match === m.key && g.open);

/** Per-game picks of one series: a line per game with the split and the member's pick, and a button per team. */
export function gamesReply(
  games: (MarketView & { mine?: { teamId: string; amount: number } | null })[],
  rounds?: { score: string },
) {
  const word = rounds ? "รอบ" : "เกม";
  const name = (g: MarketView, id: string) =>
    g.options.find((o) => o.team.id === id)?.team.name ?? "ทีม";
  const lines = games.map(
    (g) =>
      `**${word} ${g.game}** · ${g.options.map((o) => `${o.team.name} ${o.percent}%`).join(" / ")} · ${g.pool} เหรียญ${g.mine ? ` · คุณทาย ${name(g, g.mine.teamId)} ${g.mine.amount}` : ""}${g.open ? "" : g.status === "SETTLED" || (g.status === "REFUNDED" && g.winnerTeamId) ? ` · ✅ ${name(g, g.winnerTeamId ?? "")} ชนะ` : g.status === "REFUNDED" ? " · ยกเลิก" : " · ปิดอยู่"}`,
  );
  const open = games.filter((g) => g.open);
  const perRow = open.length > 5 ? 2 : 1;
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let i = 0; i < open.length && rows.length < 5; i += perRow) {
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        open.slice(i, i + perRow).flatMap((g) =>
          g.options.slice(0, 2).map((o) =>
            new ButtonBuilder()
              .setCustomId(`pk:bet:${g.id}:${o.team.id}`)
              .setLabel(`${word} ${g.game} · ${o.team.name}`.slice(0, 80))
              .setStyle(
                g.mine?.teamId === o.team.id
                  ? ButtonStyle.Success
                  : ButtonStyle.Primary,
              ),
          ),
        ),
      ),
    );
  }
  return {
    content: [
      rounds
        ? `🎯 ทายรายรอบ: เปิดให้ทายทีละรอบ กดทีมที่คิดว่าชนะรอบนั้น แต่ละรอบแบ่งเหรียญแยกกัน รอบที่ไม่ได้แข่ง (เช่นจบ 3-0) คืนเหรียญ${rounds.score ? `\nสกอร์ตอนนี้: **${rounds.score}**` : ""}`
        : `🎯 ทายรายเกม: กดทีมที่คิดว่าชนะเกมนั้น แต่ละเกมแบ่งเหรียญแยกกัน เกมที่ไม่ได้แข่ง (เช่นจบ 3-0) คืนเหรียญ`,
      ...lines,
    ].join("\n"),
    components: rows,
  };
}

/** Organizers: the result of the round being played (who won, or call it off), and closing it once it starts. */
export function roundAdmin(rounds: MarketView[], tournamentId: string) {
  const now = rounds.find((r) => r.status !== "SETTLED" && r.status !== "REFUNDED");
  if (!now) return [];
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...now.options.slice(0, 2).map((o) =>
        new ButtonBuilder()
          .setCustomId(`pk:win:${now.id}:${o.team.id}:${tournamentId}`)
          .setLabel(`รอบ ${now.game}: ${o.team.name} ชนะ (ผู้จัด)`.slice(0, 80))
          .setEmoji("🏁")
          .setStyle(ButtonStyle.Success),
      ),
      new ButtonBuilder()
        .setCustomId(`pk:${now.status === "OPEN" ? "close" : "reopen"}:${now.id}:${tournamentId}`)
        .setLabel(now.status === "OPEN" ? `ปิดรับรอบ ${now.game} (ผู้จัด)` : `เปิดรับรอบ ${now.game} (ผู้จัด)`)
        .setEmoji(now.status === "OPEN" ? "🔒" : "🔓")
        .setStyle(now.status === "OPEN" ? ButtonStyle.Danger : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`pk:void:${now.id}:${tournamentId}`)
        .setLabel(`ยกเลิกรอบ ${now.game} (ผู้จัด)`)
        .setEmoji("↩️")
        .setStyle(ButtonStyle.Secondary),
    ),
  ];
}

export function amountModal(
  marketId: string,
  teamId: string,
  teamName: string,
  coins?: number,
) {
  return new ModalBuilder()
    .setCustomId(`pk:amt:${marketId}:${teamId}`)
    .setTitle(`ทาย ${teamName}`.slice(0, 45))
    .addLabelComponents(
      new LabelBuilder()
        .setLabel("ลงกี่เหรียญ")
        .setDescription(
          coins !== undefined
            ? `คุณมี ${coins} เหรียญ (ทายใหม่จะคืนเหรียญที่ลงไว้เดิมก่อน)`
            : "ใส่ตัวเลข",
        )
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId("amount")
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(7)
            .setPlaceholder("เช่น 20"),
        ),
    );
}

export function rewardDm(r: PendingReward, siteUrl?: string) {
  const me = siteLink(siteUrl, "/me#rewards");
  return [
    `🎁 ยินดีด้วย! คุณได้รางวัล **${r.title}**${r.place ? ` (อันดับ ${r.place} คนทาย${r.tournamentName ? ` ${r.tournamentName}` : ""})` : ""}`,
    r.code
      ? `โค้ด${r.codeLabel ? ` ${r.codeLabel}` : ""}: \`${r.code}\`\nใช้ได้ครั้งเดียวที่ร้าน Overtimeboosboos อย่าส่งต่อให้คนอื่น`
      : "ผู้จัดจะติดต่อทาง DM เพื่อส่งของรางวัล",
    r.note ? `หมายเหตุ: ${r.note}` : "",
    isPublicUrl(me) ? `ดูรางวัลทั้งหมด: ${me}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Under a prize DM: the winner says the prize arrived (the API checks the prize is theirs). */
export function receivedButton(rewardId: string) {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`pk:got:${rewardId}`)
        .setLabel("ได้รับรางวัลแล้ว")
        .setEmoji("✅")
        .setStyle(ButtonStyle.Success),
    ),
  ];
}

type Profile = {
  id: string;
  username: string;
  globalName?: string | null;
  displayAvatarURL?: () => string;
};
const profile = (u: Profile) => ({
  name: (u.globalName || u.username || "ผู้เล่น").slice(0, 100),
  ...(u.displayAvatarURL ? { avatarUrl: u.displayAvatarURL() } : {}),
});

export class PredictManager {
  readonly cards: JsonStore<Card>;
  private syncing: Promise<void> = Promise.resolve();
  constructor(
    private opts: {
      api: Api;
      dataDir: string;
      siteUrl?: string;
      log: (...args: unknown[]) => void;
      /** Where a tournament's cards go: its own announcement channel, else every server's. */
      channelsFor: (tournamentId: string) => string[];
      /** May this person close, open and settle the tournament's predictions (its organizers, server admins)? */
      canManage?: (
        tournamentId: string,
        userId: string,
        info: { roleIds: string[]; manageGuild: boolean },
      ) => boolean;
    },
  ) {
    this.cards = new JsonStore(path.join(opts.dataDir, "predict-cards.json"));
    this.cards.prune(
      (c) => !c.done || Date.now() - c.createdAt < 30 * 86400_000,
    );
  }

  private get api() {
    return this.opts.api;
  }

  /**
   * Posts cards for newly open markets, updates the others, and DMs prize winners. One round at a time:
   * the timer, the website watcher and buttons all call this, and two rounds at once posted cards and
   * sent prize codes twice.
   */
  sync(client: Client) {
    const run = this.syncing.then(() => this.syncOnce(client));
    this.syncing = run.catch(() => undefined);
    return run;
  }

  private async syncOnce(client: Client) {
    const { data } = await this.api.get<{ data: PredictTournament[] }>(
      "/predict/tournaments",
    );
    for (const t of data) {
      const channels = this.opts.channelsFor(t.id);
      if (!channels.length) continue;
      const tracked = this.cards
        .entries()
        .some(([, c]) => c.tournamentId === t.id && !c.done);
      if (!t.open && !tracked) continue;
      const { markets } = await this.api.get<{ markets: MarketView[] }>(
        `/predict/tournaments/${encodeURIComponent(t.id)}`,
      );
      await this.removeGone(client, t.id, markets);
      // Per-game picks live behind the match card's "per game" button, not as cards of their own.
      for (const m of markets.filter((x) => x.kind !== "GAME")) {
        const score = m.kind === "CUSTOM" && m.bestOf ? roundScore(m, markets.filter((r) => r.kind === "GAME" && r.match === m.key)) : "";
        for (const channelId of channels)
          await this.showCard(
            client,
            t,
            m,
            channelId,
            gamesOf(markets, m).length,
            score,
          );
      }
    }
    await this.notifyRewards(client);
  }

  /**
   * An organizer deleted a prediction (or it ended with nobody on it): its card leaves the channel too,
   * so the room keeps only the predictions organizers opened.
   */
  private async removeGone(client: Client, tournamentId: string, markets: MarketView[]) {
    const ids = new Set(markets.map((m) => m.id));
    for (const [key, card] of [...this.cards.entries()]) {
      if (card.tournamentId !== tournamentId || card.done || ids.has(card.marketId)) continue;
      const channel = await client.channels.fetch(card.channelId).catch(() => null);
      const msg = channel?.isTextBased()
        ? await channel.messages.fetch(card.messageId).catch(() => null)
        : null;
      await msg?.delete().catch((e) => this.opts.log("prediction card delete failed:", e?.message));
      this.cards.set(key, { ...card, done: true });
    }
  }

  private async showCard(
    client: Client,
    t: PredictTournament,
    m: MarketView,
    channelId: string,
    games = 0,
    score = "",
  ) {
    const key = `${channelId}:${m.id}`;
    const card = this.cards.get(key);
    const shown = JSON.stringify([
      m.status,
      m.open,
      m.pool,
      m.people,
      m.locksAt,
      m.winnerTeamId,
      games,
      score,
    ]);
    const components = marketButtons(m, { tournamentId: t.id, count: games });
    if (!card) {
      if (!m.open) return;
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel?.isSendable()) return;
      const msg = await channel
        .send({ embeds: [marketEmbed(t, m, this.opts.siteUrl, score)], components })
        .catch(
          (e) => void this.opts.log("prediction card failed:", e?.message),
        );
      if (msg)
        this.cards.set(key, {
          channelId,
          messageId: msg.id,
          tournamentId: t.id,
          marketId: m.id,
          shown,
          done: false,
          createdAt: Date.now(),
        });
      return;
    }
    if (card.done || card.shown === shown) return;
    const channel = await client.channels.fetch(channelId).catch(() => null);
    const msg = channel?.isTextBased()
      ? await channel.messages.fetch(card.messageId).catch(() => null)
      : null;
    const done = m.status === "SETTLED" || m.status === "REFUNDED";
    if (msg)
      await msg
        .edit({ embeds: [marketEmbed(t, m, this.opts.siteUrl, score)], components })
        .catch((e) =>
          this.opts.log("prediction card edit failed:", e?.message),
        );
    this.cards.set(key, { ...card, shown, done: done || !msg });
  }

  private async notifyRewards(client: Client) {
    const { data } = await this.api.get<{ data: PendingReward[] }>(
      "/predict/rewards/unnotified",
    );
    for (const r of data) {
      const user = await client.users?.fetch(r.discordId).catch(() => null);
      const sent = user
        ? await user
            .send({
              content: rewardDm(r, this.opts.siteUrl),
              components: receivedButton(r.id),
            })
            .then(
              () => true,
              () => false,
            )
        : false;
      if (!sent)
        this.opts.log(
          `prize DM to ${r.discordId} failed (DMs closed?); the prize is on their website page`,
        );
      // Marked either way: the prize waits on the website, and the bot does not retry every minute.
      await this.api.post(
        `/predict/rewards/${encodeURIComponent(r.id)}/notified`,
        {},
      );
    }
  }

  private canManage(
    tournamentId: string,
    userId: string,
    info: { roleIds: string[]; manageGuild: boolean },
  ) {
    return (
      info.manageGuild ||
      Boolean(tournamentId && this.opts.canManage?.(tournamentId, userId, info))
    );
  }

  async onButton(
    i: ButtonInteraction,
    info: { roleIds: string[]; manageGuild: boolean } = {
      roleIds: [],
      manageGuild: false,
    },
  ) {
    const [, action, marketId, teamId, extra] = i.customId.split(":");
    try {
      if (
        (action === "close" ||
          action === "reopen" ||
          action === "win" ||
          action === "void") &&
        marketId
      ) {
        // pk:close|reopen:<market>:<tournament>, pk:win:<market>:<team>:<tournament>, pk:void:<market>:<tournament>
        const tid = action === "win" ? extra : teamId;
        if (!this.canManage(tid ?? "", i.user.id, info))
          return void (await i.reply({
            ephemeral: true,
            content: "ปุ่มนี้สำหรับผู้จัดเท่านั้น",
          }));
        await i.deferReply({ ephemeral: true });
        let text: string;
        if (action === "close" || action === "reopen") {
          await this.api.patch(
            `/predict/markets/${encodeURIComponent(marketId)}`,
            { status: action === "close" ? "CLOSED" : "OPEN" },
          );
          text =
            action === "close"
              ? "🔒 ปิดรับทายคู่นี้แล้ว (คำทายที่มีอยู่ยังอยู่ รอผล)"
              : "🔓 เปิดรับทายอีกครั้งแล้ว";
        } else {
          await this.api.post(
            `/predict/markets/${encodeURIComponent(marketId)}/settle`,
            { winnerTeamId: action === "win" ? teamId : null },
          );
          text =
            action === "win"
              ? "🏁 บันทึกผลแล้ว แจกเหรียญให้คนทายถูกแล้ว (ถ้าเป็นรายรอบ รอบถัดไปเปิดให้ทายแล้ว)"
              : "↩️ ยกเลิกแล้ว คืนเหรียญทุกคนแล้ว";
        }
        await this.sync(i.client);
        return void (await i.editReply(text));
      }
      if (action === "got" && marketId) {
        // pk:got:<reward>: marks the presser's own prize only (the API refuses someone else's).
        await i.deferReply({ ephemeral: true });
        await this.api.post(
          `/predict/members/${i.user.id}/rewards/${encodeURIComponent(marketId)}/received`,
          {},
        );
        await i.editReply("✅ บันทึกแล้วว่าได้รับรางวัล ขอบคุณครับ");
        return void (await i.message
          ?.edit({ components: [] })
          .catch(() => null));
      }
      if (action === "bet" && marketId && teamId) {
        const w = await this.api.get<WalletView>(
          `/predict/members/${i.user.id}`,
        );
        const name =
          i.component && "label" in i.component
            ? String(i.component.label ?? "ทีม")
            : "ทีม";
        return void (await i.showModal(
          amountModal(marketId, teamId, name, w.coins + (w.welcome || 0)),
        ));
      }
      if (action === "games" && marketId && teamId) {
        // pk:games:<tournamentId>:<match key>
        await i.deferReply({ ephemeral: true });
        const { markets } = await this.api.get<{
          markets: (MarketView & {
            mine: { teamId: string; amount: number } | null;
          })[];
        }>(
          `/predict/tournaments/${encodeURIComponent(marketId)}?discordId=${encodeURIComponent(i.user.id)}`,
        );
        const games = markets.filter(
          (g) => g.kind === "GAME" && g.match === teamId,
        );
        if (!games.length)
          return void (await i.editReply("แมตช์นี้ไม่มีให้ทายรายเกม"));
        return void (await i.editReply(gamesReply(games)));
      }
      if (action === "rounds" && marketId && teamId) {
        // pk:rounds:<tournamentId>:<pair market id>: the rounds to pick, and (for organizers) the current round's result.
        await i.deferReply({ ephemeral: true });
        const { markets } = await this.api.get<{
          markets: (MarketView & {
            mine: { teamId: string; amount: number } | null;
          })[];
        }>(
          `/predict/tournaments/${encodeURIComponent(marketId)}?discordId=${encodeURIComponent(i.user.id)}`,
        );
        const pair = markets.find((m) => m.id === teamId);
        const rounds = pair
          ? markets
              .filter((g) => g.kind === "GAME" && g.match === pair.key)
              .sort((a, b) => (a.game ?? 0) - (b.game ?? 0))
          : [];
        if (!pair || !rounds.length)
          return void (await i.editReply("คู่นี้ไม่มีให้ทายรายรอบ"));
        const reply = gamesReply(rounds, { score: roundScore(pair, rounds) });
        const pairDone = pair.status === "SETTLED" || pair.status === "REFUNDED";
        if (!pairDone && this.canManage(marketId, i.user.id, info))
          reply.components.splice(4, Infinity, ...roundAdmin(rounds, marketId)); // Discord shows at most 5 rows
        return void (await i.editReply(reply));
      }
      if (action === "mine" && marketId) {
        await i.deferReply({ ephemeral: true });
        const w = await this.api.get<WalletView>(
          `/predict/members/${i.user.id}`,
        );
        const b = w.bets.find((x) => x.market.id === marketId);
        return void (await i.editReply(
          b
            ? `คุณทาย **${b.teamName}** ${b.amount} เหรียญ · เหลือ ${w.coins} เหรียญ`
            : `ยังไม่ได้ทายคู่นี้ · มี ${w.coins} เหรียญ`,
        ));
      }
      if (action === "cancel" && marketId) {
        await i.deferReply({ ephemeral: true });
        await this.api.delete(
          `/predict/members/${i.user.id}/bets/${encodeURIComponent(marketId)}`,
        );
        return void (await i.editReply("ยกเลิกแล้ว คืนเหรียญให้แล้ว"));
      }
    } catch (e) {
      const text = thaiError(e);
      if (i.deferred || i.replied) await i.editReply(text).catch(() => null);
      else await i.reply({ ephemeral: true, content: text }).catch(() => null);
    }
  }

  async onModal(i: ModalSubmitInteraction) {
    const [, action, marketId, teamId] = i.customId.split(":");
    if (action !== "amt" || !marketId || !teamId) return;
    await i.deferReply({ ephemeral: true });
    try {
      const amount = i.fields.getTextInputValue("amount").replace(/[,\s]/g, "");
      if (!/^\d+$/.test(amount) || Number(amount) < 1)
        return void (await i.editReply(
          "ใส่จำนวนเหรียญเป็นตัวเลขตั้งแต่ 1 ขึ้นไป",
        ));
      const r = await this.api.post<{ coins: number }>(
        `/predict/members/${i.user.id}/bets`,
        { ...profile(i.user), marketId, teamId, amount: Number(amount) },
      );
      await i.editReply(
        `✅ ทายแล้ว ${amount} เหรียญ · เหลือ ${r.coins} เหรียญ`,
      );
    } catch (e) {
      await i.editReply(thaiError(e)).catch(() => null);
    }
  }

  async onCommand(
    i: ChatInputCommandInteraction,
    info: { roleIds: string[]; manageGuild: boolean } = {
      roleIds: [],
      manageGuild: false,
    },
  ) {
    try {
      if (i.commandName === "coins") {
        await i.deferReply({ ephemeral: true });
        const r = await this.api
          .post<{
            amount: number;
            welcome?: number;
            streak: number;
            coins: number;
          }>(`/predict/members/${i.user.id}/daily`, profile(i.user))
          .catch((e) => e);
        const link = siteLink(this.opts.siteUrl, "/predict");
        const tail = isPublicUrl(link)
          ? `\nทายผลได้ที่การ์ดในห้องประกาศ หรือ ${link}`
          : "";
        if (r && typeof r.amount === "number")
          return void (await i.editReply(
            `🪙 รับ ${r.amount} เหรียญแล้ว (เข้าต่อเนื่อง ${r.streak} วัน)${r.welcome ? ` + เหรียญต้อนรับ ${r.welcome}` : ""} · มีทั้งหมด **${r.coins}** เหรียญ${tail}`,
          ));
        const coins = (r?.details as { coins?: number } | undefined)?.coins;
        return void (await i.editReply(
          `${thaiError(r)}${coins !== undefined ? ` · มี **${coins}** เหรียญ` : ""}${tail}`,
        ));
      }
      const sub = i.options.getSubcommand();
      if (sub === "board") {
        await i.deferReply();
        const tid = i.options.getString("tournament");
        const { data } = await this.api.get<{ data: Leader[] }>(
          `/predict/leaderboard?limit=15${tid ? `&tournamentId=${encodeURIComponent(tid)}` : ""}`,
        );
        const t = tid
          ? await this.api
              .get<{ name: string }>(`/tournaments/${encodeURIComponent(tid)}`)
              .catch(() => null)
          : null;
        const link = siteLink(
          this.opts.siteUrl,
          tid ? `/predict?t=${tid}` : "/predict",
        );
        return void (await i.editReply({
          embeds: [
            fitEmbed({
              title: tid
                ? ` อันดับคนทาย · ${t?.name ?? "รายการนี้"}`
                : " เหรียญมากที่สุด",
              url: isPublicUrl(link) ? link : undefined,
              color: RED,
              description: data.length
                ? data
                    .map(
                      (r) =>
                        `**${r.rank}.** ${r.name} · ${tid ? `${(r.net ?? 0) > 0 ? "+" : ""}${r.net} (ถูก ${r.correct}/${r.picks})` : `${r.coins} เหรียญ`}`,
                    )
                    .join("\n")
                : tid
                  ? "ยังไม่มีแมตช์ที่มีผล"
                  : "ยังไม่มีใครเล่น",
              footer: { text: "รางวัลแจกตามอันดับ ไม่มีการสุ่ม" },
            }),
          ],
          allowedMentions: { parse: [] },
        }));
      }
      if (sub === "me") {
        await i.deferReply({ ephemeral: true });
        const w = await this.api.get<WalletView>(
          `/predict/members/${i.user.id}`,
        );
        const picks = w.bets.slice(0, 8).map((b) => {
          const result =
            b.payout === null
              ? "รอผล"
              : b.market.status === "REFUNDED"
                ? "คืนเหรียญ"
                : b.payout > 0
                  ? `ได้ ${b.payout}`
                  : "พลาด";
          return `• ${b.market.tournament.name} ${b.market.label}: ${b.teamName} ${b.amount} เหรียญ · ${result}`;
        });
        const prizes = w.rewards.map(
          (r) =>
            `🎁 ${r.title}${r.code ? ` · \`${r.code}\`` : r.status === "PENDING" ? " · รอผู้จัดส่ง" : ""}`,
        );
        return void (await i.editReply({
          embeds: [
            fitEmbed({
              title: `🪙 ${w.coins} เหรียญ`,
              color: RED,
              description: [
                w.dailyClaimed
                  ? "วันนี้รับเหรียญแล้ว"
                  : `ยังไม่ได้รับเหรียญวันนี้ พิมพ์ /coins รับ ${w.nextDaily + w.welcome} เหรียญ`,
                w.streak ? `เข้าต่อเนื่อง ${w.streak} วัน` : "",
                picks.length
                  ? `\n**คำทายล่าสุด**\n${picks.join("\n")}`
                  : "\nยังไม่ได้ทาย",
                prizes.length ? `\n**รางวัล**\n${prizes.join("\n")}` : "",
              ]
                .filter(Boolean)
                .join("\n"),
            }),
          ],
        }));
      }
      if (sub === "close" || sub === "reopen" || sub === "pair" || sub === "match") {
        const tid = i.options.getString("tournament", true);
        if (!this.canManage(tid, i.user.id, info))
          return void (await i.reply({
            ephemeral: true,
            content: "คำสั่งนี้สำหรับผู้จัดเท่านั้น",
          }));
        await i.deferReply({ ephemeral: true });
        if (sub === "match") {
          const code = i.options.getString("match", true);
          await this.api.post(
            `/predict/tournaments/${encodeURIComponent(tid)}/markets/bracket`,
            { code },
          );
          await this.sync(i.client);
          return void (await i.editReply(
            code === "CHAMPION"
              ? "✅ เปิดทายแชมป์แล้ว การ์ดขึ้นในห้องประกาศ ปิดรับเองเมื่อเริ่มแข่ง"
              : "✅ เปิดทายคู่นี้แล้ว การ์ดขึ้นในห้องประกาศ ปิดรับเองตอนถึงเวลาแข่ง และแจกเหรียญเองเมื่อบันทึกผล",
          ));
        }
        if (sub === "pair") {
          await this.api.post(
            `/predict/tournaments/${encodeURIComponent(tid)}/markets`,
            {
              teamAId: i.options.getString("a", true),
              teamBId: i.options.getString("b", true),
              label: i.options.getString("name") ?? undefined,
              bestOf: i.options.getInteger("bestof") ?? 1,
            },
          );
          await this.sync(i.client);
          const bo = i.options.getInteger("bestof") ?? 1;
          return void (await i.editReply(
            bo > 1
              ? `✅ เปิดให้ทายแล้ว (BO${bo}) การ์ดขึ้นในห้องประกาศ · กด 🎯 ทายรายรอบ ในการ์ด แล้วกดทีมที่ชนะแต่ละรอบ รอบถัดไปจะเปิดเอง ครบแล้วแมตช์ปิดและแจกเหรียญเอง`
              : `✅ เปิดให้ทายแล้ว การ์ดขึ้นในห้องประกาศ · กด 🔒 ปิดรับทาย ในการ์ดก่อนเริ่มแข่ง แล้วกดทีมที่ชนะ`,
          ));
        }
        const r = await this.api.post<{ changed: number }>(
          `/predict/tournaments/${encodeURIComponent(tid)}/status`,
          { status: sub === "close" ? "CLOSED" : "OPEN" },
        );
        await this.sync(i.client);
        return void (await i.editReply(
          sub === "close"
            ? `🔒 ปิดรับทายแล้ว ${r.changed} คู่`
            : `🔓 เปิดรับทายอีกครั้งแล้ว ${r.changed} คู่`,
        ));
      }
      if (sub === "open") {
        await i.deferReply({ ephemeral: true });
        const { data } = await this.api.get<{ data: PredictTournament[] }>(
          "/predict/tournaments",
        );
        const open = data.filter((t) => t.open);
        if (!open.length)
          return void (await i.editReply("ตอนนี้ยังไม่มีคู่ที่เปิดให้ทาย"));
        // Each open market as its own card, here, with the buttons.
        const total = open.reduce((n, t) => n + t.open, 0);
        await i.editReply(
          `เปิดให้ทาย ${total} คู่${total > 5 ? " (แสดง 5 คู่แรก ดูทั้งหมดที่เว็บ)" : ""}`,
        );
        let shown = 0;
        for (const t of open) {
          const { markets } = await this.api.get<{ markets: MarketView[] }>(
            `/predict/tournaments/${encodeURIComponent(t.id)}`,
          );
          for (const m of markets.filter((x) => x.open && x.kind !== "GAME")) {
            if (shown >= 5) return;
            shown++;
            await i.followUp({
              ephemeral: true,
              embeds: [marketEmbed(t, m, this.opts.siteUrl)],
              components: marketButtons(m, {
                tournamentId: t.id,
                count: gamesOf(markets, m).length,
              }),
            });
          }
        }
        return;
      }
    } catch (e) {
      const text = thaiError(e);
      if (i.deferred || i.replied) await i.editReply(text).catch(() => null);
      else await i.reply({ ephemeral: true, content: text }).catch(() => null);
    }
  }

  async onAutocomplete(i: AutocompleteInteraction) {
    const focused = i.options.getFocused(true);
    const q = String(focused.value).toLowerCase();
    const sub = i.options.getSubcommand(false);
    try {
      if (focused.name === "a" || focused.name === "b") {
        // The teams of the chosen tournament.
        const tid = i.options.getString("tournament");
        const t = tid
          ? await this.api
              .get<{
                teams: { id: string; name: string }[];
              }>(`/tournaments/${encodeURIComponent(tid)}`)
              .catch(() => null)
          : null;
        return void (await i.respond(
          (t?.teams ?? [])
            .filter((x) => x.name.toLowerCase().includes(q))
            .slice(0, 25)
            .map((x) => ({ name: x.name.slice(0, 100), value: x.id })),
        ));
      }
      if (sub === "match" && focused.name === "match") {
        // What the organizer can still open in the chosen tournament.
        const tid = i.options.getString("tournament");
        const view = tid
          ? await this.api
              .get<{ openable?: { code: string; title: string }[] }>(
                `/predict/tournaments/${encodeURIComponent(tid)}`,
              )
              .catch(() => null)
          : null;
        return void (await i.respond(
          (view?.openable ?? [])
            .filter((o) => o.title.toLowerCase().includes(q))
            .slice(0, 25)
            .map((o) => ({ name: o.title.slice(0, 100), value: o.code })),
        ));
      }
      if (sub === "pair" || sub === "close" || sub === "reopen" || sub === "match") {
        // Organizers pick from every running tournament, bracket or not.
        const { data } = await this.api.get<{
          data: { id: string; name: string; status: string }[];
        }>(
          `/tournaments?limit=50${q ? `&search=${encodeURIComponent(q)}` : ""}`,
        );
        return void (await i.respond(
          data
            .filter((t) => t.status !== "COMPLETED")
            .slice(0, 25)
            .map((t) => ({ name: t.name.slice(0, 100), value: t.id })),
        ));
      }
      const { data } = await this.api.get<{ data: PredictTournament[] }>(
        "/predict/tournaments",
      );
      await i.respond(
        data
          .filter((t) => t.name.toLowerCase().includes(q))
          .slice(0, 25)
          .map((t) => ({ name: t.name.slice(0, 100), value: t.id })),
      );
    } catch {
      await i.respond([]).catch(() => null);
    }
  }
}
