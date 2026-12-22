import { test } from "node:test";
import assert from "node:assert/strict";
import { shortTeamNames } from "../lib/format";

test("names sharing a long start show the part that tells them apart", () => {
  const m = shortTeamNames(["Street Rivals Showdown ทีม 1", "Street Rivals Showdown ทีม 12", "Street Rivals Showdown ทีม 2"]);
  assert.equal(m.get("Street Rivals Showdown ทีม 1"), "ทีม 1");
  assert.equal(m.get("Street Rivals Showdown ทีม 12"), "ทีม 12");
});

test("ordinary names are left alone", () => {
  for (const names of [["Red", "Blue"], ["Team A", "Team B"], ["Alpha X", "Alpha X2"], ["Solo"], ["Same Name", "Same Name"]]) {
    const m = shortTeamNames(names);
    for (const n of names) assert.equal(m.get(n), n);
  }
});
