// One full cycle: load store → import Telegram-private inbox (if any) →
// collect public channels → test configs with Xray → rank/prune → publish feeds.
//
// Env:
//   STATE_DIR       where store.json + publish/ live (default ./state)
//   CHANNELS_PATH   public channels JSON (default config/channels.json)
//   CHANNELS_CSV    optional quick override "chan1,chan2" (adds to file list)
//   XRAY_BIN        path to xray binary (default ./xray/xray)
//   LIMIT           max configs to test this run (default 800)
//   CONCURRENCY     parallel Xray workers (default 16)
//   MAX_MINUTES     testing time budget (default 35)
//   BASE_PORT       first local SOCKS port (default 21000)
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { collectPublic } from "./collect-public.mjs";
import { collectSources } from "./collect-sources.mjs";
import { extractLinks } from "./parse.mjs";
import { loadStore, saveStore, upsertLink, selectQueue, applyResult, prune, writePublishDir } from "./store.mjs";
import { attachOperatorTests } from "./operator-tests.mjs";
import { testLink } from "./tester.mjs";

const STATE_DIR = process.env.STATE_DIR ?? "state";
const CHANNELS_PATH = process.env.CHANNELS_PATH ?? "config/channels.json";
const SOURCES_PATH = process.env.SOURCES_PATH ?? "config/sources.json";
const XRAY_BIN = process.env.XRAY_BIN ?? "./xray/xray";
const LIMIT = Number(process.env.LIMIT ?? 800);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 16);
const MAX_MS = Number(process.env.MAX_MINUTES ?? 35) * 60_000;
const BASE_PORT = Number(process.env.BASE_PORT ?? 21000);
const EXPOSE_PRIVATE_FEEDS = process.env.EXPOSE_PRIVATE_FEEDS === "true";

const now = Date.now();
const store = loadStore(STATE_DIR);
console.log(`Store loaded: ${Object.keys(store.configs).length} configs, ${Object.keys(store.channelsProgress).length} channels tracked`);

// ── 1. Import inbox from telegram_private.py (optional step) ────────────────
const inboxFile = path.join(STATE_DIR, "telegram-inbox.jsonl");
if (existsSync(inboxFile)) {
  let added = 0, seen = 0;
  if (!EXPOSE_PRIVATE_FEEDS) {
    console.log("Telegram-private inbox ignored: public feeds are private-safe by default");
  }
  for (const line of readFileSync(inboxFile, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const item = JSON.parse(line);
      for (const link of extractLinks(item.text ?? "")) {
        const r = EXPOSE_PRIVATE_FEEDS
          ? upsertLink(store, link, { source: item.source ?? null, sourceUrl: item.sourceUrl ?? null, now })
          : null;
        if (r === "added") added++;
        else if (r === "seen") seen++;
      }
    } catch { /* skip malformed line */ }
  }
  console.log(`Telegram-private inbox: +${added} new, ${seen} already known`);
}

// ── 2. Collect public channels ──────────────────────────────────────────────
let channels = [];
try {
  const raw = JSON.parse(await readFile(CHANNELS_PATH, "utf8"));
  channels = Array.isArray(raw) ? raw : raw.channels ?? [];
} catch (e) {
  console.warn(`No readable channels file at ${CHANNELS_PATH} (${e.message}) — public collect skipped`);
}
if (process.env.CHANNELS_CSV) {
  for (const u of process.env.CHANNELS_CSV.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (!channels.some((c) => (c.username ?? "").replace(/^@/, "").toLowerCase() === u.replace(/^@/, "").toLowerCase())) {
      channels.push({ username: u });
    }
  }
}
const collectStats = await collectPublic(store, channels, now);
console.log(`Public collect: +${collectStats.added} new configs from ${collectStats.channelsOk} channels (${collectStats.channelsFailed} failed)`);
let sources = [];
try {
  const raw = JSON.parse(await readFile(SOURCES_PATH, "utf8"));
  sources = Array.isArray(raw) ? raw : raw.urls ?? [];
} catch (e) {
  console.warn(`No readable sources file at ${SOURCES_PATH} (${e.message}) — feed collect skipped`);
}
const sourceStats = await collectSources(store, sources, now);
console.log(`Public feed collect: +${sourceStats.added} new configs from ${sourceStats.sourcesOk} sources (${sourceStats.sourcesFailed} failed)`);
saveStore(STATE_DIR, store);

// ── 3. Test with Xray ───────────────────────────────────────────────────────
const queue = selectQueue(store, LIMIT, now);
console.log(`Testing ${queue.length} configs (concurrency ${CONCURRENCY}, budget ${Math.round(MAX_MS / 60000)} min)`);
const tmp = mkdtempSync(path.join(os.tmpdir(), "xray-"));
const deadline = now + MAX_MS;
let cursor = 0, tested = 0, passed = 0;

async function worker(slot) {
  const port = BASE_PORT + slot;
  while (cursor < queue.length && Date.now() < deadline) {
    const item = queue[cursor++];
    let result;
    try {
      result = await testLink(item.link, { xrayBin: XRAY_BIN, port, tmpDir: tmp });
    } catch {
      result = { ok: false };
    }
    applyResult(store, item.hash, result, Date.now());
    tested++;
    if (result.ok) passed++;
    if (tested % 50 === 0) {
      console.log(`  ${tested}/${queue.length} tested, ${passed} passed`);
      saveStore(STATE_DIR, store); // checkpoint: a killed run never loses progress
    }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i)));
rmSync(tmp, { recursive: true, force: true });
console.log(`Testing done: ${tested} tested, ${passed} passed`);

// ── 4. Operator results from local Real pings (optional) ────────────────────
const operatorStats = await attachOperatorTests(store, { now: Date.now() });
if (operatorStats.skipped) console.log(`Operator results skipped: ${operatorStats.skipped}`);
else if (operatorStats.error) console.warn(`Operator results failed: ${operatorStats.error}`);
else {
  console.log(`Operator results: ${operatorStats.matched} configs matched from ${operatorStats.reports} reports`);
}
saveStore(STATE_DIR, store);

// ── 5. Prune, save, publish ─────────────────────────────────────────────────
const removed = prune(store, Date.now());
saveStore(STATE_DIR, store);

const publishDir = path.join(STATE_DIR, "publish");
await mkdir(publishDir, { recursive: true });
const counts = writePublishDir(store, publishDir, Date.now());
saveStore(STATE_DIR, store); // ensure store.json sits next to publish/ for the feeds branch

console.log(JSON.stringify({
  ok: true,
  collectedNew: collectStats.added + sourceStats.added,
  sourcesOk: sourceStats.sourcesOk,
  sourcesFailed: sourceStats.sourcesFailed,
  tested, passed, pruned: removed,
  operatorMatched: operatorStats.matched ?? 0,
  counts,
  publishDir,
}));
