import { monitorEventLoopDelay } from "node:perf_hooks";

/**
 * Leaves a trace in the API log when the process struggles, so the next outage can be explained from
 * the log alone (logs/api.log on the server):
 * - a promise that fails with nobody waiting for it is logged instead of ending the API mid-tournament;
 * - an uncaught exception is logged with its stack, then the API exits and deploy/run.mjs restarts it
 *   (after one the process state is unknown, so carrying on is not safe);
 * - a stalled event loop (nothing answered for `stallMs`, even /health) and high memory are logged.
 */
export function watchProcess(opts: { stallMs?: number; everyMs?: number; heapWarnMb?: number; log?: (line: string) => void } = {}) {
  const log = opts.log ?? ((line: string) => console.error(line));
  const stallMs = opts.stallMs ?? 2_000;
  const everyMs = opts.everyMs ?? 5_000;
  const heapWarnMb = opts.heapWarnMb ?? 1_200;
  const mb = (n: number) => Math.round(n / 1e6);
  const memory = () => {
    const m = process.memoryUsage();
    return `rss ${mb(m.rss)} MB, heap ${mb(m.heapUsed)}/${mb(m.heapTotal)} MB, external ${mb(m.external)} MB`;
  };

  const onRejection = (reason: unknown) => {
    log(`[watch] unhandled promise rejection (API keeps running): ${reason instanceof Error ? reason.stack : String(reason)}`);
  };
  const onException = (err: Error, origin: string) => {
    log(`[watch] ${origin}, the API restarts: ${err?.stack ?? String(err)} | ${memory()}`);
    process.exit(1);
  };
  process.on("unhandledRejection", onRejection);
  process.on("uncaughtException", onException);

  const delay = monitorEventLoopDelay({ resolution: 20 });
  delay.enable();
  let last = Date.now();
  let lastMemoryNote = 0;
  const timer = setInterval(() => {
    const now = Date.now();
    const gap = now - last - everyMs;
    last = now;
    const worst = delay.max / 1e6;
    delay.reset();
    if (gap > stallMs || worst > stallMs) log(`[watch] the API was stuck for ${Math.round(Math.max(gap, worst))} ms (nothing could be answered) | ${memory()}`);
    const heap = process.memoryUsage().heapUsed;
    if (mb(heap) > heapWarnMb && now - lastMemoryNote > 60_000) {
      lastMemoryNote = now;
      log(`[watch] memory is high | ${memory()}`);
    }
  }, everyMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    delay.disable();
    process.off("unhandledRejection", onRejection);
    process.off("uncaughtException", onException);
  };
}
