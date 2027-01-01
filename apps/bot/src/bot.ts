import path from "node:path";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionFlagsBits,
  type APIEmbed,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type GuildMember,
  type Message,
  type MessageContextMenuCommandInteraction,
  type MessageReaction,
  type ModalSubmitInteraction,
  type AnySelectMenuInteraction,
  type StringSelectMenuInteraction,
  type PartialMessageReaction,
  type PartialUser,
  type User,
} from "discord.js";
import { ApiError, thaiError, type Api } from "./api.js";
import { READ_POST_COMMAND } from "./commands.js";
import {
  announcementEmbed,
  discardedEmbed,
  isPublicUrl,
  matchesEmbed,
  PLAYER_SORTS,
  playerEmbed,
  playerRankingEmbed,
  previewEmbed,
  savedEmbed,
  siteLink,
  teamEmbed,
  teamRankingEmbed,
  type PlayerSort,
} from "./format.js";
import {
  AnnounceTracker,
  blockingProblem,
  missingStats,
  autoSaveBlockers,
  autoSaveFollowUps,
  TEAM_SIZE,
  canSave,
  defaultSettings,
  downloadWithFetch,
  imageAttachments,
  pickTournament,
  readPost,
  savePending,
  type Download,
  type Pending,
  type Settings,
} from "./results.js";
import { JsonStore } from "./store.js";
import { PoolManager } from "./pool.js";
import { parseSeriesScore, TourManager } from "./tour.js";
import { BlacklistCommands } from "./blacklist.js";
import { SeasonCommands } from "./season.js";
import { LinkCommands } from "./links.js";
import { TrashCommands } from "./trash.js";
import { PredictManager } from "./predict.js";
import { positionLabel } from "./positions.js";
import { LadderCommands } from "./ladder.js";
import { MemberManager } from "./me.js";
import { ContactManager } from "./contact.js";
import { applyPick, MAX_GAMES_SHOWN, oneGameMenu, pickedReadings, whoMenus } from "./whoiswho.js";
import { ManageCommands } from "./manage.js";
import { staffList } from "./staff.js";
import type { BracketMatch, Draft, Match, MatchDetail, Page, PlayerDetail, RankedPlayer, RankedTeam, TeamDetail, Tournament } from "./types.js";

const SAVE = "✅";
/** Button actions handled by the tournament manager. */
const TOUR_ACTIONS = new Set(["tso", "tsp", "ttn", "tsx", "tdw", "tdc", "tci", "tsr", "two", "tdp", "tad", "taw", "tro", "trs", "tsd", "tst", "tls", "treg", "tmy", "ted", "tcp", "twd", "tep", "ten", "tba", "tbs", "tfb", "tpa"]);
const WEEK = 7 * 24 * 3600_000;

type MemberLike = Pick<GuildMember, "permissions" | "roles"> | { permissions: unknown; roles: string[] | unknown } | null;

/** The Discord user id of an interaction's or reaction's member. */
function memberId(member: MemberLike): string | null {
  const m = member as { id?: unknown; user?: { id?: unknown } } | null;
  const id = m?.user?.id ?? m?.id;
  return typeof id === "string" ? id : null;
}

/**
 * Turns an interaction's or reaction's member into what canSave needs. A helper (ผู้ช่วย) linked on the
 * website counts as an organizer; `helper` marks that the organizer rights came only from that.
 */
export function memberInfo(member: MemberLike, permissions?: { has(flag: bigint): boolean } | null) {
  const roles = member?.roles;
  const roleIds = Array.isArray(roles)
    ? (roles as string[])
    : roles && typeof roles === "object" && "cache" in roles
      ? [...(roles as GuildMember["roles"]).cache.keys()]
      : [];
  const perms = permissions ?? (member && typeof member.permissions === "object" && member.permissions && "has" in member.permissions ? (member.permissions as { has(f: bigint): boolean }) : null);
  const serverAdmin = Boolean(perms?.has(PermissionFlagsBits.ManageGuild));
  const helper = !serverAdmin && staffList.has(memberId(member));
  return { roleIds, manageGuild: serverAdmin || helper, helper };
}

export function previewButtons(sourceMessageId: string, disabled = false, bracket?: { tournamentId: string; slotId: string }) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`tr:save:${sourceMessageId}`).setLabel(bracket ? "ยืนยันผล" : "บันทึก").setEmoji(SAVE).setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`tr:reread:${sourceMessageId}`).setLabel("อ่านใหม่").setEmoji("🔄").setStyle(ButtonStyle.Secondary).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`tr:discard:${sourceMessageId}`).setLabel("ไม่บันทึก").setEmoji("❌").setStyle(ButtonStyle.Danger).setDisabled(disabled),
  );
  if (bracket) {
    row.addComponents(new ButtonBuilder().setCustomId(`tr:tdp:${bracket.tournamentId}:${bracket.slotId}`).setLabel("แย้งผล").setEmoji("⚠️").setStyle(ButtonStyle.Secondary));
    // The reader guesses who each row is when it can't read a name: the teams put it right before confirming.
    row.addComponents(new ButtonBuilder().setCustomId(`tr:who:${sourceMessageId}`).setLabel("ใครเป็นใคร").setEmoji("👤").setStyle(ButtonStyle.Secondary).setDisabled(disabled));
  }
  return [row];
}

function linkButton(url: string | undefined) {
  if (!isPublicUrl(url)) return [];
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setLabel("ดูบนเว็บ").setStyle(ButtonStyle.Link).setURL(url))];
}

export interface BotOptions {
  api: Api;
  dataDir: string;
  siteUrl?: string;
  download?: Download;
  log?: (...args: unknown[]) => void;
  now?: () => Date;
  /** Random numbers for the player-pool draws (tests make them predictable). */
  random?: () => number;
}

/** Everything the bot does, independent of the Discord connection so it can be tested with stand-ins. */
/** Notes prefix for the extra pictures of a score-only result (the website shows them as pictures). */
export const EXTRA_SHOTS = "รูปสกอร์บอร์ดเพิ่มเติม:";

export class TournamentBot {
  readonly settings: JsonStore<Settings>;
  readonly pending: JsonStore<Pending>;
  readonly tour: TourManager;
  readonly pool: PoolManager;
  readonly blacklist: BlacklistCommands;
  readonly season: SeasonCommands;
  readonly links: LinkCommands;
  readonly trash: TrashCommands;
  readonly predict: PredictManager;
  readonly ladder: LadderCommands;
  readonly members: MemberManager;
  readonly contacts: ContactManager;
  readonly manage: ManageCommands;
  private trackers = new Map<string, AnnounceTracker>();
  /** Result posts being saved right now, so two admins can't record one twice. */
  private busy = new Set<string>();
  private api: Api;
  private siteUrl?: string;
  private download: Download;
  private log: (...args: unknown[]) => void;

  constructor(opts: BotOptions) {
    this.api = opts.api;
    this.siteUrl = opts.siteUrl;
    this.download = opts.download ?? downloadWithFetch;
    this.log = opts.log ?? console.log;
    this.settings = new JsonStore(path.join(opts.dataDir, "settings.json"));
    this.pending = new JsonStore(path.join(opts.dataDir, "pending.json"));
    this.pending.prune((p) => Date.now() - p.createdAt < 4 * WEEK);
    this.tour = new TourManager({ api: this.api, dataDir: opts.dataDir, siteUrl: opts.siteUrl, log: this.log, now: opts.now, download: this.download });
    this.pool = new PoolManager({ api: this.api, dataDir: opts.dataDir, siteUrl: opts.siteUrl, log: this.log, random: opts.random });
    this.blacklist = new BlacklistCommands(this.api, opts.siteUrl);
    this.season = new SeasonCommands(this.api, opts.siteUrl);
    this.links = new LinkCommands(this.api, opts.siteUrl);
    this.trash = new TrashCommands(this.api, opts.siteUrl);
    this.predict = new PredictManager({ api: this.api, dataDir: opts.dataDir, siteUrl: opts.siteUrl, log: this.log, channelsFor: (tid) => this.predictionChannels(tid),
      canManage: (tid, userId, info) => {
        const tour = this.tour.tours.get(tid);
        return Boolean(tour && this.tour.isOrganizer(tour, userId, info));
      },
    });
    this.ladder = new LadderCommands(this.api, opts.siteUrl);
    this.members = new MemberManager(this.api, this.ladder, opts.siteUrl);
    this.contacts = new ContactManager(this.api, opts.siteUrl);
    // Sign-ups in Discord ask for the athlete's own Facebook first (teammates reach each other there).
    this.tour.facebookGate = (i, next) => this.contacts.gate(i, next);
    this.manage = new ManageCommands(this.api, opts.siteUrl, (tid) => this.tour.tours.get(tid) !== undefined);
  }

  private announceChannels() {
    return this.settings
      .entries()
      .map(([, s]) => s.announceChannelId)
      .filter((c): c is string => Boolean(c));
  }

  /** Prediction cards go to the tournament's own announcement channel when the bot runs it, else to every server's. */
  private predictionChannels(tournamentId: string) {
    const own = this.tour.tours.get(tournamentId);
    if (own) return [own.announceChannelId];
    return this.announceChannels();
  }

  settingsFor(guildId: string): Settings {
    return { ...defaultSettings(), ...this.settings.get(guildId) };
  }

  /** A server admin, or someone with the bot's admin role in this server: may use the organizer tools. */
  private organizer(i: { member: unknown; memberPermissions: { has(flag: bigint): boolean } | null; guildId: string | null }) {
    return Boolean(i.guildId) && canSave(memberInfo(i.member as MemberLike, i.memberPermissions), this.settingsFor(i.guildId ?? ""));
  }

  // ---------- Result posts ----------

  /** A new message: if it is a result post in a results channel, read it and reply with a preview. */
  async onMessage(message: Message) {
    if (message.author.bot || !message.guildId) return;
    if (!imageAttachments(this.attachmentsOf(message)).length) return;
    if (this.tour.roomByChannel(message.channelId)) {
      const problem = await this.readAndPreview(message);
      // Read failures are already answered under the post; say why nothing else happened.
      if (problem && !problem.startsWith("อ่านผลไม่สำเร็จ")) await message.reply({ content: problem, allowedMentions: { repliedUser: false } }).catch(() => null);
      return;
    }
    const settings = this.settingsFor(message.guildId);
    if (!settings.channelIds.includes(message.channelId)) return;
    await this.readAndPreview(message);
  }

  private attachmentsOf(message: Message) {
    return [...message.attachments.values()].map((a) => ({ url: a.url, name: a.name, contentType: a.contentType, size: a.size }));
  }

  /**
   * Reads a post and replies with (or updates) the preview. Returns a Thai message when nothing could be read.
   * `opts` is for a post the bot made for a player from the result form: who sent it and the score they typed.
   */
  async readAndPreview(message: Message, existingPreview?: Message, opts?: { posterId: string; declared: { scoreA: number; scoreB: number }; organizer?: boolean }): Promise<string | null> {
    const prior = this.pending.get(message.id);
    const posterId = opts?.posterId ?? prior?.posterId ?? message.author.id;
    const declared = opts?.declared ?? prior?.declared;
    const guildId = message.guildId!;
    const recorded = await this.api.get<{ matchId: string | null }>(`/matches/by-source?ref=${encodeURIComponent(message.id)}`).catch(() => ({ matchId: null }));
    if (recorded.matchId) return "โพสต์นี้ถูกบันทึกไปแล้ว";
    // A post in a match room belongs to that bracket match: its teams are known.
    const inRoom = this.tour.roomByChannel(message.channelId);
    let bracket: Pending["bracket"];
    let slot: BracketMatch | undefined;
    let label: string | null = null;
    if (inRoom) {
      const b = await this.tour.bracket(inRoom.tour.tournamentId).catch(() => null);
      slot = b?.matches.find((m) => m.id === inRoom.slotId);
      if (!b || !slot?.teamA || !slot.teamB) return "แมตช์นี้ไม่อยู่ในสายแล้ว";
      if (slot.status === "DONE") return "แมตช์นี้มีผลแล้ว ถ้าผลผิดกด ⚠️ แจ้งผู้จัด";
      if (b.status === "DONE") return "ทัวร์นาเมนต์จบแล้ว แมตช์นี้ไม่ได้แข่ง";
      const poster = TourManager.teamOf(b, posterId);
      const rosterSize = (id: string) => Math.min(TEAM_SIZE, b.teams.find((t) => t.id === id)?.roster.length || TEAM_SIZE);
      bracket = {
        tournamentId: b.tournamentId,
        slotId: slot.id,
        posterTeamId: poster && (poster.id === slot.teamA.id || poster.id === slot.teamB.id) ? poster.id : null,
        size: { A: rosterSize(slot.teamA.id), B: rosterSize(slot.teamB.id) },
        bestOf: slot.bestOf ?? b.bestOf,
      };
      label = `${b.name} · M${slot.number} ${slot.label}`;
    }
    const reacting = message.react("👀").catch(() => null);
    try {
      const teams = slot && bracket ? { teamAId: slot.teamA!.id, teamBId: slot.teamB!.id, tournamentId: bracket.tournamentId } : undefined;
      let draft: Draft | null;
      let imageUrl: string | null = null;
      try {
        draft = await readPost(this.api, { content: message.content, attachments: this.attachmentsOf(message) }, this.download, teams);
      } catch (e) {
        // With a typed score the result still counts when the screenshots can't be read: the score is recorded, stats can be added on the website.
        if (!declared || !slot) throw e;
        this.log("read failed, keeping the typed score:", e instanceof Error ? e.message : e);
        // Every picture is kept: the first as the match picture, the rest listed in the notes (the website shows them all).
        const kept = await this.keepImages(message);
        imageUrl = kept[0] ?? null;
        draft = {
          teamAId: slot.teamA!.id,
          teamAName: slot.teamA!.name,
          teamBId: slot.teamB!.id,
          teamBName: slot.teamB!.name,
          scoreA: declared.scoreA,
          scoreB: declared.scoreB,
          games: [],
          warnings: [`อ่านสถิติจากรูปไม่ได้ (${thaiError(e)}) จะบันทึกแค่สกอร์ ส่วนสถิติผู้เล่นผู้จัดกรอกเพิ่มบนเว็บได้`],
          notes: kept.length > 1 ? `${EXTRA_SHOTS} ${kept.slice(1).join(" ")}` : "",
        };
      }
      if (!draft) return "โพสต์นี้ไม่มีรูปสกอร์บอร์ด";
      if (declared && (draft.scoreA !== declared.scoreA || draft.scoreB !== declared.scoreB)) {
        if (draft.games.length) draft.warnings.unshift(`สกอร์ที่ทีมแจ้ง ${declared.scoreA}-${declared.scoreB} ไม่ตรงกับที่อ่านจากรูป ${draft.scoreA}-${draft.scoreB} จะใช้ตามที่แจ้ง ตรวจก่อนยืนยัน`);
        draft = { ...draft, scoreA: declared.scoreA, scoreB: declared.scoreB };
      }
      const tournament = label ? { name: label } : await pickTournament(this.api, this.settingsFor(guildId)).catch(() => null);
      const embed = previewEmbed(draft, { tournament: tournament?.name ?? null });
      // Bank (2026-12-28): a finished result from one of the two teams is saved at once, complete or not.
      const auto = Boolean(bracket && (bracket.posterTeamId || opts?.organizer)) && !autoSaveBlockers(draft, { bestOf: bracket!.bestOf, declared: Boolean(declared) }).length;
      if (bracket && auto) {
        embed.description = `${embed.description?.split("\n")[0]}\n🤖 กำลังบันทึกผลอัตโนมัติ`;
      } else if (bracket) {
        const gaps = missingStats(draft, bracket.size);
        embed.description = `${embed.description?.split("\n")[0]}\n${
          gaps.length
            ? `⛔ สถิติผู้เล่นยังไม่ครบ ทีมยืนยันไม่ได้: ${gaps.join(" · ")}\nส่งผลใหม่พร้อมรูปครบทุกเกม หรือให้ผู้จัดกด ✅ ยืนยันผล`
            : "อีกทีม (หรือผู้จัด) ตรวจตัวเลขแล้วกด ✅ ยืนยันผล ถ้าไม่ถูกต้องกด ⚠️ แย้งผล"
        }`;
      }
      const payload = { embeds: [embed], components: previewButtons(message.id, false, bracket) };
      const preview = existingPreview ? await existingPreview.edit(payload) : await message.reply({ ...payload, allowedMentions: { repliedUser: false } });
      this.pending.set(message.id, {
        draft,
        guildId,
        channelId: message.channelId,
        sourceMessageId: message.id,
        previewMessageId: preview.id,
        postedAt: message.createdAt.toISOString(),
        status: "pending",
        matchId: null,
        createdAt: Date.now(),
        ...(bracket ? { bracket } : {}),
        ...(posterId !== message.author.id ? { posterId } : {}),
        ...(declared ? { declared } : {}),
        ...(imageUrl ? { imageUrl } : {}),
      });
      if (auto) {
        const res = await this.save(message.id, { id: message.client.user.id, info: { roleIds: [], manageGuild: false } }, preview, { auto: true });
        if (res.ok) {
          const todo = autoSaveFollowUps(draft, bracket!.size);
          const link = res.matchId ? siteLink(this.siteUrl, `/admin/matches/${res.matchId}`) : null;
          await preview
            .reply({
              content: [
                `🤖 ${res.text} (บันทึกอัตโนมัติ)`,
                "ถ้าผลไม่ถูกต้อง กด ⚠️ แจ้งผู้จัด / แย้งผล ผู้จัดจะแก้ให้บนเว็บ",
                todo.length ? `📝 ผู้จัดตรวจ/เติมเพิ่ม: ${todo.join(" · ")}${link ? `\n${link}` : ""}` : "",
              ].filter(Boolean).join("\n"),
              allowedMentions: { parse: [] },
            })
            .catch(() => null);
        } else {
          // Not saved after all (for example the match got a result meanwhile): the preview stays for a person.
          this.log("auto save failed:", res.text);
          await preview.reply({ content: `บันทึกอัตโนมัติไม่สำเร็จ: ${res.text}\nอีกทีม (หรือผู้จัด) กด ✅ ยืนยันผล ได้ตามปกติ`, allowedMentions: { parse: [] } }).catch(() => null);
        }
      }
      return null;
    } catch (e) {
      const text = `อ่านผลไม่สำเร็จ: ${thaiError(e)}`;
      this.log("read failed:", e instanceof Error ? e.message : e);
      if (existingPreview) await existingPreview.edit({ content: text }).catch(() => null);
      else await message.reply({ content: text, allowedMentions: { repliedUser: false } }).catch(() => null);
      return text;
    } finally {
      await reacting;
      await message.reactions.cache.get("👀")?.users.remove(message.client.user.id).catch(() => null);
    }
  }

  /** Saves a pending result. Returns a Thai message for the admin. */
  async save(
    sourceMessageId: string,
    by: { id: string; info: { roleIds: string[]; manageGuild: boolean } },
    preview: Message | null,
    opts: { auto?: boolean } = {},
  ): Promise<{ ok: boolean; text: string; matchId?: string }> {
    const pending = this.pending.get(sourceMessageId);
    if (!pending) return { ok: false, text: "ไม่พบผลที่อ่านไว้ (อาจเก่าเกินไป) ให้คลิกขวาที่โพสต์ แล้วเลือก Apps → " + READ_POST_COMMAND };
    const settings = this.settingsFor(pending.guildId);
    if (opts.auto) {
      // Only the bot itself, right after reading a complete result (checked by autoSaveProblems).
      if (!pending.bracket) return { ok: false, text: "บันทึกอัตโนมัติได้เฉพาะผลในห้องแข่ง" };
    } else if (pending.bracket) {
      if (!(await this.tour.canConfirm(pending.bracket, by.id, by.info))) return { ok: false, text: "ยืนยันผลได้เฉพาะอีกทีม (ไม่ใช่ทีมที่ส่งผล) หรือผู้จัด" };
    } else if (!canSave(by.info, settings)) return { ok: false, text: "เฉพาะแอดมินที่กดบันทึกได้" };
    if (pending.status === "saved") return { ok: false, text: "ผลนี้บันทึกไปแล้ว" };
    // A typed score from the result form is enough in a match room, even without stats.
    const problem = pending.bracket && pending.declared ? null : blockingProblem(pending.draft);
    if (problem) return { ok: false, text: problem };
    // Bank (2026-12-28): per-player stats count, so a bracket result without all of them needs an organizer.
    const gaps = pending.bracket ? missingStats(pending.draft, pending.bracket.size) : [];
    const organizer = pending.bracket ? this.tour.isOrganizerOf(pending.bracket.tournamentId, by.id, by.info) : false;
    if (gaps.length && !organizer && !opts.auto) {
      return { ok: false, text: `ยืนยันไม่ได้: สถิติผู้เล่นยังไม่ครบ (${gaps.join(" · ")})\nให้ทีมกด 📸 ส่งผลการแข่ง ใหม่พร้อมรูปสกอร์บอร์ดครบทุกเกม หรือเรียกผู้จัดมายืนยัน` };
    }
    if (this.busy.has(sourceMessageId)) return { ok: false, text: "กำลังบันทึกอยู่ รอสักครู่" };
    this.busy.add(sourceMessageId);
    try {
      let match: Match;
      let tournamentName: string;
      if (pending.bracket) {
        const d = pending.draft;
        const { tournamentId, slotId } = pending.bracket;
        const slot = await this.api.post<BracketMatch>(`/tournaments/${tournamentId}/bracket/matches/${slotId}/result`, {
          scoreA: d.scoreA,
          scoreB: d.scoreB,
          games: d.games,
          notes: d.notes || null,
          ...(pending.imageUrl ? { imageUrl: pending.imageUrl } : {}),
          source: "discord",
          sourceRef: pending.sourceMessageId,
          playedAt: pending.postedAt,
        });
        match = await this.api.get<Match>(`/matches/${slot.matchId}`);
        tournamentName = match.tournament.name;
      } else {
        const tournament = await pickTournament(this.api, settings);
        if (!tournament) return { ok: false, text: "ยังไม่มีทัวร์นาเมนต์ในเว็บ สร้างทัวร์นาเมนต์ก่อน แล้วกดบันทึกอีกครั้ง" };
        match = await savePending(this.api, pending, tournament.id);
        tournamentName = tournament.name;
      }
      this.pending.set(sourceMessageId, { ...pending, status: "saved", matchId: match.id });
      // Readings a person matched to a player: the next scoreboard finds them by it.
      const learned = pickedReadings(pending.draft);
      if (learned.length) await this.api.post("/read-names", { names: learned }).catch((e) => this.log("remembering names failed:", e instanceof Error ? e.message : e));
      if (preview) {
        const embed = preview.embeds[0]?.toJSON() ?? previewEmbed(pending.draft, { tournament: tournamentName });
        await preview.edit({ content: null, embeds: [savedEmbed(embed, opts.auto ? "🤖 บอท (อัตโนมัติ)" : `<@${by.id}>`, match, this.siteUrl)], components: linkButton(siteLink(this.siteUrl, `/matches/${match.id}`)) });
      }
      if (gaps.length && preview && !opts.auto) {
        const link = siteLink(this.siteUrl, `/admin/matches/${match.id}`);
        await preview
          .reply({ content: `📝 <@${by.id}> ผลนี้บันทึกโดยสถิติยังไม่ครบ (${gaps.join(" · ")}) กรอกเพิ่มได้ที่${link ? ` ${link}` : "หน้าแอดมินบนเว็บ"}`, allowedMentions: { users: [by.id] } })
          .catch(() => null);
      }
      if (pending.bracket && preview) await this.tour.sync(preview.client, pending.bracket.tournamentId);
      return { ok: true, matchId: match.id, text: `บันทึกแล้ว: ${match.teamA.name} ${match.scoreA} - ${match.scoreB} ${match.teamB.name}` };
    } catch (e) {
      this.log("save failed:", e instanceof Error ? e.message : e);
      return { ok: false, text: thaiError(e) };
    } finally {
      this.busy.delete(sourceMessageId);
    }
  }

  async onButton(i: ButtonInteraction) {
    const [prefix, action, sourceId] = i.customId.split(":");
    const info = memberInfo(i.member as MemberLike, i.memberPermissions);
    if (prefix === "tp") return this.pool.onButton(i, info);
    if (prefix === "pk") return this.predict.onButton(i, info);
    if (prefix === "lk") return this.links.onButton(i, canSave(info, this.settingsFor(i.guildId ?? "")));
    if (prefix === "tb") return this.trash.onButton(i, canSave(info, this.settingsFor(i.guildId ?? "")));
    if (prefix === "lb") return this.ladder.onButton(i);
    if (prefix === "me") return this.members.onButton(i);
    if (prefix === "fb") return this.contacts.onButton(i);
    if (prefix === "mg") return this.manage.onButton(i, this.organizer(i));
    if (prefix === "bk") return this.blacklist.onButton(i, this.organizer(i));
    if (prefix !== "tr" || !sourceId) return;
    if (TOUR_ACTIONS.has(action)) return this.tour.onButton(i, info);
    const pending = this.pending.get(sourceId);
    if (action === "save") {
      await i.deferReply({ ephemeral: true });
      const res = await this.save(sourceId, { id: i.user.id, info }, i.message);
      if (res.ok) await this.markSource(pending, sourceId, i.client);
      await i.editReply(res.text);
      return;
    }
    if (!pending) return void (await i.reply({ ephemeral: true, content: "ไม่พบผลที่อ่านไว้ (อาจเก่าเกินไป)" }));
    const allowed = pending.bracket ? await this.canHandleBracketPost(pending, i.user.id, info) : canSave(info, this.settingsFor(pending.guildId));
    if (!allowed) return void (await i.reply({ ephemeral: true, content: pending.bracket ? "เฉพาะผู้เล่นของสองทีมนี้หรือผู้จัด" : "เฉพาะแอดมินที่ทำได้" }));
    if (action === "who") return this.whoIsWho(i, pending, info);
    if (action === "discard") {
      this.pending.set(sourceId, { ...pending, status: "discarded" });
      const embed = i.message.embeds[0]?.toJSON() ?? {};
      await i.update({ embeds: [discardedEmbed(embed, `<@${i.user.id}>`)], components: [] });
      return;
    }
    if (action === "reread") {
      if (pending.status === "saved") return void (await i.reply({ ephemeral: true, content: "ผลนี้บันทึกไปแล้ว แก้ไขได้ในเว็บ" }));
      await i.update({ components: previewButtons(sourceId, true, pending.bracket) });
      const channel = await i.client.channels.fetch(pending.channelId);
      const source = channel?.isTextBased() ? await channel.messages.fetch(sourceId).catch(() => null) : null;
      if (!source) return void (await i.followUp({ ephemeral: true, content: "หาโพสต์ต้นทางไม่เจอ อาจถูกลบไปแล้ว" }));
      const err = await this.readAndPreview(source, i.message);
      await i.followUp({ ephemeral: true, content: err ?? "อ่านใหม่แล้ว" });
    }
  }

  /** Which team's rows this person may match to players: their own team's, or either for an organizer. */
  private async whoSide(pending: Pending, userId: string, info: { roleIds: string[]; manageGuild: boolean }, asked?: string) {
    const p = pending.bracket;
    if (!p) return { error: "ใช้ได้เฉพาะผลในห้องแข่ง" } as const;
    const b = await this.tour.bracket(p.tournamentId);
    const slot = b.matches.find((m) => m.id === p.slotId);
    if (!slot?.teamA || !slot.teamB) return { error: "แมตช์นี้ไม่อยู่ในสายแล้ว" } as const;
    const organizer = this.tour.isOrganizerOf(p.tournamentId, userId, info);
    const team = TourManager.teamOf(b, userId);
    const own = team?.id === slot.teamA.id ? "A" : team?.id === slot.teamB.id ? "B" : null;
    const side = asked === "A" || asked === "B" ? asked : (own ?? "A");
    if (!organizer && !own) return { error: "เฉพาะผู้เล่นของสองทีมนี้หรือผู้จัด" } as const;
    if (!organizer && side !== own) return { error: "แก้ได้เฉพาะแถวของทีมตัวเอง อีกทีมแก้ของทีมเขาเอง" } as const;
    const entry = b.teams.find((t) => t.id === (side === "A" ? slot.teamA!.id : slot.teamB!.id));
    return { side, roster: entry?.roster ?? [], organizer } as const;
  }

  /** 👤 ใครเป็นใคร: one menu per game to say which roster player each scoreboard row is. */
  private async whoIsWho(i: ButtonInteraction, pending: Pending, info: { roleIds: string[]; manageGuild: boolean }) {
    const [, , sourceId, asked, gameText] = i.customId.split(":");
    if (pending.status !== "pending") return void (await i.reply({ ephemeral: true, content: "ผลนี้บันทึกแล้ว แก้ไขได้ในเว็บ" }));
    const who = await this.whoSide(pending, i.user.id, info, asked);
    if ("error" in who) return void (await i.reply({ ephemeral: true, content: who.error }));
    if (!pending.draft.games.length) return void (await i.reply({ ephemeral: true, content: "ผลนี้ไม่มีสถิติผู้เล่นจากรูป ส่งผลใหม่พร้อมรูปสกอร์บอร์ด" }));
    const name = who.side === "A" ? pending.draft.teamAName : pending.draft.teamBName;
    const game = gameText === undefined ? null : Number(gameText);
    const components = game === null ? whoMenus(sourceId, pending.draft, who.side, who.roster, who.organizer) : oneGameMenu(sourceId, pending.draft, who.side, who.roster, game);
    const payload = {
      content: `👤 **${name}**: แต่ละเกม เลือกว่าแถวในรูป (บนลงล่าง) คือใคร ดูจากแต้มของแต่ละแถว\nแถวที่มี ? คือบอทไม่แน่ใจ เลือกแล้วบอทจะจำชื่อในเกมไว้ใช้แมตช์หน้า`,
      components,
    };
    // Pressed inside the private menu (switching team): replace it. Pressed on the result: a private reply.
    if (i.message.flags.has(MessageFlags.Ephemeral)) await i.update(payload);
    else await i.reply({ ...payload, ephemeral: true });
  }

  /** A pick from 👤 ใครเป็นใคร: the rows of that game get those players; the result post is redrawn. */
  private async onWhoPick(i: StringSelectMenuInteraction, sourceId: string, side: string, gameText: string) {
    const pending = this.pending.get(sourceId);
    if (!pending || pending.status !== "pending") return void (await i.reply({ ephemeral: true, content: "ผลนี้บันทึกแล้วหรือหมดอายุ แก้ไขได้ในเว็บ" }));
    const info = memberInfo(i.member as MemberLike, i.memberPermissions);
    const who = await this.whoSide(pending, i.user.id, info, side);
    if ("error" in who) return void (await i.reply({ ephemeral: true, content: who.error }));
    const game = Number(gameText);
    const next = applyPick(pending.draft, game, who.side, (i.values[0] ?? "").split(","), who.roster);
    if (!next) return void (await i.reply({ ephemeral: true, content: "เลือกแบบนี้ไม่ได้ ลองกด 👤 ใครเป็นใคร ใหม่" }));
    this.pending.set(sourceId, { ...pending, draft: next });
    const channel = await i.client.channels.fetch(pending.channelId).catch(() => null);
    const preview = channel?.isTextBased() && pending.previewMessageId ? await channel.messages.fetch(pending.previewMessageId).catch(() => null) : null;
    if (preview) {
      const old = preview.embeds[0]?.toJSON();
      const embed = previewEmbed(next, { tournament: null });
      await preview.edit({ embeds: [{ ...embed, description: old?.description ?? embed.description }] }).catch(() => null);
    }
    const names = next.games[game].players.filter((p) => p.side === who.side).map((p) => p.name).join(", ");
    await i.update({
      content: `✅ เกม ${game + 1}: ${names} แล้ว (อัปเดตในผลที่ส่งแล้ว) อีกทีมหรือผู้จัดตรวจแล้วกด ✅ ยืนยันผล`,
      components: game >= MAX_GAMES_SHOWN ? oneGameMenu(sourceId, next, who.side, who.roster, game) : whoMenus(sourceId, next, who.side, who.roster, who.organizer),
    });
  }

  /** Reading again or dropping a match-room result: the poster, either team, or an organizer. */
  private async canHandleBracketPost(pending: Pending, userId: string, info: { roleIds: string[]; manageGuild: boolean }) {
    const p = pending.bracket!;
    const tour = this.tour.tours.get(p.tournamentId);
    if (tour && this.tour.isOrganizer(tour, userId, info)) return true;
    const b = await this.tour.bracket(p.tournamentId).catch(() => null);
    const slot = b?.matches.find((m) => m.id === p.slotId);
    const team = b ? TourManager.teamOf(b, userId) : null;
    return Boolean(team && slot && (team.id === slot.teamA?.id || team.id === slot.teamB?.id));
  }

  /** Menus inside the bot's private messages (the team builder). */
  async onSelect(i: AnySelectMenuInteraction) {
    const [prefix, action, tid, key] = i.customId.split(":");
    if (prefix === "tp") return this.pool.onSelect(i, memberInfo(i.member as MemberLike, i.memberPermissions));
    if (prefix === "me") return this.members.onSelect(i);
    if (prefix === "tr" && (action === "tps" || action === "tpt")) return this.tour.onProductionSelect(i as StringSelectMenuInteraction, memberInfo(i.member as MemberLike, i.memberPermissions));
    if (prefix === "tr" && action === "whs") return this.onWhoPick(i as StringSelectMenuInteraction, tid, key, i.customId.split(":")[4]);
    if (prefix === "tr" && (action === "tbe" || action === "tbr" || action === "tbu") && tid && key) await this.tour.onBuilder(i, action, tid, key);
  }

  async onModal(i: ModalSubmitInteraction) {
    if (i.customId.startsWith("tr:tsm:")) return this.submitRoomResult(i);
    if (i.customId.startsWith("tp:")) return this.pool.onModal(i);
    if (i.customId.startsWith("pk:")) return this.predict.onModal(i);
    if (i.customId.startsWith("me:")) return this.members.onModal(i);
    if (i.customId.startsWith("fb:")) return this.contacts.onModal(i);
    if (i.customId.startsWith("mg:")) return this.manage.onModal(i, this.organizer(i));
    await this.tour.onModal(i);
  }

  /** The result form: the bot posts the screenshots into the match room with the typed score, then reads them as usual. */
  private async submitRoomResult(i: ModalSubmitInteraction) {
    const [, , tid, slotId] = i.customId.split(":");
    try {
      const tour = this.tour.tours.get(tid);
      const room = tour?.rooms[slotId];
      if (!tour || !room) return void (await i.reply({ ephemeral: true, content: "ไม่พบห้องแข่งนี้" }));
      const info = memberInfo(i.member as MemberLike, i.memberPermissions);
      const b = await this.tour.bracket(tid);
      const m = b.matches.find((x) => x.id === slotId);
      if (!m?.teamA || !m.teamB) return void (await i.reply({ ephemeral: true, content: "แมตช์นี้ไม่อยู่ในสายแล้ว" }));
      if (m.status === "DONE") return void (await i.reply({ ephemeral: true, content: "แมตช์นี้มีผลแล้ว ถ้าผลผิดกด ⚠️ แจ้งผู้จัด" }));
      if (b.status === "DONE") return void (await i.reply({ ephemeral: true, content: "ทัวร์นาเมนต์จบแล้ว แมตช์นี้ไม่ได้แข่ง" }));
      const team = TourManager.teamOf(b, i.user.id);
      const inMatch = team && (team.id === m.teamA.id || team.id === m.teamB.id) ? team : null;
      if (!inMatch && !this.tour.isOrganizer(tour, i.user.id, info)) return void (await i.reply({ ephemeral: true, content: "ส่งผลได้เฉพาะผู้เล่นของสองทีมนี้หรือผู้จัด" }));

      const winner = i.fields.getStringSelectValues("winner")[0] === "B" ? "B" : "A";
      const score = parseSeriesScore(i.fields.getTextInputValue("score"), winner, m.bestOf ?? b.bestOf, { A: m.teamA.name, B: m.teamB.name });
      if ("error" in score) return void (await i.reply({ ephemeral: true, content: `❌ ${score.error}\nกด 📸 ส่งผลการแข่ง ใหม่อีกครั้ง` }));
      const shots = imageAttachments([...(i.fields.getUploadedFiles("shots") ?? new Map()).values()].map((a) => ({ url: a.url, name: a.name, contentType: a.contentType, size: a.size })));
      if (!shots.length) return void (await i.reply({ ephemeral: true, content: "❌ แนบรูปสกอร์บอร์ดอย่างน้อย 1 รูป (png, jpg, webp)" }));
      const tooBig = shots.find((s) => s.size > 8 * 1024 * 1024);
      if (tooBig) return void (await i.reply({ ephemeral: true, content: `❌ รูป ${tooBig.name} ใหญ่เกิน 8 MB` }));
      await i.deferReply({ ephemeral: true });

      const files = [];
      for (const s of shots) files.push({ attachment: Buffer.from(await this.download(s.url)), name: s.name });
      const channel = await i.client.channels.fetch(room.channelId);
      if (!channel?.isSendable()) return void (await i.editReply("ส่งข้อความในห้องแข่งไม่ได้"));
      const winnerName = winner === "A" ? m.teamA.name : m.teamB.name;
      const post = await channel.send({
        content: `📸 <@${i.user.id}>${inMatch ? ` (ทีม ${inMatch.name})` : " (ผู้จัด)"} ส่งผล M${m.number}\n**${m.teamA.name} ${score.scoreA}-${score.scoreB} ${m.teamB.name}** · 🏆 ${winnerName} ชนะ`,
        files,
        allowedMentions: { parse: [] },
      });
      const problem = await this.readAndPreview(post, undefined, { posterId: i.user.id, declared: score, organizer: !inMatch });
      const saved = this.pending.get(post.id)?.status === "saved";
      await i.editReply(
        problem ?? (saved ? "✅ ส่งผลแล้ว บันทึกผลเรียบร้อย ถ้าผลผิดกด ⚠️ แจ้งผู้จัด" : `✅ ส่งผลแล้ว รอ${inMatch ? "อีกทีม" : "ทีมใดทีมหนึ่ง"}หรือผู้จัดกด ✅ ยืนยันผลในห้องแข่ง`),
      );
    } catch (e) {
      this.log("result form failed:", e instanceof Error ? e.message : e);
      const text = `❌ ${thaiError(e)}`;
      if (i.deferred || i.replied) await i.editReply({ content: text }).catch(() => null);
      else await i.reply({ ephemeral: true, content: text }).catch(() => null);
    }
  }

  /** Copies all of a post's screenshots to the website, as evidence for a score-only result. One that fails is skipped. */
  private async keepImages(message: Message) {
    const urls: string[] = [];
    for (const img of imageAttachments(this.attachmentsOf(message))) {
      const url = await this.download(img.url)
        .then((data) => this.api.upload(data, img.name, img.mediaType))
        .catch((e) => (this.log("keeping a picture failed:", e instanceof Error ? e.message : e), null));
      if (url) urls.push(url);
    }
    return urls;
  }

  /** ✅ from an admin on the original post saves it, matching how results were approved before the bot. */
  async onReaction(reaction: MessageReaction | PartialMessageReaction, user: User | PartialUser) {
    if (user.bot || reaction.emoji.name !== SAVE) return;
    const pending = this.pending.get(reaction.message.id);
    if (!pending || pending.status !== "pending") return;
    const guild = reaction.message.guild ?? (await reaction.client.guilds.fetch(pending.guildId).catch(() => null));
    const member = guild ? await guild.members.fetch(user.id).catch(() => null) : null;
    const info = memberInfo(member);
    const allowed = pending.bracket ? await this.tour.canConfirm(pending.bracket, user.id, info) : canSave(info, this.settingsFor(pending.guildId));
    if (!allowed) return;
    const channel = await reaction.client.channels.fetch(pending.channelId).catch(() => null);
    const preview = channel?.isTextBased() && pending.previewMessageId ? await channel.messages.fetch(pending.previewMessageId).catch(() => null) : null;
    const res = await this.save(reaction.message.id, { id: user.id, info }, preview);
    if (res.ok) await this.markSource(pending, reaction.message.id, reaction.client);
    else if (preview && res.text) await preview.reply({ content: `<@${user.id}> ${res.text}`, allowedMentions: { users: [user.id] } }).catch(() => null);
  }

  /** The bot's own ✅ on the original post shows at a glance that it was recorded. */
  private async markSource(pending: Pending | undefined, sourceId: string, client: Client) {
    if (!pending) return;
    const channel = await client.channels.fetch(pending.channelId).catch(() => null);
    const source = channel?.isTextBased() ? await channel.messages.fetch(sourceId).catch(() => null) : null;
    await source?.react(SAVE).catch(() => null);
  }

  // ---------- Commands ----------

  async onCommand(i: ChatInputCommandInteraction) {
    if (["tour", "register", "roster"].includes(i.commandName)) return this.tour.onCommand(i, memberInfo(i.member as MemberLike, i.memberPermissions));
    if (i.commandName === "pool") return this.pool.onCommand(i, memberInfo(i.member as MemberLike, i.memberPermissions));
    if (i.commandName === "coins" || i.commandName === "predict") return this.predict.onCommand(i, memberInfo(i.member as MemberLike, i.memberPermissions));
    if (i.commandName === "trash") {
      // The trash bin is Bank's on the website too: helpers may not restore or empty it.
      const info = memberInfo(i.member as MemberLike, i.memberPermissions);
      return this.trash.onCommand(i, !info.helper && canSave(info, this.settingsFor(i.guildId ?? "")));
    }
    if (i.commandName === "link" || i.commandName === "linkreq") return this.links.onCommand(i, canSave(memberInfo(i.member as MemberLike, i.memberPermissions), this.settingsFor(i.guildId ?? "")));
    if (i.commandName === "mmr" || i.commandName === "search") return this.ladder.onCommand(i);
    if (["me", "myteam", "guild"].includes(i.commandName)) return this.members.onCommand(i);
    if (i.commandName === "facebook") return this.contacts.onCommand(i);
    if (i.commandName === "manage") return this.manage.onCommand(i, this.organizer(i));
    try {
      if (i.commandName === "blacklist" || i.commandName === "season") {
        const info = memberInfo(i.member as MemberLike, i.memberPermissions);
        const organizer = canSave(info, this.settingsFor(i.guildId!));
        return await (i.commandName === "season" ? this.season.onCommand(i, organizer) : this.blacklist.onCommand(i, organizer));
      }
      switch (i.commandName) {
        case "setup":
          return await this.setup(i);
        case "setup-off":
          return await this.setupOff(i);
        case "rank": {
          const { game, error } = await this.ladder.pickGame(i.options.getString("game"));
          if (error) return void (await i.reply({ ephemeral: true, content: error }));
          await i.deferReply();
          const top = i.options.getInteger("top") ?? 10;
          const page = await this.api.get<Page<RankedTeam>>(`/rankings/teams?limit=${top}${game ? `&gameId=${encodeURIComponent(game.id)}` : ""}`);
          return void (await i.editReply({ embeds: [teamRankingEmbed(page.data, this.siteUrl, game)] }));
        }
        case "players": {
          await i.deferReply();
          const sort = (i.options.getString("sort") ?? "pts") as PlayerSort;
          if (!(sort in PLAYER_SORTS)) return void (await i.editReply("ไม่รู้จักการเรียงแบบนี้"));
          const top = i.options.getInteger("top") ?? 10;
          const page = await this.api.get<Page<RankedPlayer>>(`/rankings/players?sort=${sort}&minGames=1&limit=${top}`);
          return void (await i.editReply({ embeds: [playerRankingEmbed(page.data, sort, this.siteUrl)] }));
        }
        case "team": {
          await i.deferReply();
          const id = await this.findId("teams", i.options.getString("name", true));
          if (!id) return void (await i.editReply("ไม่พบทีมนี้"));
          return void (await i.editReply({ embeds: [teamEmbed(await this.api.get<TeamDetail>(`/teams/${id}`), this.siteUrl)] }));
        }
        case "player": {
          await i.deferReply();
          const id = await this.findId("players", i.options.getString("name", true));
          if (!id) return void (await i.editReply("ไม่พบผู้เล่นนี้"));
          return void (await i.editReply({ embeds: [playerEmbed(await this.api.get<PlayerDetail>(`/players/${id}`), this.siteUrl)] }));
        }
        case "position": {
          await i.deferReply({ ephemeral: true });
          const position = i.options.getString("position", true);
          const out = await this.api.post<{ players: { name: string }[] }>(`/members/${i.user.id}/position`, { position });
          return void (await i.editReply(`✅ ตั้งตำแหน่ง ${out.players.map((p) => `**${p.name}**`).join(", ")} เป็น **${positionLabel(position)}** แล้ว (ขึ้นที่เว็บด้วย)`));
        }
        case "matches": {
          await i.deferReply();
          const page = await this.api.get<Page<Match>>("/matches?limit=8");
          return void (await i.editReply({ embeds: [matchesEmbed(page.data, this.siteUrl)] }));
        }
      }
    } catch (e) {
      this.log("command failed:", e instanceof Error ? e.message : e);
      const text = thaiError(e);
      if (i.deferred || i.replied) await i.editReply(text).catch(() => null);
      else await i.reply({ ephemeral: true, content: text }).catch(() => null);
    }
  }

  /** An id from autocomplete, or the closest name match for typed text. */
  private async findId(kind: "teams" | "players", value: string) {
    const list = await this.api.get<Page<{ id: string; name: string }>>(`/${kind}?search=${encodeURIComponent(value)}&limit=25`);
    const byId = list.data.find((x) => x.id === value);
    if (byId) return byId.id;
    if (/^c[a-z0-9]{20,}$/.test(value)) {
      const direct = await this.api.get<{ id: string }>(`/${kind}/${value}`).catch(() => null);
      if (direct) return direct.id;
    }
    return (list.data.find((x) => x.name.toLowerCase() === value.toLowerCase()) ?? list.data[0])?.id ?? null;
  }

  async onAutocomplete(i: AutocompleteInteraction) {
    if (["tour", "register", "roster"].includes(i.commandName)) return this.tour.onAutocomplete(i);
    if (i.commandName === "pool") return this.pool.onAutocomplete(i);
    if (i.commandName === "blacklist") return this.blacklist.onAutocomplete(i);
    if (i.commandName === "season") return this.season.onAutocomplete(i);
    if (i.commandName === "predict") return this.predict.onAutocomplete(i);
    if (i.commandName === "manage") return this.manage.onAutocomplete(i, this.organizer(i));
    if (["me", "myteam", "guild"].includes(i.commandName)) return this.members.onAutocomplete(i);
    if (i.commandName === "mmr" || i.commandName === "rank") return this.ladder.gameChoices(i);
    const focused = i.options.getFocused(true);
    try {
      if (i.commandName === "setup" && focused.name === "tournament") {
        const { data } = await this.api.get<Page<Tournament>>("/tournaments?limit=200");
        const q = focused.value.toLowerCase();
        const status = { ONGOING: "กำลังแข่ง", UPCOMING: "กำลังจะมาถึง", COMPLETED: "จบแล้ว" };
        return void (await i.respond(
          data.filter((t) => t.name.toLowerCase().includes(q)).slice(0, 25).map((t) => ({ name: `${t.name} (${status[t.status]})`.slice(0, 100), value: t.id })),
        ));
      }
      if ((i.commandName === "team" || i.commandName === "player") && focused.name === "name") {
        const kind = i.commandName === "team" ? "teams" : "players";
        const { data } = await this.api.get<Page<{ id: string; name: string; team?: { name: string } | null }>>(`/${kind}?search=${encodeURIComponent(focused.value)}&limit=25`);
        return void (await i.respond(data.map((x) => ({ name: `${x.name}${x.team ? ` (${x.team.name})` : ""}`.slice(0, 100), value: x.id }))));
      }
      await i.respond([]);
    } catch {
      await i.respond([]).catch(() => null);
    }
  }

  private async setup(i: ChatInputCommandInteraction) {
    if (!i.guildId) return;
    const s = this.settingsFor(i.guildId);
    const channel = i.options.getChannel("results_channel")?.id ?? i.channelId;
    const role = i.options.getRole("admin_role");
    const tournament = i.options.getString("tournament");
    const announce = i.options.getChannel("announce_channel");
    if (!s.channelIds.includes(channel)) s.channelIds.push(channel);
    if (role) s.adminRoleId = role.id;
    if (announce) s.announceChannelId = announce.id;
    let tournamentName: string | null = null;
    if (tournament) {
      const t = await this.api.get<Tournament>(`/tournaments/${encodeURIComponent(tournament)}`).catch(() => null);
      if (!t) return void (await i.reply({ ephemeral: true, content: "ไม่พบทัวร์นาเมนต์นี้ ให้เลือกจากรายการที่ขึ้นมาตอนพิมพ์" }));
      s.tournamentId = t.id;
      tournamentName = t.name;
    }
    this.settings.set(i.guildId, s);
    const current = await pickTournament(this.api, s).catch(() => null);
    await i.reply({
      ephemeral: true,
      content: [
        "✅ ตั้งค่าแล้ว",
        `• ห้องที่อ่านผล: ${s.channelIds.map((c) => `<#${c}>`).join(", ")}`,
        `• ยศที่กดบันทึกได้: ${s.adminRoleId ? `<@&${s.adminRoleId}>` : "เฉพาะคนที่มีสิทธิ์จัดการเซิร์ฟเวอร์"}`,
        `• บันทึกเข้า: ${tournamentName ?? current?.name ?? "ยังไม่มีทัวร์นาเมนต์ในเว็บ"}${s.tournamentId ? "" : " (รายการที่กำลังแข่งอยู่)"}`,
        `• ห้องประกาศผล: ${s.announceChannelId ? `<#${s.announceChannelId}>` : "ปิด"}`,
        "",
        "ส่งรูปสกอร์บอร์ดพร้อมข้อความ เช่น `WD 2-0 Pai Nai` ในห้องที่อ่านผล แล้วบอทจะตอบกลับให้ตรวจและกดบันทึก",
      ].join("\n"),
      allowedMentions: { parse: [] },
    });
  }

  private async setupOff(i: ChatInputCommandInteraction) {
    if (!i.guildId) return;
    const s = this.settingsFor(i.guildId);
    if (i.options.getString("what", true) === "announce") {
      s.announceChannelId = null;
      this.settings.set(i.guildId, s);
      return void (await i.reply({ ephemeral: true, content: "ปิดการประกาศผลแล้ว" }));
    }
    s.channelIds = s.channelIds.filter((c) => c !== i.channelId);
    this.settings.set(i.guildId, s);
    await i.reply({ ephemeral: true, content: "หยุดอ่านผลในห้องนี้แล้ว" });
  }

  /** Right-click → Apps → read this post: for posts sent before the bot was online, or outside the results channel. */
  async onReadPostCommand(i: MessageContextMenuCommandInteraction) {
    if (!i.guildId) return;
    if (!canSave(memberInfo(i.member as MemberLike, i.memberPermissions), this.settingsFor(i.guildId))) {
      return void (await i.reply({ ephemeral: true, content: "เฉพาะแอดมินที่ใช้คำสั่งนี้ได้" }));
    }
    if (!imageAttachments(this.attachmentsOf(i.targetMessage)).length) return void (await i.reply({ ephemeral: true, content: "โพสต์นี้ไม่มีรูปสกอร์บอร์ด" }));
    await i.deferReply({ ephemeral: true });
    const err = await this.readAndPreview(i.targetMessage);
    await i.editReply(err ?? "อ่านแล้ว ดูสรุปผลใต้โพสต์นั้น");
  }

  // ---------- Announcements ----------

  /** Posts newly recorded series (from Discord or the website) to each server's announcement channel. */
  async announceNew(client: Client) {
    const { data } = await this.api.get<Page<Match>>("/matches?sort=created&limit=20");
    for (const [guildId, s] of this.settings.entries()) {
      if (!s.announceChannelId) continue;
      let tracker = this.trackers.get(guildId);
      if (!tracker) this.trackers.set(guildId, (tracker = new AnnounceTracker()));
      // Tournaments run by the bot in this server announce their own results.
      const own = new Set(this.tour.toursIn(guildId).map((t) => t.tournamentId));
      const fresh = tracker.fresh(data).filter((m) => !own.has(m.tournament.id));
      if (!fresh.length) continue;
      const channel = await client.channels.fetch(s.announceChannelId).catch(() => null);
      if (!channel?.isSendable()) continue;
      for (const m of fresh) {
        const detail = await this.api.get<MatchDetail>(`/matches/${m.id}`).catch(() => null);
        if (detail) await channel.send({ embeds: [announcementEmbed(detail, this.siteUrl) as APIEmbed], components: linkButton(siteLink(this.siteUrl, `/matches/${m.id}`)) }).catch((e) => this.log("announce failed:", e?.message));
      }
    }
  }
}

export { ApiError };
