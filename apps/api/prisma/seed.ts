// Creates API keys for the website (apps/web/.env.local) and the Discord bot (apps/bot/.env) and, on an empty database, demo data.
import "../src/env.js";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { prisma } from "../src/lib/db.js";
import { createApiKey } from "../src/lib/apiKeys.js";
import { saveMatch } from "../src/lib/matchWrite.js";
import { backfillGames } from "../src/lib/games.js";
import { importBundledDrafts } from "../src/lib/drafts.js";

const webEnv = path.resolve(import.meta.dirname, "../../web/.env.local");
const botEnv = path.resolve(import.meta.dirname, "../../bot/.env");
const freshDatabase = (await prisma.apiKey.count()) === 0;
/** Hard-to-guess address for the admin login page, e.g. admin-3f9c2a7b1d. */
const secretPath = () => `admin-${randomBytes(5).toString("hex")}`;

if (freshDatabase || !fs.existsSync(webEnv)) {
  const { key } = await createApiKey("Website (server-side)", "admin");
  const adminPassword = randomBytes(6).toString("hex");
  fs.writeFileSync(
    webEnv,
    [
      `API_URL=http://127.0.0.1:${process.env.PORT ?? 4000}`,
      `API_KEY=${key}`,
      `ADMIN_PASSWORD=${adminPassword}`,
      `SESSION_SECRET=${randomBytes(32).toString("hex")}`,
      `ADMIN_PATH=${secretPath()}`,
      "",
    ].join("\n"),
  );
  console.log(`Wrote ${webEnv}`);
  console.log(`Admin password for the website: ${adminPassword}`);
}

// Older installs: give the login page a secret address too, keeping everything else in the file.
const webLines = fs.readFileSync(webEnv, "utf8");
if (!/^ADMIN_PATH=\S/m.test(webLines)) {
  fs.writeFileSync(webEnv, `${webLines.replace(/^ADMIN_PATH=.*\r?\n?/m, "").replace(/\s*$/, "\n")}ADMIN_PATH=${secretPath()}\n`);
}
const loginPath = /^ADMIN_PATH=(\S+)/m.exec(fs.readFileSync(webEnv, "utf8"))![1];
// Only on a person's own screen: the auto-updater runs setup unattended and its output goes to the server logs.
if (process.stdout.isTTY) console.log(`Admin login page (keep it private): http://localhost:3000/${loginPath}`);
else console.log("Admin login page: see ADMIN_PATH in apps/web/.env.local");

// The Discord bot gets its own key. A DISCORD_TOKEN already pasted into apps/bot/.env is kept.
const botLines = fs.existsSync(botEnv) ? fs.readFileSync(botEnv, "utf8").split(/\r?\n/) : [];
const botValue = (name: string) => botLines.find((l) => l.startsWith(`${name}=`))?.slice(name.length + 1).trim();
if (freshDatabase || !botValue("API_KEY")) {
  const { key } = await createApiKey("Discord bot", "admin");
  fs.writeFileSync(
    botEnv,
    [
      "# Paste the bot token from https://discord.com/developers/applications (Bot > Reset Token). Keep it secret.",
      `DISCORD_TOKEN=${botValue("DISCORD_TOKEN") ?? ""}`,
      `API_URL=http://127.0.0.1:${process.env.PORT ?? 4000}`,
      `API_KEY=${key}`,
      "# Address of the website, used for links in Discord",
      `SITE_URL=${botValue("SITE_URL") || "http://localhost:3000"}`,
      "",
    ].join("\n"),
  );
  console.log(`Wrote ${botEnv}`);
}

// Picks read from earlier tournaments' result pictures (prisma/data), added once to the tournament they belong to.
await importBundledDrafts(path.resolve(import.meta.dirname, "data"), console.log);

if (process.argv.includes("--no-demo") || (await prisma.team.count()) > 0) {
  await prisma.$disconnect();
  process.exit(0);
}

const teamDefs = [
  { name: "Thunder Hawks", tag: "THK", country: "Thailand", players: ["Ace", "Blaze", "Comet", "Dash"] },
  { name: "Siam Dragons", tag: "SDG", country: "Thailand", players: ["Falcon", "Ghost", "Hunter", "Ion"] },
  { name: "Night Owls", tag: "NOW", country: "Thailand", players: ["Kite", "Lynx", "Moss", "Nova"] },
  { name: "Red Tigers", tag: "RTG", country: "Thailand", players: ["Pike", "Quill", "Raven", "Storm"] },
];
const teams = [];
let uid = 81000100;
for (const def of teamDefs) {
  const team = await prisma.team.create({
    data: {
      name: def.name,
      tag: def.tag,
      country: def.country,
      players: { create: def.players.map((n) => ({ name: n, country: def.country, uid: String(uid++), server: "Asia" })) },
    },
    include: { players: true },
  });
  teams.push(team);
}

const day = 86_400_000;
const now = Date.now();
const game = "Kuroko's Basketball: Street Rivals";
const cup = await prisma.tournament.create({
  data: { name: "Bangkok Masters 2026", game, location: "Discord", status: "COMPLETED", startDate: new Date(now - 40 * day), endDate: new Date(now - 38 * day) },
});
const league = await prisma.tournament.create({
  data: { name: "SEA Championship Season 1", game, location: "Discord", status: "ONGOING", startDate: new Date(now - 10 * day) },
});
await prisma.tournament.create({
  data: { name: "Chiang Mai Open", game, location: "Discord", status: "UPCOMING", startDate: new Date(now + 20 * day) },
});

let seed = 7;
const rand = (max: number) => Math.floor(((seed = (seed * 9301 + 49297) % 233280) / 233280) * (max + 1));

/** Splits a team's game score between its three starters and fills in the rest of the scoreboard. */
function scoreboard(players: { id: string }[], side: "A" | "B", points: number, won: boolean) {
  const a = rand(points);
  const b = rand(points - a);
  const split = [a, b, points - a - b];
  return players.slice(0, 3).map((p, i) => ({
    playerId: p.id,
    side,
    pts: split[i],
    reb: rand(10),
    blk: rand(3),
    stl: rand(2),
    ast: rand(6),
    lbr: rand(4),
    rating: Math.round((8 + split[i] * 0.6 + rand(6)) * 10) / 10,
    award: null as "MVP" | "SVP" | null,
    won,
  }));
}

const fixtures: [string, number, number, [number, number][]][] = [
  [cup.id, 0, 1, [[26, 13], [14, 8]]],
  [cup.id, 2, 3, [[21, 18], [15, 21], [12, 21]]],
  [cup.id, 0, 3, [[21, 17], [21, 19]]],
  [cup.id, 1, 2, [[18, 21], [21, 11], [21, 16]]],
  [league.id, 0, 2, [[21, 9], [19, 21], [21, 14]]],
  [league.id, 1, 3, [[13, 21], [17, 21]]],
  [league.id, 0, 1, [[16, 21], [21, 19], [18, 21]]],
  [league.id, 2, 3, [[21, 20], [20, 21], [21, 17]]],
];
for (const [i, [tournamentId, a, b, gameScores]] of fixtures.entries()) {
  const games = gameScores.map(([sa, sb]) => {
    const rows = [...scoreboard(teams[a].players, "A", sa, sa > sb), ...scoreboard(teams[b].players, "B", sb, sb > sa)];
    const byRating = [...rows].sort((x, y) => (y.rating ?? 0) - (x.rating ?? 0));
    byRating.find((r) => r.won)!.award = "MVP";
    byRating.find((r) => !r.won)!.award = "SVP";
    return { scoreA: sa, scoreB: sb, imageUrl: null, players: rows.map(({ won: _won, ...r }) => r) };
  });
  await saveMatch({
    tournamentId,
    teamAId: teams[a].id,
    teamBId: teams[b].id,
    scoreA: undefined,
    scoreB: undefined,
    round: tournamentId === cup.id ? ["Semi-final", "Semi-final", "Final", "Third place"][i] : `Week ${i - 3}`,
    notes: null,
    imageUrl: null,
    source: null,
    sourceRef: null,
    // The last league weeks are recent, so the ranking shows who moved up or down this week.
    playedAt: new Date((tournamentId === cup.id ? now - 39 * day : i < 6 ? now - 9 * day : now - 2 * day) + i * 3600_000),
    games,
  });
}
await prisma.tournamentEntry.updateMany({ where: { tournamentId: cup.id, teamId: teams[0].id }, data: { placement: 1 } });
await prisma.tournamentEntry.updateMany({ where: { tournamentId: cup.id, teamId: teams[3].id }, data: { placement: 2 } });
await prisma.tournamentEntry.updateMany({ where: { tournamentId: cup.id, teamId: teams[1].id }, data: { placement: 3 } });
// A player who changed their in-game name: same UID, stats carried over, old name kept.
await prisma.playerName.create({ data: { playerId: teams[0].players[0].id, name: "AceTH", firstSeen: new Date(now - 60 * day), lastSeen: new Date(now - 30 * day) } });
// The demo tournaments' game becomes a game that every demo team and player belongs to.
await backfillGames();
console.log("Seeded demo teams, players, tournaments and matches.");
await prisma.$disconnect();
