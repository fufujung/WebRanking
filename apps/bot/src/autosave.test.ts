/** Bank (2026-12-28): a team's finished result goes in by itself; what is still missing is listed for the organizer. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { autoSaveBlockers, autoSaveFollowUps } from "./results.js";
import type { Draft, DraftPlayer } from "./types.js";

const player = (side: "A" | "B", name: string, extra: Partial<DraftPlayer> = {}): DraftPlayer => ({
  playerId: `p-${name}`, name, side, pts: 1, reb: 0, blk: 0, stl: 0, ast: 0, lbr: 0, rating: null, award: null, ...extra,
});
const game = (scoreA: number, scoreB: number, players = [player("A", "a1"), player("A", "a2"), player("A", "a3"), player("B", "b1"), player("B", "b2"), player("B", "b3")]) => ({ scoreA, scoreB, imageUrl: null, players });
const draft = (over: Partial<Draft> = {}): Draft => ({
  teamAId: "A", teamAName: "Red", teamBId: "B", teamBName: "Blue", scoreA: 2, scoreB: 1,
  games: [game(21, 10), game(10, 21), game(21, 15)], warnings: [], notes: "", ...over,
});

describe("saving a result by itself", () => {
  test("a finished, complete series goes in with nothing left to check", () => {
    assert.deepEqual(autoSaveBlockers(draft(), { bestOf: 3 }), []);
    assert.deepEqual(autoSaveFollowUps(draft()), []);
  });

  test("an unfinished series or unknown teams never go in by themselves", () => {
    assert.match(autoSaveBlockers(draft({ scoreA: 1, scoreB: 0, games: [game(21, 10)] }), { bestOf: 3 }).join(), /ยังไม่จบ BO3/);
    assert.match(autoSaveBlockers(draft({ scoreA: 3, scoreB: 0 }), { bestOf: 3 }).join(), /ยังไม่จบ BO3/);
    assert.match(autoSaveBlockers(draft({ teamBId: null }), { bestOf: 3 }).join(), /ทีมไหน/);
    assert.match(autoSaveBlockers(draft({ games: [] }), { bestOf: 3 }).join(), /ไม่พบสกอร์บอร์ด/, "a plain post needs its scoreboards");
    assert.deepEqual(autoSaveBlockers(draft({ games: [] }), { bestOf: 3, declared: true }), [], "a typed score from the form is enough");
  });

  test("missing stats, unsure names and the reader's warnings don't stop it, they are passed on", () => {
    const d = draft({
      games: [game(21, 10), game(10, 21, [player("A", "a1"), player("B", "b1", { unsure: true }), player("B", "??", { playerId: null })])],
      warnings: ["ไม่แน่ใจว่าทีมไหนเป็นฝั่ง Ally"],
    });
    assert.deepEqual(autoSaveBlockers(d, { bestOf: 3 }), []);
    const todo = autoSaveFollowUps(d).join(" | ");
    assert.match(todo, /มีสถิติ 2 จาก 3 เกม/);
    assert.match(todo, /เกม 2: ทีม Red มีสถิติ 1 จาก 3 คน/);
    assert.match(todo, /ผลรายเกม 1-1 ไม่ตรงกับสกอร์ 2-1/);
    assert.match(todo, /ชื่อที่ยังไม่ชัวร์: เกม 2 b1, เกม 2 \?\?/);
    assert.match(todo, /ไม่แน่ใจว่าทีมไหน/);
    const picked = draft({ games: [game(21, 10), game(10, 21), game(21, 15, [...game(0, 0).players.slice(0, 5), player("B", "b3", { unsure: true, picked: true })])] });
    assert.deepEqual(autoSaveFollowUps(picked), [], "a row a person picked is not in doubt");
  });
});
