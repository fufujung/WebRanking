import { test } from "node:test";
import assert from "node:assert/strict";
import { bracketPng, bracketSvg, fitName } from "./bracketImage.js";

const team = (n: number) => ({ id: `t${n}`, name: `Street Rivals Showdown ทีม ${n}`, tag: null, logoUrl: null, seed: n, placement: null, captainDiscordId: null, roster: [] }) as any;
const match = (over: any) => ({ byeA: false, byeB: false, sourceA: null, sourceB: null, status: "PENDING", outcome: null, winnerId: null, scoreA: null, scoreB: null, matchId: null, scheduledAt: null, deadline: null, checkInA: null, checkInB: null, disputed: false, disputeNote: null, winnerTo: null, loserTo: null, teamA: null, teamB: null, stage: "W", ...over });

test("the bracket picture: short team names, scores, Thai text, a PNG", async () => {
  const m1 = match({ id: "a", code: "W1-1", number: 1, round: 1, label: "รอบรองชนะเลิศ", teamA: team(1), teamB: team(4), status: "DONE", outcome: "PLAYED", scoreA: 2, scoreB: 1, winnerId: "t1", winnerTo: "W2-1" });
  const m2 = match({ id: "b", code: "W1-2", number: 2, round: 1, label: "รอบรองชนะเลิศ", teamA: team(2), teamB: team(3), status: "READY", scheduledAt: "2026-12-26T07:30:00Z", winnerTo: "W2-1" });
  const m3 = match({ id: "c", code: "W2-1", number: 3, round: 2, label: "รอบชิงชนะเลิศ", teamA: team(1), sourceB: "ผู้ชนะ M2" });
  const b: any = { tournamentId: "x", name: "Street Rivals Showdown <&>", status: "LIVE", teams: [1, 2, 3, 4].map(team), matches: [m1, m2, m3], placements: [] };
  const { svg } = bracketSvg(b);
  assert.match(svg, />ทีม 1</);
  assert.doesNotMatch(svg, /Street Rivals Showdown ทีม/, "names shortened like the website");
  assert.match(svg, />2</);
  assert.match(svg, /26\/12 14:30/, "Thai time");
  assert.match(svg, /ผู้ชนะ M2/);
  assert.match(svg, /&lt;&amp;&gt;/, "text escaped");
  const png = await bracketPng(b);
  assert.ok(png && png.subarray(1, 4).toString() === "PNG");
  assert.equal(await bracketPng({ ...b, matches: [] }), null);
});

test("fitName cuts long names and does not count Thai marks", () => {
  assert.equal(fitName("ทีม 1", 5), "ทีม 1");
  assert.equal(fitName("abcdefghij", 5), "abcde…");
  assert.equal(fitName("ที่นี่", 3), "ที่นี่");
});
