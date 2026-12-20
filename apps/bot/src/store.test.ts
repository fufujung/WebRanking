import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JsonStore } from "./store.js";

test("JSON store retries a temporary rename lock and preserves the atomic snapshot", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tr-store-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const file = path.join(dir, "state.json");
  const store = new JsonStore<{ value: number }>(file);
  store.set("key", { value: 1 });
  const rename = fs.renameSync;
  let attempts = 0;
  t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (++attempts <= 2) {
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { key: { value: 1 } });
      throw Object.assign(new Error("temporarily locked"), { code: "EPERM" });
    }
    rename(from, to);
  });
  store.set("key", { value: 2 });
  assert.ok(attempts >= 3);
  assert.deepEqual(new JsonStore<{ value: number }>(file).get("key"), { value: 2 });
  assert.equal(fs.existsSync(`${file}.tmp`), false);
});

test("JSON store does not hide permanent write errors or replace the last good snapshot", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tr-store-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const file = path.join(dir, "state.json");
  const store = new JsonStore<{ value: number }>(file);
  store.set("key", { value: 1 });
  const rename = t.mock.method(fs, "renameSync", () => {
    throw Object.assign(new Error("cannot rename"), { code: "ENOENT" });
  });
  assert.throws(() => store.set("key", { value: 2 }), { code: "ENOENT" });
  assert.equal(rename.mock.callCount(), 1);
  assert.deepEqual(new JsonStore<{ value: number }>(file).get("key"), { value: 1 });
});
