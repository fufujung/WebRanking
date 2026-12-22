import { test } from "node:test";
import assert from "node:assert/strict";
import { watchProcess } from "./lib/processWatch.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a stalled API and a forgotten failed promise leave a line in the log", async () => {
  const lines: string[] = [];
  const stop = watchProcess({ everyMs: 50, stallMs: 150, log: (l) => lines.push(l) });
  try {
    await sleep(120);
    assert.equal(lines.length, 0, "nothing logged while the API is fine");
    const end = Date.now() + 400;
    while (Date.now() < end) {} // blocks everything, as a stuck API does
    await sleep(120);
    assert.ok(lines.some((l) => /stuck for \d+ ms/.test(l) && /rss \d+ MB/.test(l)), lines.join("\n"));

    // The test runner has its own handler, so ours (the last one added) is called directly.
    const ours = process.listeners("unhandledRejection").at(-1)!;
    ours(new Error("nobody waits for me"), Promise.resolve());
    assert.ok(lines.some((l) => /unhandled promise rejection \(API keeps running\)[\s\S]*nobody waits for me/.test(l)));
  } finally {
    stop();
  }
});
