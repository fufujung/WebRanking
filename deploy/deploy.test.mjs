// Tests for the auto-deploy: a fake GitHub release and a fake site (api, web, bot) kept running by
// deploy/run.mjs, then real deploy runs against them: a good build, a broken build that must roll
// back, and a database change.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { inQuietHours, isProtected, settings, readZip, safeRel, sha256, writeZip } from "./lib.mjs";

test("zip round trip keeps names and bytes", () => {
  const entries = [
    { name: "a.txt", data: Buffer.from("hello") },
    { name: "apps/web/.next/server/app/ตาราง/page.js", data: Buffer.from("x".repeat(5000)) },
    { name: "empty", data: Buffer.alloc(0) },
  ];
  const back = readZip(writeZip(entries));
  assert.deepEqual(
    back.map((e) => [e.name, e.data.toString()]),
    entries.map((e) => [e.name, e.data.toString()]),
  );
});

test("a damaged zip is refused", () => {
  const zip = writeZip([{ name: "a.txt", data: Buffer.from("hello hello hello") }]);
  zip[40] ^= 0xff;
  assert.throws(() => readZip(zip));
});

test("secrets, database, uploads and packages are never part of a deploy", () => {
  for (const p of [
    "apps/api/.env",
    "apps/web/.env.local",
    "apps/bot/.env",
    "apps/api/prisma/dev.db",
    "apps/api/prisma/dev.db-wal",
    "apps/api/uploads/logo.png",
    "apps/bot/data/guilds.json",
    "node_modules/next/package.json",
    "apps/web/node_modules/x.js",
    "apps/web/.next/cache/a",
    "logs/api.log",
  ]) {
    assert.equal(isProtected(p), true, p);
  }
  for (const p of ["apps/api/.env.example", "apps/api/dist/index.js", "apps/web/.next/BUILD_ID", "package.json"]) {
    assert.equal(isProtected(p), false, p);
  }
});

test("paths that leave the app folder are refused", () => {
  for (const p of ["../x", "a/../../x", "/etc/passwd", "C:/Windows/x", "a//b"]) assert.throws(() => safeRel(p), p);
  assert.equal(safeRel("apps\\api\\dist\\index.js"), "apps/api/dist/index.js");
});

test("stream hours are 18:00-24:00 Thai time", () => {
  const cfg = { quietHours: [18, 24] };
  assert.equal(inQuietHours(cfg, new Date("2026-10-24T10:59:00Z")), false); // 17:59
  assert.equal(inQuietHours(cfg, new Date("2026-10-24T11:00:00Z")), true); // 18:00
  assert.equal(inQuietHours(cfg, new Date("2026-10-24T16:59:00Z")), true); // 23:59
  assert.equal(inQuietHours(cfg, new Date("2026-10-24T17:00:00Z")), false); // 00:00
  // Default: no window, updates go live at any hour.
  const saved = process.env.THERANKING_DEPLOY_DIR;
  process.env.THERANKING_DEPLOY_DIR = path.join(os.tmpdir(), `no-config-${process.pid}`);
  try {
    assert.equal(inQuietHours(settings(), new Date("2026-10-24T13:00:00Z")), false); // 20:00
  } finally {
    if (saved === undefined) delete process.env.THERANKING_DEPLOY_DIR;
    else process.env.THERANKING_DEPLOY_DIR = saved;
  }
});

// ---- the whole deploy against a fake site ----

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "theranking-deploy-"));
const appDir = path.join(tmp, "app");
const stateDir = path.join(tmp, "state");
const env = { ...process.env, THERANKING_DEPLOY_DIR: stateDir };
const supervisors = [];
let github;
let release = { assets: [] };
const files = new Map();
/** Files whose download link answers 504, as GitHub's sometimes does. */
const brokenLinks = new Set();
let config;
let apiPort;
let webPort;

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

// One version of the fake site. `broken` makes the API crash on start, `botCrash` the bot a moment
// after start. The fake API saves a POST into the database file, except while the deploy holds writes.
function site(version, { broken = false, botCrash = false, schema = "v1" } = {}) {
  const server = (portVar) =>
    `const http = require("http");\nconst fs = require("fs");\n` +
    (broken ? `process.exit(1);\n` : "") +
    `http.createServer((q, r) => {\n` +
    `  if (q.method !== "POST") return r.end("${version}");\n` +
    `  if (fs.existsSync(process.env.THERANKING_WRITE_GATE)) { r.statusCode = 503; return r.end("held"); }\n` +
    `  fs.appendFileSync(require("path").join(__dirname, "../prisma/dev.db"), "+saved");\n` +
    `  r.end("saved");\n` +
    `}).listen(Number(process.env.${portVar}), "127.0.0.1");\n`;
  return {
    "package.json": `{"name":"fake","version":"${version}"}`,
    "package-lock.json": `{"lockfileVersion":3}`,
    "apps/api/prisma/schema.prisma": `// schema ${schema}`,
    "apps/api/dist/index.js": server("API_PORT"),
    "apps/api/package.json": `{"type":"commonjs"}`,
    "apps/bot/dist/index.js": botCrash ? `setTimeout(() => process.exit(1), 300);\n` : `setInterval(() => {}, 1000);\n`,
    "apps/bot/package.json": `{"type":"commonjs"}`,
    "apps/web/balance.mjs": `import http from "node:http";\nhttp.createServer((q, r) => r.end("${version}")).listen(Number(process.env.WEB_PORT), "127.0.0.1");\n`,
    "apps/web/.next/BUILD_ID": version,
    [`apps/web/.next/static/${version}.js`]: version,
    [`only-in-${version}.txt`]: version,
  };
}

function writeTree(dir, tree) {
  for (const [rel, text] of Object.entries(tree)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
}

let shaCounter = 0;
// Publishes a build of `tree` on the fake release, the way the GitHub workflow does.
function publish(tree, { uploader = "github-actions[bot]" } = {}) {
  const sha = String(++shaCounter).padStart(40, "a");
  const deployFiles = Object.fromEntries(
    fs.readdirSync(import.meta.dirname).map((f) => [`deploy/${f}`, fs.readFileSync(path.join(import.meta.dirname, f))]),
  );
  const entries = Object.entries({ ...tree, ...deployFiles }).map(([name, data]) => ({ name, data: Buffer.from(data) }));
  const zip = writeZip(entries);
  const manifest = {
    sha,
    title: `build ${sha.slice(-2)}`,
    bundle: `theranking-${sha.slice(0, 12)}.zip`,
    size: zip.length,
    sha256: sha256(zip),
    files: entries.length,
    lockHash: sha256(Buffer.from(tree["package-lock.json"])),
    schemaHash: sha256(Buffer.from(tree["apps/api/prisma/schema.prisma"])),
  };
  files.set(manifest.bundle, zip);
  files.set("manifest.json", Buffer.from(JSON.stringify(manifest)));
  const base = `http://127.0.0.1:${github.address().port}/download/`;
  release = {
    assets: [manifest.bundle, "manifest.json"].map((name) => ({
      name,
      browser_download_url: base + name,
      url: `http://127.0.0.1:${github.address().port}/api-asset/${name}`,
      uploader: { login: uploader },
    })),
  };
  return manifest;
}

// Runs the deploy as the server's scheduled task would (asynchronously: the fake GitHub lives in
// this process and has to answer it).
function deploy(...flags) {
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(appDir, "deploy/auto-deploy.mjs"), ...flags], { env }, (err, stdout, stderr) =>
      resolve({ code: err ? err.code : 0, out: `${stdout}${stderr}` }),
    );
  });
}
const deployNow = () => deploy("--now");

const get = async (port) => (await fetch(`http://127.0.0.1:${port}/`)).text();
const state = () => JSON.parse(fs.readFileSync(path.join(stateDir, "state.json"), "utf8"));

async function waitFor(check, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
    try {
      if (await check()) return;
    } catch {}
  }
  throw new Error("timed out");
}

before(async () => {
  github = http
    .createServer((req, res) => {
      if (req.url === "/repos/fufujung/WebRanking/releases/tags/live-build") return res.end(JSON.stringify(release));
      // The API's asset address only serves the file when asked for raw bytes, like GitHub's.
      const viaApi = req.url.startsWith("/api-asset/");
      if (viaApi && req.headers.accept !== "application/octet-stream") return res.writeHead(415).end();
      const name = req.url.replace(viaApi ? "/api-asset/" : "/download/", "");
      if (!viaApi && brokenLinks.has(name)) return res.writeHead(504).end();
      const file = files.get(name);
      if (!file) return res.writeHead(404).end();
      res.end(file);
    })
    .listen(0, "127.0.0.1");
  await new Promise((r) => github.once("listening", r));
  apiPort = await freePort();
  webPort = await freePort();
  env.API_PORT = String(apiPort);
  env.WEB_PORT = String(webPort);

  // What is on the server before the first auto-deploy: version v1 plus the server's own files.
  writeTree(appDir, site("v1"));
  fs.cpSync(import.meta.dirname, path.join(appDir, "deploy"), { recursive: true });
  writeTree(appDir, {
    "apps/api/.env": "SECRET=keep",
    "apps/api/prisma/dev.db": "db-v1",
    "apps/api/uploads/logo.png": "logo",
    "apps/bot/data/guilds.json": "[1]",
    "run-api.cmd": "server-only file",
  });
  config = {
    githubApi: `http://127.0.0.1:${github.address().port}`,
    apiHealth: `http://127.0.0.1:${apiPort}/health`,
    webHealth: `http://127.0.0.1:${webPort}/`,
    backupDir: path.join(tmp, "backups"),
    restartDelayMs: 300,
    botSteadyMs: 1000,
    healthTimeoutMs: 15_000,
    installCommand: `node -e "require('fs').writeFileSync('installed.txt', 'yes')"`,
    setupCommand: `node -e "const f=require('fs'); f.writeFileSync('apps/api/prisma/dev.db', 'db-migrated'); f.appendFileSync('setup-runs.txt', 'x')"`,
    generateCommand: `node -e "require('fs').appendFileSync('generate-runs.txt', 'x')"`,
    quietHours: [0, 24],
  };
  writeTree(stateDir, { "config.json": JSON.stringify(config) });
  for (const app of ["api", "web", "bot"]) {
    supervisors.push(spawn(process.execPath, [path.join(appDir, "deploy/run.mjs"), app], { env, stdio: "ignore" }));
  }
  await waitFor(async () => (await get(apiPort)) === "v1" && (await get(webPort)) === "v1");
});

after(() => {
  for (const s of supervisors) s.kill("SIGKILL");
  for (const app of ["api", "web", "bot"]) {
    try {
      const { pid } = JSON.parse(fs.readFileSync(path.join(stateDir, `${app}.pid`), "utf8"));
      if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
      else process.kill(-pid, "SIGKILL");
    } catch {}
  }
  github?.close();
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  } catch {}
});

test("deploy: nothing happens in stream hours without --now", async () => {
  publish(site("v2"));
  assert.equal((await deploy()).code, 0);
  assert.equal(fs.existsSync(path.join(stateDir, "state.json")), false);
});

test("deploy: a good build goes live and keeps secrets, database and uploads", async () => {
  const m = publish(site("v2"));
  const r = await deployNow();
  assert.equal(r.code, 0, r.out);
  assert.equal(await get(apiPort), "v2");
  assert.equal(await get(webPort), "v2");
  assert.equal(state().sha, m.sha);
  const read = (rel) => fs.readFileSync(path.join(appDir, rel), "utf8");
  assert.equal(read("apps/api/.env"), "SECRET=keep");
  assert.equal(read("apps/api/prisma/dev.db"), "db-v1");
  assert.equal(read("apps/api/uploads/logo.png"), "logo");
  assert.equal(read("apps/bot/data/guilds.json"), "[1]");
  assert.equal(read("run-api.cmd"), "server-only file", "files the build never had stay");
  assert.equal(fs.existsSync(path.join(appDir, "apps/web/.next/static/v1.js")), false, "old build output is gone");
  assert.equal(fs.existsSync(path.join(appDir, "installed.txt")), false, "same lockfile: no reinstall");
  assert.equal(fs.existsSync(path.join(appDir, "setup-runs.txt")), false, "same schema: no database step");
  // A second run with the same build does nothing.
  assert.equal((await deployNow()).code, 0);
  assert.equal(fs.existsSync(path.join(appDir, "setup-runs.txt")), false);
});

test("deploy: when the download link answers 504 the file comes from the API's asset address", async () => {
  const m = publish(site("v2")); // the same site again, so the tests after this one still start from v2
  brokenLinks.add(m.bundle);
  brokenLinks.add("manifest.json");
  try {
    const r = await deployNow();
    assert.equal(r.code, 0, r.out);
    assert.equal(await get(apiPort), "v2");
    assert.equal(state().sha, m.sha);
  } finally {
    brokenLinks.clear();
  }
});

test("deploy: a broken build is rolled back and not retried", async () => {
  const good = state().sha;
  const m = publish(site("v3", { broken: true, schema: "v3" }));
  const r = await deployNow();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /putting the previous version back/);
  assert.match(r.out, /previous version is running again/);
  assert.equal(await get(apiPort), "v2");
  assert.equal(await get(webPort), "v2");
  assert.equal(fs.existsSync(path.join(appDir, "only-in-v3.txt")), false);
  assert.equal(fs.existsSync(path.join(appDir, "only-in-v2.txt")), true);
  assert.equal(
    fs.readFileSync(path.join(appDir, "apps/api/prisma/dev.db"), "utf8"),
    "db-v1",
    "database put back after a failed change",
  );
  assert.equal(fs.readFileSync(path.join(appDir, "apps/api/prisma/schema.prisma"), "utf8"), "// schema v1");
  const kept = fs.readdirSync(config.backupDir).map((d) => path.join(config.backupDir, d, "db-after-failed-deploy/dev.db")).find((f) => fs.existsSync(f));
  assert.equal(kept && fs.readFileSync(kept, "utf8"), "db-migrated", "what the failed version wrote is kept aside");
  assert.equal(fs.readFileSync(path.join(appDir, "generate-runs.txt"), "utf8"), "x", "database client rebuilt for the old schema");
  assert.equal(state().sha, good);
  assert.equal(state().failedSha, m.sha);
  // Without --now the failed build is not tried again.
  fs.writeFileSync(path.join(stateDir, "config.json"), JSON.stringify({ ...config, quietHours: [] }));
  assert.equal((await deploy()).code, 0);
  assert.equal(await get(apiPort), "v2");
  assert.equal(state().failedSha, m.sha);
});

test("deploy: new packages and a database change run install and setup", async () => {
  const tree = site("v4", { schema: "v4" });
  tree["package-lock.json"] = `{"lockfileVersion":3,"new":true}`;
  fs.mkdirSync(path.join(appDir, "node_modules/old"), { recursive: true });
  const m = publish(tree);
  const r = await deployNow();
  assert.equal(r.code, 0, r.out);
  assert.equal(await get(apiPort), "v4");
  assert.equal(fs.readFileSync(path.join(appDir, "installed.txt"), "utf8"), "yes");
  assert.equal(fs.readFileSync(path.join(appDir, "apps/api/prisma/dev.db"), "utf8"), "db-migrated");
  assert.equal(fs.existsSync(path.join(appDir, "only-in-v2.txt")), false, "files an earlier deploy put here are removed");
  assert.equal(fs.existsSync(path.join(appDir, "node_modules/old")), false, "packages were reinstalled from scratch");
  assert.equal(state().sha, m.sha);
});

test("deploy: a build not uploaded by GitHub Actions is refused", async () => {
  const before = state().sha;
  publish(site("v5"), { uploader: "someone" });
  const r = await deployNow();
  assert.equal(r.code, 1);
  assert.match(r.out, /not uploaded by github-actions\[bot\]/);
  assert.equal(state().sha, before);
  assert.equal(await get(apiPort), "v4");
});

test("deploy: apps not kept running by run.mjs are never touched", async () => {
  const pid = path.join(stateDir, "bot.pid");
  fs.renameSync(pid, `${pid}.away`);
  try {
    publish(site("v6"));
    const r = await deployNow();
    assert.equal(r.code, 1);
    assert.match(r.out, /bot not started by deploy\/run.mjs/);
    assert.equal(await get(apiPort), "v4");
  } finally {
    fs.renameSync(`${pid}.away`, pid);
  }
});

test("deploy: a failed backup changes nothing and never leaves the site held", async () => {
  const before = state().sha;
  const db = path.join(appDir, "apps/api/prisma/dev.db");
  fs.renameSync(db, `${db}.away`);
  fs.mkdirSync(db); // reading it fails, like a locked or unreadable database file
  try {
    publish(site("v7"));
    const r = await deployNow();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /backup before the update failed/);
    assert.equal(fs.existsSync(path.join(stateDir, "HOLD")), false);
    await waitFor(async () => (await get(apiPort)) === "v4" && (await get(webPort)) === "v4");
    assert.equal(state().sha, before);
  } finally {
    fs.rmSync(db, { recursive: true, force: true });
    fs.renameSync(`${db}.away`, db);
  }
});

// ---- writes held during the check, interrupted deploys, the real database path, failed rollbacks ----

const appFile = (rel) => path.join(appDir, rel);
const read = (rel) => fs.readFileSync(appFile(rel), "utf8");
const post = async (port) => {
  const res = await fetch(`http://127.0.0.1:${port}/`, { method: "POST" });
  return res.status;
};
const setConfig = (extra) => fs.writeFileSync(path.join(stateDir, "config.json"), JSON.stringify({ ...config, quietHours: [], ...extra }));
const leftovers = () => ["HOLD", "WRITE_GATE", "progress.json"].filter((f) => fs.existsSync(path.join(stateDir, f)));

test("deploy: nothing saved while a new version is checked is lost when it is rolled back", async () => {
  setConfig();
  const live = await get(apiPort);
  assert.equal(await post(apiPort), 200, "writes work before the deploy");
  const before = read("apps/api/prisma/dev.db");
  publish(site("v8", { botCrash: true, schema: "v8" }));
  const running = deployNow();
  // While the new version is up and being checked, someone tries to save.
  await waitFor(async () => fs.existsSync(path.join(stateDir, "WRITE_GATE")) && (await get(apiPort)) === "v8");
  assert.equal(await post(apiPort), 503, "held, not acknowledged");
  const r = await running;
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /previous version is running again/);
  assert.equal(await get(apiPort), live);
  assert.equal(read("apps/api/prisma/dev.db"), before, "the database is the one from before, and nobody's save was in between");
  assert.deepEqual(leftovers(), []);
  assert.equal(await post(apiPort), 200, "writes work again");
});

test("deploy: a deploy killed half way is undone by the next run, even in stream hours", async () => {
  const live = await get(apiPort);
  const before = read("apps/api/prisma/dev.db");
  // The database step kills the deploy itself, like a power cut in the middle.
  setConfig({ setupCommand: `node -e "const f=require('fs'),p=require('path');process.kill(JSON.parse(f.readFileSync(p.join(process.env.THERANKING_DEPLOY_DIR,'deploy.lock'))).pid,'SIGKILL')"` });
  const m = publish(site("v9", { schema: "v9" }));
  const killed = await deployNow();
  assert.notEqual(killed.code, 0);
  assert.ok(fs.existsSync(path.join(stateDir, "progress.json")), "the unfinished deploy is on record");
  assert.ok(fs.existsSync(path.join(stateDir, "HOLD")), "the site is down until someone fixes it");
  setConfig({ quietHours: [0, 24] });
  const r = await deploy();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /finishing a deploy of .* that stopped at "applying"/);
  assert.match(r.out, /previous version is running again/);
  await waitFor(async () => (await get(apiPort)) === live);
  assert.equal(fs.existsSync(appFile("only-in-v9.txt")), false);
  assert.equal(read("apps/api/prisma/dev.db"), before);
  assert.equal(state().failedSha, m.sha);
  assert.deepEqual(leftovers(), []);
});

test("deploy: the database named in DATABASE_URL is the one backed up; a non-SQLite one stops the deploy first", async () => {
  setConfig();
  fs.mkdirSync(appFile("apps/api/data"), { recursive: true });
  fs.writeFileSync(appFile("apps/api/data/live.db"), "live-data");
  fs.writeFileSync(appFile("apps/api/.env"), 'SECRET=keep\nDATABASE_URL="file:../data/live.db?socket_timeout=20"\n');
  try {
    const m = publish(site("v10"));
    const r = await deployNow();
    assert.equal(r.code, 0, r.out);
    // The newest backup is this deploy's (the fake builds' short ids all look alike).
    const backup = fs.readdirSync(config.backupDir).sort().at(-1);
    assert.ok(backup.endsWith(m.sha.slice(0, 7)));
    assert.equal(fs.readFileSync(path.join(config.backupDir, backup, "db", "live.db"), "utf8"), "live-data");

    fs.writeFileSync(appFile("apps/api/.env"), 'SECRET=keep\nDATABASE_URL="postgresql://db.example/ranking"\n');
    const pid = JSON.parse(fs.readFileSync(path.join(stateDir, "api.pid"), "utf8")).pid;
    publish(site("v11"));
    const refused = await deployNow();
    assert.equal(refused.code, 1);
    assert.match(refused.out, /not a SQLite file/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(stateDir, "api.pid"), "utf8")).pid, pid, "the site was never stopped");
    assert.equal(await get(apiPort), "v10");
  } finally {
    fs.writeFileSync(appFile("apps/api/.env"), "SECRET=keep");
  }
});

test("deploy: a rollback that fails still leaves the site running and writable", async () => {
  setConfig({ generateCommand: `node -e "process.exit(3)"` });
  publish(site("v12", { botCrash: true, schema: "v12" }));
  const r = await deployNow();
  assert.equal(r.code, 1);
  assert.match(r.out, /ROLLBACK FAILED/);
  assert.deepEqual(leftovers(), []);
  await waitFor(async () => (await get(apiPort)) === "v10");
  setConfig();
});
