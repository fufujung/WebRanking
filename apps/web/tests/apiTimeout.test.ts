import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

test("a page read gives up on a stuck API instead of hanging", async () => {
  // An API that accepts the request and never answers, as a stuck one does.
  const server = http.createServer(() => {});
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const real = globalThis.setTimeout;
  const started = Date.now();
  try {
    const { api, ApiError, READ_TIMEOUT_MS } = await import("../lib/api");
    assert.ok(READ_TIMEOUT_MS <= 20_000);
    // Shortened for the test: the same code path, a 200 ms limit.
    globalThis.setTimeout = ((fn: () => void, ms?: number) => real(fn, ms === READ_TIMEOUT_MS ? 200 : ms)) as typeof setTimeout;
    await assert.rejects(api("/tournaments"), (e) => e instanceof ApiError && e.status === 504);
  } finally {
    globalThis.setTimeout = real;
    server.closeAllConnections();
    server.close();
  }
  assert.ok(Date.now() - started < 5_000);
});
