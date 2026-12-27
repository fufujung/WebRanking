/** SOLO tournaments: players sign up alone and are drawn into balanced teams. */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tr-solo-test-"));
fs.writeFileSync(path.join(tmp, "test.db"), "");
process.env.DATABASE_URL = `file:${path.join(tmp, "test.db").replaceAll("\\", "/")}`;
process.env.UPLOAD_DIR = path.join(tmp, "uploads");
delete process.env.ANTHROPIC_API_KEY;
delete process.env.DISCORD_WEBHOOK_URL;
execSync("npx prisma db push --skip-generate", { stdio: "ignore", env: process.env });

const { createApp } = await import("./app.js");
const { RANK_PROOF } = await import("./fixtures/rankProof.js");
const { createApiKey } = await import("./lib/apiKeys.js");
const { prisma } = await import("./lib/db.js");
const { balanceTeams, positionGap } = await import("./lib/solo.js");

let server: Server;
let base: string;
let admin: string;
let reader: string;

async function call(method: string, url: string, body?: unknown, key = admin) {
  const headers: Record<string, string> = { "X-API-Key": key };
  let payload: string | undefined;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${base}/api/v1${url}`, { method, headers, body: payload });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function ok(method: string, url: string, body?: unknown) {
  const res = await call(method, url, body);
  assert.ok(res.status < 300, `${method} ${url} → ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = (await createApiKey("test admin", "admin")).key;
  reader = (await createApiKey("test reader", "read")).key;
});

after(async () => {
  server.close();
  await prisma.$disconnect();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

type Pos = "GUARD" | "FORWARD" | "CENTER" | "ALL";

describe("balanceTeams", () => {
  test("every team covers Guard, Forward and Center and ranks are mixed", () => {
    // 4 of each role; ranks 0-3 so strong players bunch in one role.
    const players = (["GUARD", "FORWARD", "CENTER"] as Pos[]).flatMap((position, r) =>
      [0, 1, 2, 3].map((rank) => ({ id: `${position}-${rank}`, rank, mmr: 1000 + rank * 10 + r, position })),
    );
    for (let i = 0; i < 20; i++) {
      const teams = balanceTeams(players, 3);
      assert.equal(teams.length, 4);
      assert.equal(new Set(teams.flat().map((p) => p.id)).size, 12);
      for (const t of teams) assert.equal(positionGap(t), 0, JSON.stringify(t.map((p) => p.position)));
      const totals = teams.map((t) => t.reduce((n, p) => n + p.rank, 0));
      assert.ok(Math.max(...totals) - Math.min(...totals) <= 1, `rank totals ${totals}`);
    }
  });

  test("All Around fills a missing position; impossible coverage still makes full teams", () => {
    const players = [
      { id: "g1", rank: 3, mmr: 1000, position: "GUARD" as Pos },
      { id: "g2", rank: 0, mmr: 1000, position: "GUARD" as Pos },
      { id: "a1", rank: 2, mmr: 1000, position: "ALL" as Pos },
      { id: "a2", rank: 1, mmr: 1000, position: "ALL" as Pos },
      { id: "c1", rank: 1, mmr: 1000, position: "CENTER" as Pos },
      { id: "c2", rank: 2, mmr: 1000, position: "CENTER" as Pos },
    ];
    const teams = balanceTeams(players, 3);
    for (const t of teams) assert.equal(positionGap(t), 0);
    const allGuards = Array.from({ length: 6 }, (_, i) => ({ id: `g${i}`, rank: i % 3, mmr: 1000, position: "GUARD" as Pos }));
    const forced = balanceTeams(allGuards, 3);
    assert.equal(forced.length, 2);
    assert.ok(forced.every((t) => t.length === 3));
  });

  test("fewer players than one team gives no teams", () => {
    assert.deepEqual(balanceTeams([{ id: "x", rank: 0, mmr: 1000, position: "ALL" }], 3), []);
  });
});

describe("SOLO tournament", () => {
  const positions: Pos[] = ["GUARD", "FORWARD", "CENTER", "ALL", "GUARD", "FORWARD", "CENTER"];
  const ranks = ["Bronze", "Silver", "Gold", "Diamond"];
  let tid: string;
  const ids: { discord: string; player: string }[] = [];

  before(async () => {
    const t = await ok("POST", "/tournaments", {
      name: "Solo Cup", game: "Kuroko", startDate: new Date().toISOString(), format: "SINGLE_ELIMINATION",
      entryMode: "SOLO", teamSize: 3, registrationOpen: true,
    });
    tid = t.id;
    // The game's ranks (lowest first) are what players pick from; icons are optional.
    assert.deepEqual((await ok("GET", `/tournaments/${tid}/solo`)).ranks.map((r: { name: string }) => r.name), ["แม่ทัพไร้มงกุฎ", "ซูเปอร์สตาร์ ม.ปลาย", "รุ่นแห่งปาฏิหาริย์", "เจ้าแห่ง ZONE"]);
    assert.equal((await call("PATCH", `/games/${t.gameId}`, { ranks: [{ name: "Gold" }, { name: "gold" }] })).status, 400);
    assert.equal((await call("PATCH", `/games/${t.gameId}`, { ranks: [{ name: "Gold", iconUrl: "javascript:alert(1)" }] })).status, 400);
    const game = await ok("PATCH", `/games/${t.gameId}`, { ranks: ranks.map((name, i) => ({ name, iconUrl: i === 3 ? "/uploads/diamond.png" : null })) });
    assert.equal(game.name, "Kuroko");
    assert.deepEqual(game.ranks[3], { name: "Diamond", iconUrl: "/uploads/diamond.png" });
    assert.equal((await ok("GET", `/tournaments/${tid}/solo`)).ranks[3].iconUrl, "/uploads/diamond.png");
    for (let i = 0; i < 7; i++) {
      const discord = `55500000000000000${i}`;
      const player = (await ok("POST", `/players/discord/${discord}/claim`, { uid: `9100${i}`, name: `Solo${i}` })).id;
      ids.push({ discord, player });
    }
  });

  test("members sign up with position and rank; checks ownership, rank and switching", async () => {
    for (const [i, { discord, player }] of ids.entries()) {
      await ok("POST", `/members/${discord}/solo/${tid}`, { playerId: player, position: positions[i], rank: ranks[i % 4], rankProofUrl: RANK_PROOF });
    }
    assert.equal((await call("POST", `/members/${ids[0].discord}/solo/${tid}`, { playerId: ids[1].player, position: "GUARD", rank: "Gold", rankProofUrl: RANK_PROOF })).status, 403);
    assert.equal((await call("POST", `/members/${ids[0].discord}/solo/${tid}`, { playerId: ids[0].player, position: "GUARD", rank: "Mythic", rankProofUrl: RANK_PROOF })).status, 400);
    assert.equal((await call("POST", `/members/${ids[0].discord}/solo/${tid}`, { playerId: ids[0].player, position: "SNIPER", rank: "Gold", rankProofUrl: RANK_PROOF })).status, 400);
    // Changing position again updates the same sign-up.
    const view = await ok("POST", `/members/${ids[0].discord}/solo/${tid}`, { playerId: ids[0].player, position: "ALL", rank: "Diamond", rankProofUrl: RANK_PROOF });
    assert.equal(view.signups.length, 7);
    assert.equal(view.signups.find((s: { playerId: string }) => s.playerId === ids[0].player).position, "ALL");
    assert.equal((await ok("GET", `/players/${ids[0].player}`)).role, "ALL", "the position picked is the player's position on the website too");
    // Public list; reader key works.
    const pub = await call("GET", `/tournaments/${tid}/solo`, undefined, reader);
    assert.equal(pub.status, 200);
    assert.equal(pub.body.signups.length, 7);
    // Leaving and coming back.
    await ok("DELETE", `/members/${ids[6].discord}/solo/${tid}`);
    assert.equal((await ok("GET", `/tournaments/${tid}/solo`)).signups.length, 6);
    await ok("POST", `/members/${ids[6].discord}/solo/${tid}`, { playerId: ids[6].player, position: "CENTER", rank: "Bronze", rankProofUrl: RANK_PROOF });
  });

  test("every sign-up and every rank change comes with a rank picture from this site", async () => {
    const me = ids[6];
    const signup = () => prisma.soloSignup.findFirstOrThrow({ where: { tournamentId: tid, playerId: me.player } });
    await ok("DELETE", `/members/${me.discord}/solo/${tid}`);
    const missing = await call("POST", `/members/${me.discord}/solo/${tid}`, { playerId: me.player, position: "CENTER", rank: "Bronze" });
    assert.equal(missing.status, 400, "a new sign-up needs the picture");
    assert.match(missing.body.message ?? missing.body.error ?? "", /แนบรูป|picture/i);
    assert.equal((await call("POST", `/members/${me.discord}/solo/${tid}`, { playerId: me.player, position: "CENTER", rank: "Bronze", rankProofUrl: "https://evil.example/x.png" })).status, 400, "only images uploaded to the site");
    assert.equal((await call("POST", `/members/${me.discord}/solo/${tid}`, { playerId: me.player, position: "CENTER", rank: "Bronze", rankProofUrl: "/uploads/not-there.png" })).status, 400);
    const view = await ok("POST", `/members/${me.discord}/solo/${tid}`, { playerId: me.player, position: "CENTER", rank: "Bronze", rankProofUrl: RANK_PROOF });
    assert.equal(view.signups.find((s: { playerId: string }) => s.playerId === me.player).rankProofUrl, RANK_PROOF, "organizers see the picture");
    // Changing only the position keeps the picture; a new rank needs a new one.
    await ok("POST", `/members/${me.discord}/solo/${tid}`, { playerId: me.player, position: "FORWARD", rank: "Bronze" });
    assert.equal((await signup()).rankProofUrl, RANK_PROOF);
    assert.equal((await call("POST", `/members/${me.discord}/solo/${tid}`, { playerId: me.player, position: "FORWARD", rank: "Gold" })).status, 400);
    assert.equal((await signup()).rank, "Bronze");
    await ok("POST", `/members/${me.discord}/solo/${tid}`, { playerId: me.player, position: "CENTER", rank: "Bronze", rankProofUrl: RANK_PROOF });
  });

  test("a quick Join picks the rank again instead of reusing the saved one", async () => {
    const discord = "555000000000000077";
    const player = (await ok("POST", `/players/discord/${discord}/claim`, { uid: "91077", name: "Solo77" })).id;
    await prisma.player.update({ where: { id: player }, data: { role: "GUARD", inGameRank: "Bronze" } });
    assert.equal((await call("POST", `/members/${discord}/solo/${tid}/join`, { playerId: player })).status, 400, "no rank, no sign-up: the saved one may be old");
    assert.equal((await call("POST", `/members/${discord}/solo/${tid}/join`, { playerId: player, rank: "Diamond" })).status, 400, "no picture");
    await ok("POST", `/members/${discord}/solo/${tid}/join`, { playerId: player, rank: "Diamond", rankProofUrl: RANK_PROOF });
    const row = await prisma.soloSignup.findFirstOrThrow({ where: { tournamentId: tid, playerId: player } });
    assert.equal(row.rank, "Diamond");
    assert.equal(row.position, "GUARD", "the saved position is kept");
    assert.equal((await ok("GET", `/players/${player}`)).inGameRank, "Diamond", "the profile follows the newest rank");
    await ok("DELETE", `/members/${discord}/solo/${tid}`);
  });

  test("a signed-up player renames their own character; old name kept, taken names and switches refused", async () => {
    const me = ids[5];
    const view = await ok("POST", `/members/${me.discord}/solo/${tid}`, { playerId: me.player, position: "FORWARD", rank: "Gold", rankProofUrl: RANK_PROOF, name: "Solo5 New" });
    const mine = view.signups.find((s: { playerId: string }) => s.playerId === me.player);
    assert.equal(mine.name, "Solo5 New");
    assert.equal(mine.rank, "Gold");
    const player = await ok("GET", `/players/${me.player}`);
    assert.ok(JSON.stringify(player).includes("Solo5"), "the old name stays in the history");
    // Someone else's name is refused, and nothing changes.
    const taken = await call("POST", `/members/${me.discord}/solo/${tid}`, { playerId: me.player, position: "FORWARD", rank: "Silver", rankProofUrl: RANK_PROOF, name: "Solo4" });
    assert.equal(taken.status, 409);
    assert.equal((await ok("GET", `/tournaments/${tid}/solo`)).signups.find((s: { playerId: string }) => s.playerId === me.player).rank, "Gold");
    // Only the owner can rename.
    assert.equal((await call("POST", `/members/${ids[0].discord}/solo/${tid}`, { playerId: me.player, position: "FORWARD", rank: "Gold", rankProofUrl: RANK_PROOF, name: "Hacked" })).status, 403);
    await ok("POST", `/members/${me.discord}/solo/${tid}`, { playerId: me.player, position: "FORWARD", rank: "Bronze", rankProofUrl: RANK_PROOF, name: "Solo5" });
  });

  test("positions: one of four, set from Discord, typed any common way, older text tidied", async () => {
    const [me] = ids;
    const set = await ok("POST", `/members/${me.discord}/position`, { position: "CENTER" });
    assert.deepEqual(set.players.map((p: { id: string }) => p.id), [me.player]);
    assert.equal((await ok("GET", `/players/${me.player}`)).role, "CENTER");
    assert.equal((await call("POST", `/members/${me.discord}/position`, { position: "SNIPER" })).status, 400);
    assert.equal((await call("POST", `/members/999999999999999999/position`, { position: "GUARD" })).status, 404, "no linked character");

    // The admin and /me forms send a code; older typed words still map to one.
    assert.equal((await ok("PATCH", `/players/${me.player}`, { role: "เซ็นเตอร์" })).role, "CENTER");
    assert.equal((await ok("PATCH", `/players/${me.player}`, { role: "forward" })).role, "FORWARD");
    assert.equal((await ok("PATCH", `/players/${me.player}`, { role: "" })).role, null);
    assert.equal((await call("PATCH", `/players/${me.player}`, { role: "Duelist" })).status, 400);

    // Saved before positions were a fixed choice: words become codes, blanks take the solo sign-up.
    const { prisma } = await import("./lib/db.js");
    const { backfillPositions } = await import("./lib/players.js");
    await prisma.player.update({ where: { id: me.player }, data: { role: null } });
    await prisma.player.update({ where: { id: ids[1].player }, data: { role: "Guard" } });
    await prisma.player.update({ where: { id: ids[2].player }, data: { role: "Duelist" } });
    await backfillPositions();
    const role = async (id: string) => (await ok("GET", `/players/${id}`)).role;
    assert.equal(await role(me.player), "ALL", "from the sign-up");
    assert.equal(await role(ids[1].player), "GUARD");
    assert.equal(await role(ids[2].player), "Duelist", "other text is left alone");
    await prisma.player.update({ where: { id: ids[2].player }, data: { role: "CENTER" } });
  });

  test("a SOLO tournament refuses team registration from the bot", async () => {
    const res = await call("POST", `/tournaments/${tid}/registrations`, { teamName: "Sneaky", players: [{ name: "a" }, { name: "b" }, { name: "c" }] });
    assert.equal(res.status, 409);
  });

  test("a team tournament refuses solo sign-ups", async () => {
    const team = await ok("POST", "/tournaments", { name: "Team Cup", startDate: new Date().toISOString(), registrationOpen: true });
    assert.equal((await call("POST", `/members/${ids[0].discord}/solo/${team.id}`, { playerId: ids[0].player, position: "ALL", rank: "Gold", rankProofUrl: RANK_PROOF })).status, 409);
  });

  test("the draw proposes full teams and a reserve, then confirmed teams become entries", async () => {
    assert.equal((await call("POST", `/tournaments/${tid}/solo/draw`, undefined, reader)).status, 403);
    const draw = await ok("POST", `/tournaments/${tid}/solo/draw`);
    assert.equal(draw.teams.length, 2);
    assert.ok(draw.teams.every((t: { players: unknown[] }) => t.players.length === 3));
    assert.equal(draw.reserves.length, 1);
    assert.equal(draw.reserves[0].playerId, ids[6].player, "the latest sign-up is the reserve");
    const teams = draw.teams.map((t: { players: { playerId: string }[] }) => t.players.map((p) => p.playerId));
    assert.equal((await call("POST", `/tournaments/${tid}/solo/teams`, { teams: [teams[0], teams[1].slice(0, 2)], revision: draw.revision })).status, 400);
    // Editing after preview invalidates it, even if the same players remain.
    await ok("POST", `/members/${ids[6].discord}/solo/${tid}`, { playerId: ids[6].player, position: "ALL", rank: "Gold", rankProofUrl: RANK_PROOF });
    const stale = await call("POST", `/tournaments/${tid}/solo/teams`, { teams, revision: draw.revision });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.details.staleDraw, true);
    const fresh = await ok("POST", `/tournaments/${tid}/solo/draw`);
    const saved = await ok("POST", `/tournaments/${tid}/solo/teams`, { teams, revision: fresh.revision });
    assert.equal(saved.registrationOpen, false);
    assert.equal((await call("DELETE", `/members/${ids[0].discord}/solo/${tid}`)).status, 409);
    assert.equal((await call("DELETE", `/tournaments/${tid}/solo/${ids[0].player}`)).status, 409);
    assert.equal(saved.drawn, true);
    assert.equal(saved.substitutesOpen, false);
    const t = await ok("GET", `/tournaments/${tid}`);
    assert.equal(t.teams.length, 2);
    assert.equal(t.teams[0].roster.length, 3);
    assert.ok(t.teams[0].captainDiscordId);
    // The drawn team's page shows who plays for it; players keep their own team.
    const detail = await ok("GET", `/teams/${t.teams[0].id}`);
    assert.equal(detail.players.length, 3);
    assert.equal((await ok("GET", `/players/${ids[0].player}`)).teamId, null);
    // Sign-ups are closed after the draw.
    assert.equal((await call("POST", `/members/${ids[6].discord}/solo/${tid}`, { playerId: ids[6].player, position: "CENTER", rank: "Gold", rankProofUrl: RANK_PROOF })).status, 409);
    // Drawing again must replace on purpose; the old drawn teams are removed.
    const again = await call("POST", `/tournaments/${tid}/solo/teams`, { teams, revision: fresh.revision });
    assert.equal(again.status, 409);
    assert.equal(again.body.details.needsReplace, true);
    const redraw = await ok("POST", `/tournaments/${tid}/solo/draw`);
    await ok("POST", `/tournaments/${tid}/solo/teams`, { teams: [teams[1], teams[0]], replace: true, revision: redraw.revision });
    assert.equal((await call("GET", `/teams/${t.teams[0].id}`)).status, 404);
    assert.equal((await ok("GET", `/tournaments/${tid}`)).teams.length, 2);
  });

  test("swapping out a withdrawn player takes their Discord account off the team, also as captain", async () => {
    const t = await ok("GET", `/tournaments/${tid}`);
    const team = t.teams[0];
    const captain = team.captainDiscordId as string;
    assert.ok(team.roster.some((r: { discordId: string | null }) => r.discordId === captain));
    // The old captain had stayed on as an extra member after a captain transfer.
    await prisma.tournamentEntry.updateMany({ where: { tournamentId: tid, teamId: team.id }, data: { memberDiscordIds: JSON.stringify([captain]) } });
    const kept = team.roster.filter((r: { discordId: string | null }) => r.discordId !== captain);
    const players = [
      ...kept.map((r: { name: string; uid: string | null; server: string | null; discordId: string | null }) => ({ name: r.name, uid: r.uid, server: r.server, discordId: r.discordId })),
      { name: "Sub In", uid: "900900900", server: null, discordId: "777000777000777000" },
    ];
    // The web form still sends the old captain's id.
    const updated = await ok("PUT", `/tournaments/${tid}/entries/${team.id}/roster`, { players, captainDiscordId: captain, override: true });
    assert.equal(updated.roster.length, 3);
    assert.ok(updated.roster.some((r: { name: string }) => r.name === "Sub In"));
    assert.notEqual(updated.captainDiscordId, captain);
    assert.equal(updated.captainDiscordId, kept[0].discordId ?? "777000777000777000");
    assert.deepEqual(updated.memberDiscordIds ?? [], []);
    // Bracket and the other team are untouched.
    const after = await ok("GET", `/tournaments/${tid}`);
    assert.equal(after.teams.length, 2);
    assert.equal(after.teams.find((x: { id: string }) => x.id === team.id).name, team.name);
  });

  test("after the draw, even with the bracket running, the organizer reopens sign-ups for substitutes only", async () => {
    await ok("POST", `/tournaments/${tid}/bracket/seed`, { method: "random" });
    await ok("POST", `/tournaments/${tid}/bracket/start`);
    const before = await ok("GET", `/tournaments/${tid}`);
    const bracketBefore = await ok("GET", `/tournaments/${tid}/bracket`);
    const teamsOf = (t: { teams: { id: string; name: string; seed: number | null; roster: { playerId: string }[] }[] }) =>
      JSON.stringify(t.teams.map((x) => [x.id, x.name, x.seed, x.roster.map((r) => r.playerId)]));
    const slotsOf = (b: { matches: { id: string; teamA: { id: string } | null; teamB: { id: string } | null }[] }) =>
      JSON.stringify(b.matches.map((m) => [m.id, m.teamA?.id, m.teamB?.id]));
    // Closed: nobody can sign up, and the organizer's add still works (it never needs sign-ups open).
    assert.equal((await call("POST", `/members/${ids[6].discord}/solo/${tid}`, { playerId: ids[6].player, position: "CENTER", rank: "Gold", rankProofUrl: RANK_PROOF })).status, 409);
    const opened = await ok("PATCH", `/tournaments/${tid}`, { registrationOpen: true });
    assert.equal(opened.registrationOpen, true);
    assert.equal(opened.bracketStatus, "LIVE");
    let view = await ok("GET", `/tournaments/${tid}/solo`);
    assert.equal(view.substitutesOpen, true);
    assert.equal(view.registrationOpen, false, "the normal pre-draw sign-up stays closed");
    // A player not on a team signs up (or changes their details) as a substitute.
    await ok("POST", `/members/${ids[6].discord}/solo/${tid}`, { playerId: ids[6].player, position: "CENTER", rank: "Diamond", rankProofUrl: RANK_PROOF });
    // A new member signs up after the draw.
    const lateDiscord = "555000000000000099";
    const late = (await ok("POST", `/players/discord/${lateDiscord}/claim`, { uid: "91999", name: "LateSub" })).id;
    view = await ok("POST", `/members/${lateDiscord}/solo/${tid}`, { playerId: late, position: "ALL", rank: "Silver", rankProofUrl: RANK_PROOF });
    assert.ok(view.substitutes.some((s: { playerId: string }) => s.playerId === late));
    assert.ok(view.substitutes.some((s: { playerId: string }) => s.playerId === ids[6].player));
    // Someone already on a team cannot sign up again as a substitute.
    const onTeam = before.teams[1].roster[0];
    const member = ids.find((x) => x.player === onTeam.playerId)!;
    const refused = await call("POST", `/members/${member.discord}/solo/${tid}`, { playerId: member.player, position: "ALL", rank: "Gold", rankProofUrl: RANK_PROOF });
    assert.equal(refused.status, 409);
    assert.match(refused.body.messageTh ?? refused.body.error ?? JSON.stringify(refused.body), /ทีม|team/i);
    // The organizer types in a player who never signed up.
    assert.equal((await call("POST", `/tournaments/${tid}/solo/substitutes`, { name: "Typed", uid: "93333", position: "GUARD", rank: "Gold" }, reader)).status, 403);
    assert.equal((await call("POST", `/tournaments/${tid}/solo/substitutes`, { name: "Typed", uid: "93333", position: "GUARD", rank: "Nope" })).status, 400);
    view = await ok("POST", `/tournaments/${tid}/solo/substitutes`, { name: "Typed", uid: "93333", position: "GUARD", rank: "Gold" });
    const typed = view.substitutes.find((s: { name: string }) => s.name === "Typed");
    assert.ok(typed);
    assert.equal(typed.uid, "93333");
    // The same UID again updates that player instead of making a second one.
    view = await ok("POST", `/tournaments/${tid}/solo/substitutes`, { name: "Typed", uid: "93333", position: "CENTER", rank: "Silver" });
    assert.equal(view.substitutes.filter((s: { uid: string | null }) => s.uid === "93333").length, 1);
    assert.equal(view.substitutes.find((s: { uid: string | null }) => s.uid === "93333").position, "CENTER");
    // A player on a team cannot be added as a substitute.
    assert.equal((await call("POST", `/tournaments/${tid}/solo/substitutes`, { name: before.teams[0].roster[0].name, uid: before.teams[0].roster[0].uid, position: "ALL", rank: "Gold" })).status, 409);
    // Substitutes can leave or be removed; team players cannot.
    await ok("DELETE", `/members/${lateDiscord}/solo/${tid}`);
    await ok("DELETE", `/tournaments/${tid}/solo/${typed.playerId}`);
    assert.equal((await call("DELETE", `/tournaments/${tid}/solo/${onTeam.playerId}`)).status, 409);
    view = await ok("GET", `/tournaments/${tid}/solo`);
    assert.ok(!view.substitutes.some((s: { playerId: string }) => s.playerId === late || s.playerId === typed.playerId));
    // A substitute is swapped into a team with the roster editor, then is no longer a substitute.
    const sub = view.substitutes.find((s: { playerId: string }) => s.playerId === ids[6].player);
    const team = before.teams[1];
    const players = [...team.roster.slice(0, 2).map((r: { name: string; uid: string | null; server: string | null; discordId: string | null }) => ({ name: r.name, uid: r.uid, server: r.server, discordId: r.discordId })), { playerId: sub.playerId }];
    await ok("PUT", `/tournaments/${tid}/entries/${team.id}/roster`, { players, override: true });
    view = await ok("GET", `/tournaments/${tid}/solo`);
    assert.ok(!view.substitutes.some((s: { playerId: string }) => s.playerId === ids[6].player));
    // Teams, seeds and the bracket never moved (only that one roster line).
    const after = await ok("GET", `/tournaments/${tid}`);
    assert.equal(after.teams.length, before.teams.length);
    assert.deepEqual(after.teams.map((x: { id: string; seed: number | null }) => [x.id, x.seed]), before.teams.map((x: { id: string; seed: number | null }) => [x.id, x.seed]));
    assert.equal(teamsOf({ teams: after.teams.filter((x: { id: string }) => x.id !== team.id) }), teamsOf({ teams: before.teams.filter((x: { id: string }) => x.id !== team.id) }));
    assert.equal(slotsOf(await ok("GET", `/tournaments/${tid}/bracket`)), slotsOf(bracketBefore));
    // Closing again stops sign-ups.
    await ok("PATCH", `/tournaments/${tid}`, { registrationOpen: false });
    assert.equal((await call("POST", `/members/${lateDiscord}/solo/${tid}`, { playerId: late, position: "ALL", rank: "Silver", rankProofUrl: RANK_PROOF })).status, 409);
  });

  test("a scoreboard name on a drawn team counts for its rostered player", async () => {
    const t = await ok("GET", `/tournaments/${tid}`);
    const [a, b] = t.teams;
    const bracket = await ok("GET", `/tournaments/${tid}/bracket`);
    const final = bracket.matches.find((m: { teamA: { id: string } | null; teamB: { id: string } | null }) => m.teamA && m.teamB);
    const sideOf = (teamId: string) => (final.teamA.id === teamId ? "A" : "B");
    const row = (side: string, name: string, pts: number) => ({ side, name, pts, reb: 1, blk: 0, stl: 0, ast: 0, lbr: 0 });
    const players = [...a.roster.map((r: { name: string }) => row(sideOf(a.id), r.name, 7)), ...b.roster.map((r: { name: string }) => row(sideOf(b.id), r.name, 5))];
    await ok("POST", `/tournaments/${tid}/bracket/matches/${final.id}/result`, { games: [{ scoreA: 21, scoreB: 15, players }, { scoreA: 21, scoreB: 18, players }] });
    const lines = await prisma.matchPlayerStat.findMany({ where: { match: { tournamentId: tid } }, select: { playerId: true, teamId: true } });
    const rostered = new Set([...a.roster, ...b.roster].map((r: { playerId: string }) => r.playerId));
    assert.ok(lines.length > 0);
    assert.ok(lines.every((l) => rostered.has(l.playerId)), "no new players were made from scoreboard names");
    // The tournament has ended: no more substitutes.
    assert.equal((await ok("GET", `/tournaments/${tid}/bracket`)).status, "DONE");
    assert.equal((await call("PATCH", `/tournaments/${tid}`, { registrationOpen: true })).status, 409);
    assert.equal((await call("POST", `/tournaments/${tid}/solo/substitutes`, { name: "TooLate", uid: "94444", position: "GUARD", rank: "Gold" })).status, 409);
  });
});

test("prediction-only members need no character; configured games isolate profiles and preserve rank history", async () => {
  const discord = "555111111111111111";
  assert.deepEqual((await ok("GET", `/members/${discord}`)).data, []);
  assert.deepEqual((await ok("GET", `/members/${discord}/registrations`)).data, []);
  await ok("POST", `/predict/members/${discord}/daily`, { name: "Viewer" });
  const wallet = await ok("GET", `/predict/members/${discord}`);
  assert.ok(wallet.coins > 0);
  assert.deepEqual((await ok("GET", `/members/${discord}`)).data, []);

  const a = await ok("POST", "/games", { name: "Config Game A", positions: [] });
  const b = await ok("POST", "/games", { name: "Config Game B", positions: [] });
  assert.deepEqual(a.ranks, []);
  assert.deepEqual(a.positions, []);
  assert.deepEqual((await ok("GET", `/members/${discord}/player-ranks?gameId=${b.id}`)).data, []);
  const configured = await ok("PATCH", `/games/${a.id}`, { ranks: [{ name: "Beginner" }, { name: "Expert" }], positions: [{ id: "ATTACK", label: "Attacker" }] });
  await ok("PATCH", `/games/${b.id}`, { ranks: [{ name: "Silver" }] });
  const pendingPlayer = await ok("POST", "/players", { gameId: a.id, uid: "pending-uid", name: "Pending" });
  // Requests created before instant linking still cannot bypass the one-character rule.
  const pendingLink = await prisma.playerLinkRequest.create({ data: { playerId: pendingPlayer.id, discordId: discord } });
  const first = await ok("POST", `/players/discord/${discord}/claim`, { gameId: a.id, uid: "same-uid", name: "First" });
  assert.equal((await call("POST", `/players/discord/${discord}/claim`, { gameId: a.id, uid: "another-uid", name: "Extra" })).status, 409);
  assert.equal((await call("POST", `/players/discord/${discord}/claim`, { gameId: a.id, uid: "same-uid", name: "First" })).status, 200, "relinking the same character is idempotent");
  assert.equal((await call("POST", `/players/link-requests/${pendingLink.id}/approve`)).status, 409, "an earlier pending claim cannot add a second character");
  const second = await ok("POST", `/players/discord/${discord}/claim`, { gameId: b.id, uid: "same-uid", name: "Second" });
  assert.notEqual(first.id, second.id);
  assert.equal((await call("POST", `/members/${discord}/player-profile`, { playerId: first.id, gameId: b.id, position: "ALL", inGameRank: "Silver" })).status, 400);
  assert.equal((await call("POST", `/members/${discord}/player-profile`, { playerId: first.id, position: "GUARD", inGameRank: "Expert" })).status, 400);
  await ok("POST", `/members/${discord}/player-profile`, { playerId: first.id, position: "ATTACK", inGameRank: "Expert" });
  await ok("POST", `/members/${discord}/player-profile`, { playerId: second.id, position: "ALL", inGameRank: "Silver" });
  const cup = await ok("POST", "/tournaments", { name: "Configured Cup", gameId: a.id, startDate: "2030-01-01", entryMode: "SOLO", registrationOpen: true });
  await ok("POST", `/members/${discord}/solo/${cup.id}/join`, { playerId: first.id, rank: "Expert", rankProofUrl: RANK_PROOF });
  assert.deepEqual((await ok("GET", `/members/${discord}/registrations?gameId=${a.id}`)).data.map((t: any) => t.id), [cup.id]);
  assert.deepEqual((await ok("GET", `/members/${discord}/registrations?gameId=${b.id}`)).data, []);
  const renamed = await ok("PATCH", `/games/${a.id}`, { ranks: configured.rankSettings.map((r: any) => ({ id: r.id, name: r.name === "Expert" ? "Master" : r.name, iconUrl: r.iconUrl })) });
  assert.equal(renamed.rankSettings[1].id, configured.rankSettings[1].id);
  assert.equal((await ok("GET", `/players/${first.id}`)).inGameRank, "Master");
  assert.equal((await ok("GET", `/players/${second.id}`)).inGameRank, "Silver");
  assert.equal((await ok("GET", `/tournaments/${cup.id}/solo`)).signups[0].rank, "Expert", "old signup stays as registered");
  await ok("PATCH", `/games/${a.id}`, { ranks: renamed.rankSettings.map((r: any) => ({ id: r.id, name: r.name, iconUrl: r.iconUrl, archived: r.name === "Master" })) });
  assert.deepEqual((await ok("GET", `/members/${discord}/player-ranks?gameId=${a.id}`)).data.map((r: any) => r.name), ["Beginner"]);
  assert.equal((await call("POST", `/members/${discord}/player-profile`, { playerId: first.id, position: "ATTACK", inGameRank: "Master" })).status, 400);
  assert.equal((await ok("GET", `/predict/members/${discord}`)).coins, wallet.coins, "game profiles do not change prediction wallet");
});
