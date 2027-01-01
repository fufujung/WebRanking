/** The tournament's square cover picture on the Discord sign-up posts (team and solo). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { coverThumbnail } from "./format.js";
import { registrationPanel } from "./tourFormat.js";
import { drawnPanel, soloPanel, type SoloView } from "./solo.js";
import type { Bracket } from "./types.js";

const SITE = "https://therankingovertime.example";

test("cover thumbnail: an uploaded picture goes through the public site, an https link as it is", () => {
  assert.deepEqual(coverThumbnail("/uploads/abc-1.png", SITE), { url: `${SITE}/uploads/abc-1.png` });
  assert.deepEqual(coverThumbnail("/uploads/abc-1.png", `${SITE}/`), { url: `${SITE}/uploads/abc-1.png` });
  assert.deepEqual(coverThumbnail("https://cdn.example.com/c.jpg", SITE), { url: "https://cdn.example.com/c.jpg" });
  // No cover, no public site for an upload, a private address, or anything not a plain picture path: no thumbnail.
  for (const [cover, site] of [[null, SITE], [undefined, SITE], ["/uploads/a.png", undefined], ["/uploads/a.png", "http://localhost:3000"], ["/uploads/../x", SITE], ["javascript:alert(1)", SITE], ["http://127.0.0.1/x.png", SITE]] as const) {
    assert.equal(coverThumbnail(cover, site), undefined, String(cover));
  }
});

const bracket = (coverUrl: string | null): Bracket => ({
  tournamentId: "t1", name: "Slam Dunk Showdown", coverUrl, format: "SINGLE_ELIMINATION", status: "NONE", bestOf: 3, finalBestOf: null,
  lateMinutes: 15, rosterMin: 3, rosterMax: 5, maxTeams: 32, registrationOpen: true, startDate: "2099-01-02T12:00:00Z",
  rosterLocked: false, rosterLockAt: null, teams: [], positions: null, matches: [], standings: null, placements: [],
});
const solo: SoloView = { entryMode: "SOLO", teamSize: 3, ranks: [], registrationOpen: true, drawn: false, signups: [] };

test("sign-up posts show the cover as the thumbnail, and nothing when there is none", () => {
  const url = `${SITE}/uploads/cover.png`;
  assert.deepEqual(registrationPanel(bracket("/uploads/cover.png"), SITE).thumbnail, { url });
  assert.deepEqual(soloPanel(bracket("/uploads/cover.png"), solo, SITE).thumbnail, { url });
  assert.deepEqual(drawnPanel(bracket("/uploads/cover.png"), SITE).thumbnail, { url });
  assert.equal(registrationPanel(bracket(null), SITE).thumbnail, undefined);
  assert.equal(soloPanel(bracket(null), solo, SITE).thumbnail, undefined);
});
