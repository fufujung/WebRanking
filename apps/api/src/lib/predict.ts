/**
 * The prediction game (ทายผล): free coins, Twitch style. Everyone with a Discord account gets coins for
 * logging in each day and for watching while a tournament is live, and stakes them on who wins a bracket
 * match or the whole tournament. Winners share the losers' coins in proportion to their stake.
 *
 * Coins are never sold, bought or exchanged for money: they only rank predictors. Prizes (shop codes,
 * gear) go to the top of a leaderboard and are handed out by organizers (rewards.ts).
 *
 * Organizers open every market themselves (a bracket match, the champion or a pair of two teams): nothing is
 * opened automatically, so Discord only gets the cards they asked for. Once opened, syncPredictions() keeps a
 * market in step with the bracket: it settles, refunds or reopens it whenever the bracket changes, so an
 * overturned result moves the coins back.
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db.js";
import { fail, notFound } from "./errors.js";
import { bestOfFor } from "./competition.js";
import type { Slot } from "./bracket.js";
import { makeReadRefresh } from "./readRefresh.js";

type Tx = Prisma.TransactionClient;

export const COINS = {
  /** Given once, the first time someone plays. */
  welcome: 100,
  /** Each Thai day, plus streakStep for every day in a row (up to streakMax extra days). */
  daily: 20,
  streakStep: 2,
  streakMax: 5,
  /** For watching while a tournament is live: every watchEveryMinutes, at most watchPerDay times a day. */
  watch: 2,
  watchEveryMinutes: 5,
  watchPerDay: 10,
};

const BKK_MS = 7 * 3600_000;
/** The Thai calendar day (yyyy-mm-dd) of a moment. */
export const thaiDay = (d = new Date()) => new Date(d.getTime() + BKK_MS).toISOString().slice(0, 10);
const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10);

// Everything that moves coins runs one at a time, so two clicks can never spend the same coins twice.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

const noControl = /^[^\u0000-\u001f\u007f]*$/;
/** Who is playing: the Discord name and avatar, kept fresh for the leaderboards. */
export const profileInput = z.object({
  name: z.string().trim().min(1).max(100).regex(noControl).optional(),
  avatarUrl: z.string().trim().url().max(500).nullish(),
});

const parseIds = (json: string): string[] => {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

async function addCoins(tx: Tx, discordId: string, amount: number, kind: string, extra: { marketId?: string; note?: string } = {}) {
  if (!amount) return;
  await tx.predictor.update({ where: { discordId }, data: { coins: { increment: amount } } });
  await tx.coinTx.create({ data: { discordId, amount, kind, marketId: extra.marketId ?? null, note: extra.note ?? null } });
}

/** The predictor's wallet, made (with the welcome coins) the first time they play. */
async function predictor(tx: Tx, discordId: string, profile: z.infer<typeof profileInput>) {
  const found = await tx.predictor.findUnique({ where: { discordId } });
  if (found) {
    const data = { ...(profile.name && profile.name !== found.name ? { name: profile.name } : {}), ...(profile.avatarUrl !== undefined && profile.avatarUrl !== found.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}) };
    return Object.keys(data).length ? tx.predictor.update({ where: { discordId }, data }) : found;
  }
  await tx.predictor.create({ data: { discordId, name: profile.name ?? "ผู้เล่น", avatarUrl: profile.avatarUrl ?? null } });
  await addCoins(tx, discordId, COINS.welcome, "WELCOME", { note: "เหรียญต้อนรับ" });
  return tx.predictor.findUniqueOrThrow({ where: { discordId } });
}

/** How many coins today's login gives after `streak` days in a row (counting today). */
export const dailyAmount = (streak: number) => COINS.daily + Math.min(Math.max(streak - 1, 0), COINS.streakMax) * COINS.streakStep;

/** The daily coins, once per Thai day. Coming back the next day keeps the streak going. */
export function claimDaily(discordId: string, body: unknown, now = new Date()) {
  const profile = profileInput.parse(body ?? {});
  return serial(() =>
    prisma.$transaction(async (tx) => {
      const welcome = (await tx.predictor.count({ where: { discordId } })) ? 0 : COINS.welcome;
      const p = await predictor(tx, discordId, profile);
      const today = thaiDay(now);
      if (p.lastDaily === today) throw fail(409, "Already claimed today", "วันนี้รับเหรียญไปแล้ว พรุ่งนี้มารับใหม่นะ", { coins: p.coins, streak: p.streak });
      const streak = p.lastDaily === dayBefore(today) ? p.streak + 1 : 1;
      const amount = dailyAmount(streak);
      await tx.predictor.update({ where: { discordId }, data: { streak, lastDaily: today } });
      await addCoins(tx, discordId, amount, "DAILY", { note: `เข้าเว็บต่อเนื่อง ${streak} วัน` });
      return { amount, welcome, streak, coins: p.coins + amount };
    }),
  );
}

/**
 * Coins for watching: the website asks every few minutes while the page is open. They are only given while
 * a tournament is being played, at most every watchEveryMinutes and watchPerDay times a day.
 */
export function watchCoins(discordId: string, body: unknown, now = new Date()) {
  const profile = profileInput.parse(body ?? {});
  return serial(() =>
    prisma.$transaction(async (tx) => {
      const live = await tx.tournament.count({ where: { bracketStatus: "LIVE" } });
      const p = await predictor(tx, discordId, profile);
      const today = thaiDay(now);
      const count = p.watchDay === today ? p.watchToday : 0;
      const tooSoon = p.lastWatch && now.getTime() - p.lastWatch.getTime() < (COINS.watchEveryMinutes * 60 - 20) * 1000;
      if (!live || tooSoon || count >= COINS.watchPerDay) return { amount: 0, coins: p.coins, live: live > 0, watchedToday: count, max: COINS.watchPerDay };
      await tx.predictor.update({ where: { discordId }, data: { watchDay: today, watchToday: count + 1, lastWatch: now } });
      await addCoins(tx, discordId, COINS.watch, "WATCH", { note: "ดูการแข่งสด" });
      return { amount: COINS.watch, coins: p.coins + COINS.watch, live: true, watchedToday: count + 1, max: COINS.watchPerDay };
    }),
  );
}

// ---------- Markets ----------

type Outcome = { kind: "none" } | { kind: "refund" } | { kind: "winner"; teamId: string };

/**
 * Brings every bet of a market to what its outcome pays: nothing yet, the stake back (refund), or the
 * winners' share of the pool. Only the difference from what was already paid moves, so it can run again
 * and again, and a reopened or overturned result takes the coins back. Taking a result back leaves the
 * market closed: the winner is already known, so it must not take picks again until an organizer reopens it.
 */
async function applyOutcome(tx: Tx, marketId: string, outcome: Outcome) {
  const bets = await tx.bet.findMany({ where: { marketId } });
  const winners = outcome.kind === "winner" ? bets.filter((b) => b.teamId === outcome.teamId) : [];
  const pool = bets.reduce((n, b) => n + b.amount, 0);
  const winPool = winners.reduce((n, b) => n + b.amount, 0);
  // Nobody picked the winner: everyone gets their coins back.
  const refundAll = outcome.kind === "refund" || (outcome.kind === "winner" && winPool === 0);
  // Shares are rounded down; the coins left over go one each to the biggest winning picks (earliest first),
  // so the whole pool is paid out.
  const share = (b: (typeof bets)[number]) => b.amount + Math.floor(((pool - winPool) * b.amount) / winPool);
  const bonus = new Set<string>();
  if (outcome.kind === "winner" && !refundAll) {
    let left = pool - winners.reduce((n, b) => n + share(b), 0);
    const order = [...winners].sort((x, y) => y.amount - x.amount || x.createdAt.getTime() - y.createdAt.getTime() || x.id.localeCompare(y.id));
    for (const b of order) if (left-- > 0) bonus.add(b.id);
  }
  for (const b of bets) {
    const target = outcome.kind === "none" ? null : refundAll ? b.amount : b.teamId === (outcome as { teamId: string }).teamId ? share(b) + (bonus.has(b.id) ? 1 : 0) : 0;
    const diff = (target ?? 0) - (b.payout ?? 0);
    if (diff) await addCoins(tx, b.discordId, diff, diff > 0 ? (refundAll ? "REFUND" : "PAYOUT") : "ADJUST", { marketId, note: diff < 0 ? "ผลการแข่งถูกแก้ไข" : undefined });
    if (target !== b.payout) await tx.bet.update({ where: { id: b.id }, data: { payout: target } });
  }
  const status = outcome.kind === "none" ? undefined : refundAll ? "REFUNDED" : "SETTLED";
  const m = await tx.market.findUniqueOrThrow({ where: { id: marketId } });
  const data =
    outcome.kind === "none"
      ? m.status === "SETTLED" || m.status === "REFUNDED"
        ? { status: "CLOSED", winnerTeamId: null, settledAt: null }
        : null
      : { status: status!, winnerTeamId: outcome.kind === "winner" ? outcome.teamId : null, settledAt: m.settledAt ?? new Date() };
  // Already in that state (the usual case for a finished match on every later sync): nothing is written.
  const same = data && data.status === m.status && data.winnerTeamId === m.winnerTeamId && (data.settledAt === null) === (m.settledAt === null);
  if (data && !same) await tx.market.update({ where: { id: marketId }, data });
}

/**
 * True when a market already shows this outcome, so a sync has nothing to change and opens no
 * transaction for it. Picks are only taken while a market is open, and every outcome change pays or
 * takes back inside one transaction, so a market in the outcome's state has its picks paid to match.
 */
function showsOutcome(m: { status: string; winnerTeamId: string | null }, outcome: Outcome) {
  if (outcome.kind === "none") return m.status !== "SETTLED" && m.status !== "REFUNDED";
  if (outcome.kind === "refund") return m.status === "REFUNDED" && m.winnerTeamId === null;
  return (m.status === "SETTLED" || m.status === "REFUNDED") && m.winnerTeamId === outcome.teamId;
}

/** Gives every stake back and forgets the picks: the teams of the match changed. */
async function clearBets(tx: Tx, marketId: string) {
  await applyOutcome(tx, marketId, { kind: "none" });
  const bets = await tx.bet.findMany({ where: { marketId } });
  for (const b of bets) await addCoins(tx, b.discordId, b.amount, "REFUND", { marketId, note: "ทีมในแมตช์เปลี่ยน" });
  await tx.bet.deleteMany({ where: { marketId } });
}

const sameTeams = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Each match, game and the champion pick are brought up to date in their own short transaction. The work is
 * safe to repeat, and one long transaction over the whole bracket held the database for minutes on the VPS
 * (and was cut off at its timeout, so nothing was saved).
 */
const step = <T>(fn: (tx: Tx) => Promise<T>) => prisma.$transaction(fn, { timeout: 15_000 });

async function syncTournament(tournamentId: string) {
  const t = await prisma.tournament.findUnique({
    where: { id: tournamentId },
    select: { id: true, format: true, special: true, status: true, rosterMin: true, _count: { select: { matches: true } }, bestOf: true, finalBestOf: true, bracketStatus: true, entries: { select: { teamId: true, placement: true, _count: { select: { roster: true } } } }, bracketMatches: true, markets: true },
  });
  if (!t) return;
  const markets = new Map(t.markets.map((m) => [m.key, m]));
  const live = new Set<string>();
  /**
   * The market of a match (or of one game in it), brought up to date with its teams and start time.
   * Only markets an organizer opened are kept up to date: a missing one is made only with create (the games
   * of a match the organizer opened).
   */
  const ensure = async (tx: Tx, kind: "MATCH" | "GAME" | "CUSTOM", key: string, teams: string[], locksAt: Date | null, create = false) => {
    live.add(key);
    let m = markets.get(key);
    // A game of a match the organizer opened opens with it.
    if (!m) return create ? tx.market.create({ data: { tournamentId, kind, key, teamIds: JSON.stringify(teams), locksAt, reopenedAt: locksAt ? null : new Date() } }) : null;
    if (!sameTeams(parseIds(m.teamIds), teams)) {
      await clearBets(tx, m.id);
      m = await tx.market.update({ where: { id: m.id }, data: { teamIds: JSON.stringify(teams), status: "OPEN", winnerTeamId: null, settledAt: null } });
    }
    // A new start time is when predicting closes, even if the organizer had opened the market by hand before.
    if ((m.locksAt?.getTime() ?? null) !== (locksAt?.getTime() ?? null)) m = await tx.market.update({ where: { id: m.id }, data: { locksAt, ...(locksAt ? { reopenedAt: null } : {}) } });
    return m;
  };
  /**
   * Nothing to change for this market (teams, start time and outcome already as they should be): no
   * transaction. Reads sync every 30 s; writing every match and game of a 32-team bracket each time held
   * the database so long that other requests timed out during the 2026-12-22 tournament.
   */
  const unchanged = (key: string, teams: string[], locksAt: Date | null, outcome: Outcome) => {
    const m = markets.get(key);
    if (!m || !sameTeams(parseIds(m.teamIds), teams) || (m.locksAt?.getTime() ?? null) !== (locksAt?.getTime() ?? null) || !showsOutcome(m, outcome)) return false;
    live.add(key);
    return true;
  };
  for (const slot of t.bracketMatches) {
    if (!slot.teamAId || !slot.teamBId) continue;
    const teams = [slot.teamAId, slot.teamBId];
    const played = slot.status === "DONE" && slot.outcome === "PLAYED";
    const outcome: Outcome = slot.status !== "DONE" ? { kind: "none" } : played && slot.winnerId && teams.includes(slot.winnerId) ? { kind: "winner", teamId: slot.winnerId } : { kind: "refund" };
    // A match nobody opened for predictions is left alone.
    if (!markets.has(slot.code)) continue;
    if (!unchanged(slot.code, teams, slot.scheduledAt, outcome)) await step(async (tx) => applyOutcome(tx, (await ensure(tx, "MATCH", slot.code, teams, slot.scheduledAt))!.id, outcome));

    // Each game of a series (BO3 = 3 games, BO5 = 5) is predicted on its own. Games that were not
    // played (a 3-0 in a BO5) or a series recorded without game scores give the coins back.
    const bestOf = bestOfFor(t, slot as Pick<Slot, "stage" | "round">, t.bracketMatches as Pick<Slot, "stage" | "round">[]);
    if (bestOf < 3) continue;
    const match = played && slot.matchId ? await prisma.match.findUnique({ where: { id: slot.matchId }, select: { teamAId: true, teamBId: true, games: { select: { number: true, scoreA: true, scoreB: true } } } }) : null;
    for (let n = 1; n <= bestOf; n++) {
      const game = match?.games.find((x) => x.number === n);
      const winner = game && game.scoreA !== game.scoreB ? (game.scoreA > game.scoreB ? match!.teamAId : match!.teamBId) : null;
      const result: Outcome = slot.status !== "DONE" ? { kind: "none" } : winner && teams.includes(winner) ? { kind: "winner", teamId: winner } : { kind: "refund" };
      // The games of a match the organizer opened open with it.
      if (!unchanged(`${slot.code}#${n}`, teams, slot.scheduledAt, result)) await step(async (tx) => applyOutcome(tx, (await ensure(tx, "GAME", `${slot.code}#${n}`, teams, slot.scheduledAt, true))!.id, result));
    }
  }
  // Matches and games gone from the bracket (reset, a team moved out, fewer games): everyone gets their coins back.
  for (const m of t.markets) if ((m.kind === "MATCH" || m.kind === "GAME") && !isRoundKey(m.key) && !live.has(m.key) && m.status !== "REFUNDED") await step((tx) => applyOutcome(tx, m.id, { kind: "refund" }));

  // The champion: open while teams sign up and the bracket is drafted, closed once play starts.
  const teams = t.entries.map((e) => e.teamId);
  // The pair of a two-side special event, from before organizers opened every pair themselves: it is no longer
  // made, but one that exists still follows the event's two teams until its organizer settles it.
  const specialPair = markets.get("SPECIAL_PAIR");
  if (specialPair && t.special && !t.format && teams.length === 2 && t.entries.every((e) => e._count.roster >= t.rosterMin)) {
    await step(async (tx) => {
      const pair = (await ensure(tx, "CUSTOM", "SPECIAL_PAIR", teams, null))!;
      if (!sameTeams(parseIds(specialPair.teamIds), teams)) {
        // New teams: the rounds start over with them.
        for (const r of t.markets.filter((x) => x.key.startsWith("SPECIAL_PAIR#"))) {
          await clearBets(tx, r.id);
          await tx.market.update({ where: { id: r.id }, data: { teamIds: JSON.stringify(teams), status: "CLOSED", winnerTeamId: null, settledAt: null } });
        }
        await openNextRound(tx, specialPair);
      }
      // Closed once the event starts, unless the organizer opened it again by hand.
      if (pair.status === "OPEN" && !pair.reopenedAt && (t.status !== "UPCOMING" || t._count.matches > 0)) await tx.market.update({ where: { id: pair.id }, data: { status: "CLOSED" } });
    });
  } else if (specialPair && specialPair.status !== "REFUNDED") {
    await step(async (tx) => {
      await applyOutcome(tx, specialPair.id, { kind: "refund" });
      await finishSeries(tx, specialPair.id);
    });
  }
  // Hand-made pairs follow a result recorded for their two teams after they were set up: each round from
  // its game, the pair from the match (a draw gives the coins back). The match is over, so predicting ends.
  for (const pair of t.markets.filter((m) => m.kind === "CUSTOM" && m.status !== "SETTLED" && m.status !== "REFUNDED")) {
    const [a, b] = parseIds(pair.teamIds);
    const match = await prisma.match.findFirst({
      where: { tournamentId, createdAt: { gte: pair.createdAt }, OR: [{ teamAId: a, teamBId: b }, { teamAId: b, teamBId: a }] },
      orderBy: { createdAt: "asc" },
      include: { games: { select: { number: true, scoreA: true, scoreB: true } } },
    });
    if (!match) continue;
    await step(async (tx) => {
      for (const r of t.markets.filter((x) => x.key.startsWith(`${pair.key}#`) && x.status !== "SETTLED" && x.status !== "REFUNDED")) {
        const game = match.games.find((g) => g.number === Number(r.key.split("#")[1]));
        if (!game) continue; // not played: given back once the pair is settled
        const winner = game.scoreA === game.scoreB ? null : game.scoreA > game.scoreB ? match.teamAId : match.teamBId;
        await applyOutcome(tx, r.id, winner ? { kind: "winner", teamId: winner } : { kind: "refund" });
      }
      await applyOutcome(tx, pair.id, match.winnerId ? { kind: "winner", teamId: match.winnerId } : { kind: "refund" });
      await finishSeries(tx, pair.id);
    });
  }
  // The champion pick exists only once an organizer opened it.
  const champMarket = markets.get("CHAMPION");
  if (champMarket) await step(async (tx) => {
    let champ = champMarket;
    if (t.format && teams.length >= 2) {
      const first = t.bracketMatches.map((s) => s.scheduledAt?.getTime()).filter((x): x is number => x !== undefined).sort((a, b) => a - b)[0];
      const locksAt = first !== undefined ? new Date(first) : null;
      if (!sameTeams(parseIds(champ.teamIds), teams)) {
        // Picks of a team that left get their coins back; the rest stay.
        const gone = await tx.bet.findMany({ where: { marketId: champ.id, teamId: { notIn: teams } } });
        for (const b of gone) await addCoins(tx, b.discordId, b.amount - (b.payout ?? 0), "REFUND", { marketId: champ.id, note: "ทีมที่ทายถอนตัว" });
        await tx.bet.deleteMany({ where: { id: { in: gone.map((b) => b.id) } } });
        champ = await tx.market.update({ where: { id: champ.id }, data: { teamIds: JSON.stringify(teams) } });
      }
      if ((champ.locksAt?.getTime() ?? null) !== (locksAt?.getTime() ?? null)) champ = await tx.market.update({ where: { id: champ.id }, data: { locksAt } });
      const winner = t.bracketStatus === "DONE" ? t.entries.find((e) => e.placement === 1)?.teamId : undefined;
      await applyOutcome(tx, champ.id, t.bracketStatus !== "DONE" ? { kind: "none" } : winner ? { kind: "winner", teamId: winner } : { kind: "refund" });
    } else if (champ.status !== "REFUNDED") await applyOutcome(tx, champ.id, { kind: "refund" });
  });
}

/** How stale a tournament's markets may be when a page or the stream overlay reads them. */
const READ_SYNC_MS = 30_000;

async function timedSync(tournamentId: string) {
  const started = Date.now();
  await syncTournament(tournamentId);
  if (Date.now() - started > 5_000) console.warn(`Prediction sync of ${tournamentId} took ${Date.now() - started} ms`);
}

/**
 * Every change to a bracket syncs on the spot (syncPredictions). Reads (pages, the stream overlay, the bot's
 * cards) only re-check now and then: syncing on every read queued all requests behind a write transaction,
 * which a stream overlay polling every few seconds turned into constant load. A read after a restart waits
 * for the first sync; later stale reads answer straight away and one background sync catches up.
 */
const marketSync = makeReadRefresh({
  refresh: timedSync,
  schedule: serial,
  maxAgeMs: READ_SYNC_MS,
  onBackgroundError: (_id, e) => console.error("Background prediction sync failed:", e),
});

/** Opens, settles, refunds or reopens a tournament's markets to match its bracket. Safe to call any time. */
export function syncPredictions(tournamentId: string) {
  return marketSync.now(tournamentId);
}

const syncForRead = (tournamentId: string) => marketSync.forRead(tournamentId);

/** A round of a pair set up by hand ("<pair key>#<n>"), not a game of a bracket match. */
export const isRoundKey = (key: string) => {
  const [pair, n] = key.split("#");
  return Boolean(n) && (pair.startsWith("custom:") || pair === "SPECIAL_PAIR");
};
const MAX_ROUNDS = 7;
const roundsNeeded = (bestOf: number) => Math.floor(bestOf / 2) + 1;

/** Makes the rounds 1..bestOf of a hand-made pair (rounds past it are taken away with the coins given back). */
async function setRounds(tx: Tx, pair: { id: string; tournamentId: string; key: string; teamIds: string }, bestOf: number) {
  const rounds = await tx.market.findMany({ where: { tournamentId: pair.tournamentId, key: { startsWith: `${pair.key}#` } } });
  for (const r of rounds) {
    if (Number(r.key.split("#")[1]) <= bestOf) continue;
    if (r.status === "SETTLED") throw fail(409, "That round has a result", `รอบ ${r.key.split("#")[1]} มีผลแล้ว ลดจำนวนรอบไม่ได้`);
    await applyOutcome(tx, r.id, { kind: "refund" });
    await tx.bet.deleteMany({ where: { marketId: r.id } });
    await tx.market.delete({ where: { id: r.id } });
  }
  for (let n = 1; n <= bestOf && bestOf > 1; n++) {
    if (rounds.some((r) => r.key === `${pair.key}#${n}`)) continue;
    // Only the round being played is open; the next one opens when this one has its result.
    await tx.market.create({ data: { tournamentId: pair.tournamentId, kind: "GAME", key: `${pair.key}#${n}`, teamIds: pair.teamIds, status: "CLOSED" } });
  }
  await tx.market.update({ where: { id: pair.id }, data: { bestOf: bestOf > 1 ? bestOf : null } });
  await openNextRound(tx, pair);
}

const roundNo = (key: string) => Number(key.split("#")[1]);

/** Opens the first round without a result, unless a round is open already or the match is over. */
async function openNextRound(tx: Tx, pair: { id: string; tournamentId: string; key: string }) {
  const p = await tx.market.findUniqueOrThrow({ where: { id: pair.id } });
  if (p.status === "SETTLED" || p.status === "REFUNDED") return;
  const rounds = (await tx.market.findMany({ where: { tournamentId: pair.tournamentId, key: { startsWith: `${pair.key}#` } } })).sort((a, b) => roundNo(a.key) - roundNo(b.key));
  if (rounds.some((r) => r.status === "OPEN")) return;
  const next = rounds.find((r) => r.status !== "SETTLED" && r.status !== "REFUNDED");
  if (next) await tx.market.update({ where: { id: next.id }, data: statusData("OPEN") });
}

/**
 * After a round's result: once a team has won enough rounds (3 of a BO5) the pair is won by it, and the
 * rounds that were not played give their coins back. Settling the pair itself also ends its open rounds.
 */
async function finishSeries(tx: Tx, pairId: string) {
  const pair = await tx.market.findUniqueOrThrow({ where: { id: pairId } });
  const rounds = await tx.market.findMany({ where: { tournamentId: pair.tournamentId, key: { startsWith: `${pair.key}#` } } });
  if (pair.status !== "SETTLED" && pair.status !== "REFUNDED" && pair.bestOf) {
    const wins = new Map<string, number>();
    for (const r of rounds) if (r.status === "SETTLED" && r.winnerTeamId) wins.set(r.winnerTeamId, (wins.get(r.winnerTeamId) ?? 0) + 1);
    // A round nobody picked right is REFUNDED but still has its winner.
    for (const r of rounds) if (r.status === "REFUNDED" && r.winnerTeamId) wins.set(r.winnerTeamId, (wins.get(r.winnerTeamId) ?? 0) + 1);
    const champ = [...wins].find(([, n]) => n >= roundsNeeded(pair.bestOf!));
    if (champ) await applyOutcome(tx, pair.id, { kind: "winner", teamId: champ[0] });
  }
  const done = await tx.market.findUniqueOrThrow({ where: { id: pairId } });
  if (done.status === "SETTLED" || done.status === "REFUNDED") {
    for (const r of rounds) if (r.status === "OPEN" || r.status === "CLOSED") await applyOutcome(tx, r.id, { kind: "refund" });
  }
}

/** A market's name for people: the champion, "คู่ที่ 3 · เกม 2", or a hand-made pair's name. */
export function marketTitle(m: { kind: string; key: string; label?: string | null; teamIds: string }, number: number | null, teamName: (id: string) => string) {
  if (m.kind === "CHAMPION") return "ใครจะเป็นแชมป์";
  if (m.kind === "CUSTOM") return m.label || parseIds(m.teamIds).map(teamName).join(" vs ");
  const [code, game] = m.key.split("#");
  return `คู่ที่ ${number ?? code}${game ? ` · เกม ${game}` : ""}`;
}

/** Can people still pick in this market right now? */
/** The closing time still in force: none once an organizer opened the market again after it passed. */
export function closingTime(m: { locksAt: Date | null; reopenedAt?: Date | null }) {
  return m.locksAt && !(m.reopenedAt && m.reopenedAt >= m.locksAt) ? m.locksAt : null;
}

export function marketOpen(m: { kind: string; key?: string; status: string; locksAt: Date | null; reopenedAt?: Date | null }, t: { bracketStatus: string }, now = new Date()) {
  if (m.status !== "OPEN") return false;
  const locksAt = closingTime(m);
  if (locksAt && now >= locksAt) return false;
  if (m.kind === "CHAMPION") return t.bracketStatus === "NONE" || t.bracketStatus === "DRAFT";
  // A pair the organizer set up (and each of its rounds) opens straight away, until they close it (or its closing time).
  if (m.kind === "CUSTOM" || (m.key !== undefined && isRoundKey(m.key))) return true;
  // A bracket match an organizer opened is open until they close it (or its start time). Older markets,
  // made before organizers opened each one, wait for a start time or for the bracket to be under way.
  return m.locksAt !== null || t.bracketStatus === "LIVE" || Boolean(m.reopenedAt);
}

/** Opening by hand also lifts a closing time that has passed; closing clears that. */
const statusData = (status: string, now = new Date()) => ({ status, reopenedAt: status === "OPEN" ? now : null });

export const betInput = profileInput.extend({
  marketId: z.string().trim().min(1).max(40),
  teamId: z.string().trim().min(1).max(40),
  amount: z.coerce.number().int().min(1).max(1_000_000),
});

const BET_PROBLEMS: Record<string, string> = { marketId: "เลือกแมตช์ที่จะทาย", teamId: "เลือกทีมที่จะทาย", amount: "ใส่จำนวนเหรียญเป็นตัวเลขตั้งแต่ 1 ขึ้นไป" };

/** Places or changes a pick (team and coins) until the market locks. */
export async function placeBet(discordId: string, body: unknown, now = new Date()) {
  const parsed = betInput.safeParse(body);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw fail(400, "Validation failed", BET_PROBLEMS[field] ?? "ข้อมูลไม่ถูกต้อง", { field });
  }
  const input = parsed.data;
  const market = await prisma.market.findUnique({ where: { id: input.marketId }, select: { tournamentId: true } });
  if (!market) throw notFound("Market");
  await syncPredictions(market.tournamentId);
  return serial(() =>
    prisma.$transaction(async (tx) => {
      const m = await tx.market.findUniqueOrThrow({ where: { id: input.marketId }, include: { tournament: { select: { bracketStatus: true } } } });
      if (!marketOpen(m, m.tournament, now)) {
        const why = m.kind !== "CHAMPION" && !m.locksAt && m.status === "OPEN" ? "สายแข่งยังไม่เริ่ม และแมตช์นี้ยังไม่ได้ตั้งเวลาแข่ง ยังทายไม่ได้" : "ปิดทายแมตช์นี้แล้ว";
        throw fail(409, "Predictions are closed", why);
      }
      const teams = parseIds(m.teamIds);
      if (!teams.includes(input.teamId)) throw fail(400, "Pick one of the teams", "เลือกทีมที่อยู่ในแมตช์นี้", { field: "teamId" });
      const p = await predictor(tx, discordId, input);
      const old = await tx.bet.findUnique({ where: { marketId_discordId: { marketId: m.id, discordId } } });
      const spendable = p.coins + (old?.amount ?? 0);
      if (input.amount > spendable) throw fail(400, "Not enough coins", `เหรียญไม่พอ มี ${spendable} เหรียญ`, { field: "amount", coins: spendable });
      if (old) await addCoins(tx, discordId, old.amount, "BET", { marketId: m.id, note: "เปลี่ยนคำทาย คืนเหรียญเดิม" });
      await addCoins(tx, discordId, -input.amount, "BET", { marketId: m.id });
      const bet = await tx.bet.upsert({
        where: { marketId_discordId: { marketId: m.id, discordId } },
        create: { marketId: m.id, discordId, teamId: input.teamId, amount: input.amount },
        update: { teamId: input.teamId, amount: input.amount },
      });
      return { bet, coins: spendable - input.amount };
    }),
  );
}

/** Takes a pick back (coins returned) before the market locks. */
export async function cancelBet(discordId: string, marketId: string, now = new Date()) {
  return serial(() =>
    prisma.$transaction(async (tx) => {
      const m = await tx.market.findUnique({ where: { id: marketId }, include: { tournament: { select: { bracketStatus: true } } } });
      if (!m) throw notFound("Market");
      if (!marketOpen(m, m.tournament, now)) throw fail(409, "Predictions are closed", "ปิดทายแล้ว ยกเลิกไม่ได้");
      const bet = await tx.bet.findUnique({ where: { marketId_discordId: { marketId, discordId } } });
      if (!bet) throw fail(404, "No prediction", "คุณยังไม่ได้ทายแมตช์นี้");
      await addCoins(tx, discordId, bet.amount, "BET", { marketId, note: "ยกเลิกคำทาย" });
      await tx.bet.delete({ where: { id: bet.id } });
    }),
  );
}

const statusInput = z.object({ status: z.enum(["OPEN", "CLOSED"]) });

/** Organizers close a market early, or open it again. */
export async function setMarketStatus(marketId: string, body: unknown) {
  const { status } = statusInput.parse(body);
  return serial(async () => {
    const m = await prisma.market.findUnique({ where: { id: marketId } });
    if (!m) throw notFound("Market");
    if (m.status === "SETTLED" || m.status === "REFUNDED") throw fail(409, "The market is settled", "แมตช์นี้มีผลแล้ว");
    return prisma.market.update({ where: { id: marketId }, data: statusData(status) });
  });
}

/** Organizers close (or open again) every market of a tournament that has no result yet, in one go. */
export async function setTournamentMarketsStatus(tournamentId: string, body: unknown) {
  const { status } = statusInput.parse(body);
  if (!(await prisma.tournament.findUnique({ where: { id: tournamentId }, select: { id: true } }))) throw notFound("Tournament");
  await syncPredictions(tournamentId);
  return serial(async () => {
    // Opening all also opens markets that are OPEN but past their closing time ("ยังไม่เปิด / หมดเวลา").
    const now = new Date();
    const where =
      status === "OPEN"
        ? {
            tournamentId,
            OR: [{ status: "CLOSED" }, { status: "OPEN", locksAt: { lte: now } }],
            // Rounds of a hand-made pair open one at a time (the next opens when a round has its result).
            NOT: [{ key: { startsWith: "SPECIAL_PAIR#" } }, { AND: [{ key: { startsWith: "custom:" } }, { key: { contains: "#" } }] }],
          }
        : { tournamentId, status: "OPEN" };
    const { count } = await prisma.market.updateMany({ where, data: statusData(status, now) });
    return { changed: count };
  });
}

const customInput = z.object({
  teamAId: z.string().trim().min(1).max(40),
  teamBId: z.string().trim().min(1).max(40),
  label: z.string().trim().max(60).optional().transform((v) => v || null),
  /** Optional: predictions close by themselves at this time (the organizer can still close them earlier). */
  locksAt: z.coerce.date().nullish(),
  /** Played over rounds: BO3/BO5/BO7 also opens each round to predict on its own (1 = the result only). */
  bestOf: z.coerce.number().int().min(1).max(MAX_ROUNDS).optional(),
});

const openInput = z.object({ code: z.string().trim().min(1).max(40) });

/**
 * Organizers open predictions themselves, one at a time: a match of the bracket ({ code: "W1-1" }, its games
 * too when it is a BO3/BO5) or the champion ({ code: "CHAMPION" }). Nothing opens by itself, so Discord only
 * posts the cards an organizer asked for. Once open, the market follows the bracket and pays out by itself.
 */
export async function openBracketMarket(tournamentId: string, body: unknown) {
  const parsed = openInput.safeParse(body);
  if (!parsed.success) throw fail(400, "Validation failed", "เลือกคู่ที่จะเปิดทาย", { field: "code" });
  const { code } = parsed.data;
  const market = await serial(async () => {
    const t = await prisma.tournament.findUnique({
      where: { id: tournamentId },
      select: { format: true, bracketStatus: true, entries: { select: { teamId: true } }, bracketMatches: { select: { code: true, teamAId: true, teamBId: true, status: true, scheduledAt: true } }, markets: { select: { key: true } } },
    });
    if (!t) throw notFound("Tournament");
    if (t.markets.some((m) => m.key === code)) throw fail(409, "Already open", "คู่นี้เปิดทายไว้แล้ว");
    const now = new Date();
    if (code === "CHAMPION") {
      if (!t.format || t.entries.length < 2) throw fail(409, "No bracket", "ทายแชมป์ได้เมื่อรายการมีสายแข่งและมีอย่างน้อย 2 ทีม");
      if (t.bracketStatus !== "NONE" && t.bracketStatus !== "DRAFT") throw fail(409, "Play has started", "เริ่มแข่งแล้ว เปิดทายแชมป์ไม่ได้");
      const first = t.bracketMatches.map((s) => s.scheduledAt?.getTime()).filter((x): x is number => x !== undefined).sort((a, b) => a - b)[0];
      const locksAt = first !== undefined && first > now.getTime() ? new Date(first) : null;
      return prisma.market.create({ data: { tournamentId, kind: "CHAMPION", key: "CHAMPION", teamIds: JSON.stringify(t.entries.map((e) => e.teamId)), locksAt } });
    }
    const slot = t.bracketMatches.find((s) => s.code === code);
    if (!slot) throw fail(404, "No such match", "ไม่พบคู่นี้ในสายแข่ง", { field: "code" });
    if (!slot.teamAId || !slot.teamBId) throw fail(409, "Teams not known yet", "คู่นี้ยังไม่รู้ว่าทีมไหนเจอกัน");
    if (slot.status === "DONE") throw fail(409, "Already played", "คู่นี้แข่งจบแล้ว");
    if (slot.scheduledAt && slot.scheduledAt <= now) throw fail(409, "Already started", "คู่นี้ถึงเวลาแข่งแล้ว เปิดทายไม่ได้");
    // Without a start time, being opened by hand is what keeps it open (see marketOpen).
    return prisma.market.create({ data: { tournamentId, kind: "MATCH", key: code, teamIds: JSON.stringify([slot.teamAId, slot.teamBId]), locksAt: slot.scheduledAt, reopenedAt: slot.scheduledAt ? null : now } });
  });
  // Makes the match's games (BO3/BO5) and brings everything in step with the bracket.
  await syncPredictions(tournamentId);
  return market;
}

/**
 * A pair the organizer sets up by hand: "ทีม A vs ทีม B" to predict, for an event without a bracket or a
 * show match. It opens right away; the organizer closes it and then picks the winner (or calls it off).
 */
export async function createCustomMarket(tournamentId: string, body: unknown) {
  const parsed = customInput.safeParse(body);
  if (!parsed.success) throw fail(400, "Validation failed", "เลือกสองทีมที่จะให้ทาย", { field: String(parsed.error.issues[0]?.path[0] ?? "") });
  const { teamAId, teamBId, label, locksAt, bestOf = 1 } = parsed.data;
  if (teamAId === teamBId) throw fail(400, "Pick two different teams", "เลือกสองทีมที่ต่างกัน", { field: "teamBId" });
  // A time already passed would close the pair the moment it is made.
  if (locksAt && locksAt.getTime() <= Date.now()) throw fail(400, "The closing time has passed", "เวลาปิดรับเลยมาแล้ว เลือกเวลาในอนาคต หรือเว้นว่างไว้", { field: "locksAt" });
  const entries = await prisma.tournamentEntry.findMany({ where: { tournamentId, teamId: { in: [teamAId, teamBId] } }, select: { teamId: true } });
  if (!(await prisma.tournament.findUnique({ where: { id: tournamentId }, select: { id: true } }))) throw notFound("Tournament");
  if (entries.length !== 2) throw fail(400, "Both teams must be in the tournament", "ทั้งสองทีมต้องอยู่ในรายการนี้", { field: "teamAId" });
  return serial(async () => {
    const n = await prisma.market.count({ where: { tournamentId, kind: "CUSTOM" } });
    return prisma.$transaction(async (tx) => {
      const pair = await tx.market.create({
        data: { tournamentId, kind: "CUSTOM", key: `custom:${n + 1}:${Date.now().toString(36)}`, label, teamIds: JSON.stringify([teamAId, teamBId]), locksAt: locksAt ?? null },
      });
      if (bestOf > 1) await setRounds(tx, pair, bestOf);
      return tx.market.findUniqueOrThrow({ where: { id: pair.id } });
    });
  });
}

/** The result of a hand-made pair: the winner's pickers share the pot, or (no winner) everyone gets their coins back. */
export async function settleCustomMarket(marketId: string, body: unknown) {
  const { winnerTeamId } = z.object({ winnerTeamId: z.string().trim().max(40).nullable() }).parse(body);
  return serial(() =>
    prisma.$transaction(async (tx) => {
      const m = await tx.market.findUnique({ where: { id: marketId } });
      if (!m) throw notFound("Market");
      const round = isRoundKey(m.key);
      if (m.kind !== "CUSTOM" && !round) throw fail(409, "Only hand-made pairs are settled by hand", "คู่ในสายแข่งได้ผลจากการบันทึกผลแมตช์");
      if (winnerTeamId && !parseIds(m.teamIds).includes(winnerTeamId)) throw fail(400, "Pick one of the teams", "เลือกทีมที่อยู่ในคู่นี้", { field: "winnerTeamId" });
      const pair = round ? await tx.market.findUnique({ where: { tournamentId_key: { tournamentId: m.tournamentId, key: m.key.split("#")[0] } } }) : m;
      if (round && (pair?.status === "SETTLED" || pair?.status === "REFUNDED")) throw fail(409, "The match is over", "แมตช์นี้จบแล้ว แก้ผลรายรอบไม่ได้");
      await applyOutcome(tx, m.id, winnerTeamId ? { kind: "winner", teamId: winnerTeamId } : { kind: "refund" });
      // A round's result counts towards the pair even when nobody picked the winner (the round is refunded).
      if (round && winnerTeamId) await tx.market.update({ where: { id: m.id }, data: { winnerTeamId } });
      if (pair) await finishSeries(tx, pair.id);
      // This round is over: the next one opens.
      if (round && pair) await openNextRound(tx, pair);
      return tx.market.findUniqueOrThrow({ where: { id: marketId } });
    }),
  );
}

/** Sets how many rounds of a hand-made pair are predicted one by one (1 = only who wins the pair). */
export async function setPairRounds(marketId: string, body: unknown) {
  const parsed = z.object({ bestOf: z.coerce.number().int().min(1).max(MAX_ROUNDS) }).safeParse(body);
  if (!parsed.success) throw fail(400, "Validation failed", `เลือกจำนวนรอบ 1-${MAX_ROUNDS}`, { field: "bestOf" });
  return serial(() =>
    prisma.$transaction(async (tx) => {
      const m = await tx.market.findUnique({ where: { id: marketId } });
      if (!m) throw notFound("Market");
      if (m.kind !== "CUSTOM") throw fail(409, "Only hand-made pairs have rounds", "ตั้งรอบได้เฉพาะคู่ที่สร้างเอง (คู่ในสายแข่งใช้ BO ของทัวร์)");
      if (m.status === "SETTLED" || m.status === "REFUNDED") throw fail(409, "The match is over", "แมตช์นี้จบแล้ว");
      await setRounds(tx, m, parsed.data.bestOf);
      return tx.market.findUniqueOrThrow({ where: { id: marketId } });
    }),
  );
}

/** Takes a hand-made pair away: stakes go back and won coins are taken back. */
export async function deleteCustomMarket(marketId: string) {
  return serial(() =>
    prisma.$transaction(async (tx) => {
      const m = await tx.market.findUnique({ where: { id: marketId } });
      if (!m) throw notFound("Market");
      // A game is taken away with its match; everything else an organizer opened can be taken away.
      if (m.kind === "GAME") throw fail(409, "Delete the match instead", "ลบที่คู่หลักแทน (เกมย่อยจะถูกลบไปด้วย)");
      await applyOutcome(tx, m.id, { kind: "refund" });
      await tx.bet.deleteMany({ where: { marketId } });
      for (const r of await tx.market.findMany({ where: { tournamentId: m.tournamentId, key: { startsWith: `${m.key}#` } } })) {
        await applyOutcome(tx, r.id, { kind: "refund" });
        await tx.bet.deleteMany({ where: { marketId: r.id } });
        await tx.market.delete({ where: { id: r.id } });
      }
      // Nothing is made again by itself, so the market goes for good.
      await tx.market.delete({ where: { id: marketId } });
    }),
  );
}

/**
 * A tournament's markets for the website and Discord: the teams, how the coins are split (counts and
 * percentages only, never who picked what) and, once settled, the best payouts.
 * With discordId, each market also carries that account's own pick.
 */
export async function tournamentMarkets(tournamentId: string, discordId?: string | null, now = new Date()) {
  const found = await prisma.tournament.findUnique({ where: { id: tournamentId }, select: { id: true, name: true, bracketStatus: true, format: true, _count: { select: { entries: true } } } });
  if (!found) throw notFound("Tournament");
  const { format, _count, ...t } = found;
  await syncForRead(tournamentId);
  const [markets, slots] = await Promise.all([
    prisma.market.findMany({ where: { tournamentId }, include: { bets: { include: { predictor: { select: { name: true, avatarUrl: true } } } } } }),
    prisma.bracketMatch.findMany({ where: { tournamentId }, select: { code: true, number: true, stage: true, round: true, scheduledAt: true, status: true, scoreA: true, scoreB: true, teamAId: true, teamBId: true } }),
  ]);
  const keys = new Set(markets.map((m) => m.key));
  // Bracket matches an organizer can open for predictions: both teams known, not started, not opened yet.
  const ready = slots
    .filter((s) => s.teamAId && s.teamBId && s.status !== "DONE" && !keys.has(s.code) && !(s.scheduledAt && s.scheduledAt <= now))
    .sort((a, b) => a.number - b.number);
  const teamIds = [...new Set([...markets.flatMap((m) => parseIds(m.teamIds)), ...ready.flatMap((s) => [s.teamAId!, s.teamBId!])])];
  const teams = new Map((await prisma.team.findMany({ where: { id: { in: teamIds } }, select: { id: true, name: true, tag: true, logoUrl: true } })).map((x) => [x.id, x]));
  const slotByCode = new Map(slots.map((s) => [s.code, s]));
  const rows = markets
    // A pair played over rounds (and each round) stays listed even with nobody on it: it shows the score.
    .filter((m) => m.status !== "REFUNDED" || m.bets.length || isRoundKey(m.key) || m.bestOf)
    .map((m) => {
      const pool = m.bets.reduce((n, b) => n + b.amount, 0);
      const [code, game] = m.kind === "GAME" ? m.key.split("#") : [m.key, null];
      const slot = m.kind !== "CHAMPION" ? slotByCode.get(code) : undefined;
      const options = parseIds(m.teamIds).map((id) => {
        const on = m.bets.filter((b) => b.teamId === id);
        const coins = on.reduce((n, b) => n + b.amount, 0);
        return { team: teams.get(id) ?? { id, name: "ทีม", tag: null, logoUrl: null }, coins, people: on.length, percent: pool ? Math.round((coins / pool) * 100) : 0 };
      });
      const mine = discordId ? m.bets.find((b) => b.discordId === discordId) : undefined;
      const settled = m.status === "SETTLED";
      return {
        id: m.id,
        kind: m.kind,
        key: m.key,
        /** What to call it: the champion, "คู่ที่ 3", or a hand-made pair's own name ("ทีม A vs ทีม B" by default). */
        title: isRoundKey(m.key)
          ? `${marketTitle(markets.find((x) => x.key === code) ?? m, null, (id) => teams.get(id)?.name ?? "ทีม")} · รอบ ${game}`
          : marketTitle(m, slot?.number ?? null, (id) => teams.get(id)?.name ?? "ทีม"),
        /** A hand-made pair played over rounds: how many (its rounds are GAME markets with match = this key). */
        bestOf: m.bestOf ?? null,
        label: m.label,
        /** The game in the series (1..BO) for a per-game market; the series market itself has none. */
        game: game ? Number(game) : null,
        match: m.kind === "GAME" ? code : null,
        number: slot?.number ?? null,
        stage: slot?.stage ?? null,
        round: slot?.round ?? null,
        status: m.status,
        open: marketOpen(m, t, now),
        locksAt: closingTime(m),
        winnerTeamId: m.winnerTeamId,
        score: m.kind === "MATCH" && slot && slot.status === "DONE" ? { a: slot.scoreA, b: slot.scoreB } : null,
        pool,
        people: m.bets.length,
        options,
        mine: mine ? { teamId: mine.teamId, amount: mine.amount, payout: mine.payout } : null,
        topWinners: settled
          ? m.bets
              .filter((b) => (b.payout ?? 0) > b.amount)
              .sort((a, b) => (b.payout ?? 0) - b.amount - ((a.payout ?? 0) - a.amount))
              .slice(0, 5)
              .map((b) => ({ discordId: b.discordId, name: b.predictor.name, avatarUrl: b.predictor.avatarUrl, won: (b.payout ?? 0) - b.amount }))
          : [],
      };
    })
    .sort((a, b) => Number(b.kind === "CHAMPION") - Number(a.kind === "CHAMPION") || (a.number ?? 0) - (b.number ?? 0) || (a.game ?? 0) - (b.game ?? 0));
  const teamOf = (id: string) => teams.get(id) ?? { id, name: "ทีม", tag: null, logoUrl: null };
  /** What an organizer can still open (the website's and the bot's "เปิดทาย" lists). */
  const openable = [
    ...(format && _count.entries >= 2 && !keys.has("CHAMPION") && (t.bracketStatus === "NONE" || t.bracketStatus === "DRAFT")
      ? [{ code: "CHAMPION", title: "ใครจะเป็นแชมป์", number: null, scheduledAt: null, teams: [] }]
      : []),
    ...ready.map((s) => ({
      code: s.code,
      title: `คู่ที่ ${s.number}: ${teamOf(s.teamAId!).name} vs ${teamOf(s.teamBId!).name}`,
      number: s.number,
      scheduledAt: s.scheduledAt,
      teams: [teamOf(s.teamAId!), teamOf(s.teamBId!)],
    })),
  ];
  return { tournament: t, markets: rows, openable };
}

/**
 * The best predictors. For a tournament or a season: coins won minus coins staked on settled markets.
 * Overall: coins in hand.
 */
export async function leaderboard(scope: { tournamentId?: string; seasonId?: string }, limit = 50) {
  if (!scope.tournamentId && !scope.seasonId) {
    const rows = await prisma.predictor.findMany({ orderBy: [{ coins: "desc" }, { createdAt: "asc" }], take: limit, select: { discordId: true, name: true, avatarUrl: true, coins: true } });
    return rows.map((r, i) => ({ rank: i + 1, ...r, net: null as number | null, correct: null as number | null, picks: null as number | null }));
  }
  const where = scope.tournamentId ? { tournamentId: scope.tournamentId } : { tournament: { seasonId: scope.seasonId } };
  const bets = await prisma.bet.findMany({
    where: { market: { ...where, status: "SETTLED" } },
    select: { discordId: true, amount: true, payout: true, createdAt: true, predictor: { select: { name: true, avatarUrl: true, coins: true } } },
  });
  const by = new Map<string, { discordId: string; name: string; avatarUrl: string | null; coins: number; net: number; correct: number; picks: number; first: number }>();
  for (const b of bets) {
    const row = by.get(b.discordId) ?? { discordId: b.discordId, name: b.predictor.name, avatarUrl: b.predictor.avatarUrl, coins: b.predictor.coins, net: 0, correct: 0, picks: 0, first: b.createdAt.getTime() };
    row.net += (b.payout ?? 0) - b.amount;
    row.picks++;
    if ((b.payout ?? 0) > b.amount) row.correct++;
    row.first = Math.min(row.first, b.createdAt.getTime());
    by.set(b.discordId, row);
  }
  return [...by.values()]
    .sort((a, b) => b.net - a.net || b.correct - a.correct || a.first - b.first)
    .slice(0, limit)
    .map(({ first, ...r }, i) => ({ rank: i + 1, ...r }));
}

/** A member's own wallet: coins, today's daily coins, recent picks and their prizes (with codes). */
export async function wallet(discordId: string, now = new Date()) {
  const p = await prisma.predictor.findUnique({ where: { discordId } });
  const today = thaiDay(now);
  const streakNow = p?.lastDaily === today || p?.lastDaily === dayBefore(today) ? (p?.streak ?? 0) : 0;
  const [bets, rewards] = await Promise.all([
    prisma.bet.findMany({
      where: { discordId },
      orderBy: { createdAt: "desc" },
      take: 30,
      include: { market: { select: { id: true, kind: true, key: true, label: true, teamIds: true, status: true, winnerTeamId: true, tournament: { select: { id: true, name: true } } } } },
    }),
    prisma.reward.findMany({ where: { discordId }, orderBy: { createdAt: "desc" }, include: { code: { select: { code: true, label: true } } } }),
  ]);
  const teams = new Map((await prisma.team.findMany({ where: { id: { in: bets.map((b) => b.teamId) } }, select: { id: true, name: true } })).map((t) => [t.id, t.name]));
  const slots = await prisma.bracketMatch.findMany({ where: { tournamentId: { in: [...new Set(bets.map((b) => b.market.tournament.id))] } }, select: { tournamentId: true, code: true, number: true } });
  const numberOf = new Map(slots.map((s) => [`${s.tournamentId}/${s.code}`, s.number]));
  const marketTeams = new Map((await prisma.team.findMany({ where: { id: { in: [...new Set(bets.flatMap((b) => (b.market.kind === "CUSTOM" ? parseIds(b.market.teamIds) : [])))] } }, select: { id: true, name: true } })).map((t) => [t.id, t.name]));
  /** "แชมป์", "คู่ที่ 3", "คู่ที่ 3 · เกม 2", or a hand-made pair's name. */
  const label = (m: (typeof bets)[number]["market"]) => {
    if (m.kind === "CHAMPION") return "แชมป์";
    if (m.kind === "CUSTOM") return marketTitle(m, null, (id) => marketTeams.get(id) ?? "ทีม");
    const [code, game] = m.key.split("#");
    return `คู่ที่ ${numberOf.get(`${m.tournament.id}/${code}`) ?? code}${game ? ` · เกม ${game}` : ""}`;
  };
  return {
    discordId,
    name: p?.name ?? null,
    coins: p?.coins ?? 0,
    joined: Boolean(p),
    streak: streakNow,
    dailyClaimed: p?.lastDaily === today,
    nextDaily: dailyAmount(streakNow + 1),
    welcome: p ? 0 : COINS.welcome,
    watchedToday: p?.watchDay === today ? p.watchToday : 0,
    rules: COINS,
    bets: bets.map((b) => ({ ...b, market: { id: b.market.id, kind: b.market.kind, key: b.market.key, status: b.market.status, winnerTeamId: b.market.winnerTeamId, tournament: b.market.tournament, label: label(b.market) }, teamName: teams.get(b.teamId) ?? "ทีม" })),
    rewards: rewards.map(({ code, ...r }) => ({ ...r, code: code?.code ?? null, codeLabel: code?.label ?? null })),
  };
}

/** Before a tournament is deleted: every stake goes back, and won coins are taken back, as if it never ran. */
export function refundTournament(tournamentId: string) {
  return serial(() =>
    prisma.$transaction(async (tx) => {
      const markets = await tx.market.findMany({ where: { tournamentId }, select: { id: true } });
      for (const m of markets) await applyOutcome(tx, m.id, { kind: "refund" });
    }),
  );
}

/**
 * Tournaments to predict: the ones being signed up for or played (with at least two teams), and the ones
 * that ended in the last two weeks with picks to look back on. Open markets are counted for each.
 */
export async function predictionTournaments(now = new Date(), filters: { search?: string; id?: string } = {}) {
  const eligible = await prisma.tournamentEntry.groupBy({ by: ["tournamentId"], having: { teamId: { _count: { gte: 2 } } } });
  const recent = new Date(now.getTime() - 14 * 86400_000);
  const list = await prisma.tournament.findMany({
    where: {
      id: filters.id ?? { in: eligible.map((entry) => entry.tournamentId) },
      ...(filters.id ? { entries: { some: {} } } : {}),
      ...(filters.search ? { name: { contains: filters.search } } : {}),
      AND: [
        // Events without a bracket show up once the organizer sets up a pair to predict.
        { OR: [{ format: { not: null } }, { special: true }, { markets: { some: { kind: "CUSTOM" } } }] },
        {
          OR: [
            { bracketStatus: { in: ["NONE", "DRAFT", "LIVE"] }, status: { not: "COMPLETED" } },
            { bracketStatus: "DONE", updatedAt: { gte: recent }, markets: { some: {} } },
            { status: "COMPLETED", updatedAt: { gte: recent }, markets: { some: { kind: "CUSTOM" } } },
          ],
        },
      ],
    },
    orderBy: { startDate: "asc" },
    take: 30,
    select: { id: true, name: true, bracketStatus: true, special: true, startDate: true, season: { select: { id: true, name: true } }, _count: { select: { entries: true } } },
  });
  const shown = list.filter((t) => t._count.entries >= 2);
  for (const t of shown) if (t.bracketStatus !== "DONE") await syncForRead(t.id);
  const markets = await prisma.market.findMany({ where: { tournamentId: { in: shown.map((t) => t.id) } }, include: { _count: { select: { bets: true } } } });
  return shown
    .map(({ _count, ...t }) => {
      const mine = markets.filter((m) => m.tournamentId === t.id);
      return { ...t, teams: _count.entries, open: mine.filter((m) => m.kind !== "GAME" && marketOpen(m, t, now)).length, markets: mine.length, picks: mine.reduce((n, m) => n + m._count.bets, 0) };
    })
    .sort((a, b) => Number(b.bracketStatus === "LIVE") - Number(a.bracketStatus === "LIVE") || b.open - a.open || Number(a.bracketStatus === "DONE") - Number(b.bracketStatus === "DONE"));
}
