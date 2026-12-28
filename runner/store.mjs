// File-based store (no database server to host or babysit).
//
// store.json shape:
// {
//   version: 1,
//   channelsProgress: { "<username>": { lastMessageId, title, lastFetchedAt } },
//   configs: { "<hash>": { hash, link, protocol, name, host, port, network,
//                          security, sourceChannel, sourceUrl, status,
//                          latencyMs, score, history ("1011…", max 10 chars),
//                          testCount, passCount, country, exitIp,
//                          firstSeenAt, lastSeenAt, lastTestedAt, lastOkAt } }
// }
//
// Status rules (history = oldest→newest, "1"=pass):
//   stable   last test passed, >=3 tests, >=80% pass rate
//   unstable works now but new (<3 tests) or flaky
//   dead     never passed, failed twice in a row, or <50% pass rate
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { b64encode, parseLink, renameLink } from "./parse.mjs";

export const HISTORY_MAX = 10;
export const MAX_CONFIGS = 50_000;

export function computeStatus(history) {
  const len = history.length;
  if (len === 0) return "untested";
  const passes = history.split("").filter((c) => c === "1").length;
  const rate = passes / len;
  const lastOk = history.endsWith("1");
  if (!lastOk) {
    if (passes === 0 || history.endsWith("00") || rate < 0.5) return "dead";
    return "unstable";
  }
  if (len >= 3 && rate >= 0.8) return "stable";
  return "unstable";
}

/** Higher is better. Stability dominates, latency breaks ties. */
export function computeScore(history, latencyMs) {
  const len = history.length;
  if (len === 0) return 0;
  const passes = history.split("").filter((c) => c === "1").length;
  const rate = passes / len;
  if (!history.endsWith("1")) return Math.round(rate * 100);
  const lat = latencyMs ?? 3000;
  return Math.round(rate * 700 + Math.max(0, 300 - lat / 10));
}

export const isHealthy = (c) => (c.status === "stable" || c.status === "unstable") && c.history.endsWith("1");

export function isConfirmedDead(c) {
  if (c.status !== "dead" || (c.testCount ?? 0) < 3 || !c.history) return false;
  const passes = [...c.history].filter((result) => result === "1").length;
  return c.history.endsWith("00") || passes / c.history.length < 0.5;
}

export function emptyStore() {
  return { version: 1, channelsProgress: {}, configs: {} };
}

export function loadStore(stateDir) {
  const file = path.join(stateDir, "store.json");
  if (!existsSync(file)) return emptyStore();
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (!data || typeof data !== "object" || !data.configs) return emptyStore();
    data.channelsProgress ??= {};
    return data;
  } catch (e) {
    console.warn(`store.json unreadable (${e.message}) — starting fresh (backup kept aside)`);
    try {
      writeFileSync(`${file}.broken`, readFileSync(file));
    } catch { /* ignore */ }
    return emptyStore();
  }
}

export function saveStore(stateDir, store) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(path.join(stateDir, "store.json"), JSON.stringify(store, null, 1));
}

/**
 * Insert one raw link. Returns "added" | "seen" | null (invalid).
 * Existing configs get lastSeenAt bumped so they are not pruned.
 */
export function upsertLink(store, rawLink, { source = null, sourceUrl = null, now = Date.now() } = {}) {
  const parsed = parseLink(rawLink);
  if (!parsed) return null;
  const existing = store.configs[parsed.hash];
  if (existing) {
    existing.lastSeenAt = now;
    if (!existing.sourceChannel && source) existing.sourceChannel = source;
    if (!existing.sourceUrl && sourceUrl) existing.sourceUrl = sourceUrl;
    if (!existing.name && parsed.name) existing.name = parsed.name;
    return "seen";
  }
  store.configs[parsed.hash] = {
    ...parsed,
    sourceChannel: source,
    sourceUrl,
    status: "untested",
    latencyMs: null,
    score: 0,
    history: "",
    testCount: 0,
    passCount: 0,
    country: null,
    exitIp: null,
    firstSeenAt: now,
    lastSeenAt: now,
    lastTestedAt: null,
    lastOkAt: null,
  };
  return "added";
}

export function applyResult(store, hash, result, now = Date.now()) {
  const c = store.configs[hash];
  if (!c) return;
  c.history = (c.history + (result.ok ? "1" : "0")).slice(-HISTORY_MAX);
  c.testCount += 1;
  if (result.ok) {
    c.passCount += 1;
    c.latencyMs = result.latencyMs ?? c.latencyMs;
    c.lastOkAt = now;
    if (result.country) c.country = result.country;
    if (result.exitIp) c.exitIp = result.exitIp;
  }
  c.lastTestedAt = now;
  c.status = computeStatus(c.history);
  c.score = computeScore(c.history, c.latencyMs);
}

const DAY = 86_400_000;

/** Which configs to test in this run: untested first, then stale healthy, then due dead. */
export function selectQueue(store, limit, now = Date.now()) {
  const all = Object.values(store.configs);
  const untested = all.filter((c) => c.status === "untested").sort((a, b) => b.firstSeenAt - a.firstSeenAt);
  const healthy = all
    .filter((c) => c.status === "stable" || c.status === "unstable")
    .sort((a, b) => (a.lastTestedAt ?? 0) - (b.lastTestedAt ?? 0));
  const deadDue = all
    .filter((c) => c.status === "dead" && (
      c.lastTestedAt == null ||
      (c.passCount > 0 && now - c.lastTestedAt > DAY) ||
      (c.passCount === 0 && now - c.lastTestedAt > 7 * DAY)
    ))
    .sort((a, b) => (a.lastTestedAt ?? 0) - (b.lastTestedAt ?? 0));
  return [...untested, ...healthy, ...deadDue].slice(0, limit);
}

/** Drop long-gone configs so the store (and subscription) stays lean forever. */
export function prune(store, now = Date.now()) {
  let removed = 0;
  for (const [hash, c] of Object.entries(store.configs)) {
    const forgotten = now - (c.lastSeenAt ?? c.firstSeenAt) > 14 * DAY;
    const staleTest = c.lastTestedAt && now - c.lastTestedAt > 14 * DAY;
    if (c.status === "dead" && forgotten && staleTest) {
      delete store.configs[hash];
      removed++;
    }
  }
  // Hard cap: if a source floods us, keep the highest-scoring configs.
  const list = Object.values(store.configs);
  if (list.length > MAX_CONFIGS) {
    const worst = list.sort((a, b) => a.score - b.score || a.firstSeenAt - b.firstSeenAt).slice(0, list.length - MAX_CONFIGS);
    for (const c of worst) {
      delete store.configs[c.hash];
      removed++;
    }
  }
  return removed;
}

export function sortedConfigs(store) {
  return Object.values(store.configs).sort((a, b) => b.score - a.score || a.firstSeenAt - b.firstSeenAt);
}

/** Display name embedded in subscription remarks: ★ 123ms VLESS NL original-name */
export function labelFor(c, { rename = true } = {}) {
  if (!rename) return c.link;
  const mark = c.status === "stable" ? "★" : c.status === "unstable" ? "☆" : "·";
  const lat = c.latencyMs ? `${c.latencyMs}ms` : "--";
  const label = `${mark} ${lat} ${c.protocol.toUpperCase()} ${c.country ? `${c.country} ` : ""}${c.name || c.host}`;
  return renameLink(c.link, label.slice(0, 70));
}

/** Build publishable feeds from the store. */
export function buildFeeds(store, now = Date.now()) {
  const all = sortedConfigs(store);
  const visible = all.filter((c) => !isConfirmedDead(c));
  const healthy = visible.filter(isHealthy);
  const mixLines = healthy.map((c) => labelFor(c));
  const mix = mixLines.join("\n");
  const counts = {
    total: visible.length,
    stable: 0,
    unstable: 0,
    dead: 0,
    untested: 0,
    healthy: healthy.length,
    confirmedDead: all.length - visible.length,
  };
  for (const c of visible) counts[c.status] = (counts[c.status] ?? 0) + 1;

  const dataJson = {
    generatedAt: now,
    counts,
    lastTestedAt: all.reduce((m, c) => Math.max(m, c.lastTestedAt ?? 0), 0) || null,
    configs: healthy.map((c) => ({
      hash: c.hash, link: c.link, protocol: c.protocol, name: c.name, host: c.host, port: c.port,
      network: c.network, security: c.security, sourceChannel: c.sourceChannel, sourceUrl: c.sourceUrl,
      status: c.status, latencyMs: c.latencyMs, score: c.score, history: c.history,
      ...(c.operatorTests ? { operatorTests: c.operatorTests } : {}),
      country: c.country, firstSeenAt: c.firstSeenAt, lastSeenAt: c.lastSeenAt, lastTestedAt: c.lastTestedAt, lastOkAt: c.lastOkAt,
    })),
    // Dashboard "All" view also wants the not-yet-healthy rows (slim):
    others: visible.filter((c) => !isHealthy(c)).map((c) => ({
      hash: c.hash, link: c.link, protocol: c.protocol, name: c.name, host: c.host, port: c.port,
      network: c.network, security: c.security, sourceChannel: c.sourceChannel, sourceUrl: c.sourceUrl,
      status: c.status, latencyMs: c.latencyMs, score: c.score, history: c.history,
      ...(c.operatorTests ? { operatorTests: c.operatorTests } : {}),
      country: c.country, firstSeenAt: c.firstSeenAt, lastSeenAt: c.lastSeenAt, lastTestedAt: c.lastTestedAt, lastOkAt: c.lastOkAt,
    })),
  };
  return { mix, base64: b64encode(mix), dataJson, counts };
}

function categoryKey(status, protocol = null, country = null, source = null) {
  // Sanitize source into a safe filename token (strip non-alphanumeric).
  const sourceToken = source ? String(source).replace(/[^a-zA-Z0-9]/g, "").slice(0, 40) : null;
  return [
    status,
    ...(protocol ? [`protocol-${protocol}`] : []),
    ...(country ? [`country-${country}`] : []),
    ...(sourceToken ? [`source-${sourceToken}`] : []),
  ].join("-").toLowerCase().replace(/[^a-z0-9-]/g, "");
}

export function buildCategoryFeeds(configs) {
  const categories = new Map();
  const add = (key, matches) => {
    if (!matches.length) return;
    const mix = matches.map((config) => labelFor(config)).join("\n");
    categories.set(key, { mix, base64: b64encode(mix) });
  };
  const groups = {
    all: configs,
    healthy: configs.filter(isHealthy),
    stable: configs.filter((config) => config.status === "stable"),
    unstable: configs.filter((config) => config.status === "unstable"),
    dead: configs.filter((config) => config.status === "dead"),
    untested: configs.filter((config) => config.status === "untested"),
  };

  for (const [status, group] of Object.entries(groups)) {
    add(categoryKey(status), group);
    const protocols = [...new Set(group.map((config) => config.protocol))];
    const countries = [...new Set(group.map((config) => config.country?.toLowerCase()).filter(Boolean))];
    const sources = [...new Set(group.map((config) => config.sourceChannel).filter(Boolean))];
    for (const protocol of protocols) {
      const matching = group.filter((config) => config.protocol === protocol);
      add(categoryKey(status, protocol), matching);
    }
    for (const country of countries) {
      const matching = group.filter((config) => config.country?.toLowerCase() === country);
      add(categoryKey(status, null, country), matching);
    }
    for (const protocol of protocols) {
      for (const country of countries) {
        const matching = group.filter((config) =>
          config.protocol === protocol && config.country?.toLowerCase() === country,
        );
        add(categoryKey(status, protocol, country), matching);
      }
    }
    // Source-specific feeds (status + source, all protocols/countries).
    for (const source of sources) {
      const matching = group.filter((config) => config.sourceChannel === source);
      add(categoryKey(status, null, null, source), matching);
    }
  }
  return categories;
}

/** Write general and filter-specific feeds plus dashboard data into outDir. */
export function writePublishDir(store, outDir, now = Date.now()) {
  const { mix, base64, dataJson, counts } = buildFeeds(store, now);
  const subDir = path.join(outDir, "sub");
  mkdirSync(subDir, { recursive: true });
  writeFileSync(path.join(subDir, "mix.txt"), mix + (mix ? "\n" : ""));
  writeFileSync(path.join(subDir, "base64.txt"), base64 + "\n");
  const categoryDir = path.join(subDir, "category");
  mkdirSync(categoryDir, { recursive: true });
  for (const [key, feed] of buildCategoryFeeds([...dataJson.configs, ...dataJson.others])) {
    writeFileSync(path.join(categoryDir, `${key}.txt`), feed.mix + "\n");
    writeFileSync(path.join(categoryDir, `${key}.base64.txt`), feed.base64 + "\n");
  }
  writeFileSync(path.join(outDir, "data.json"), JSON.stringify(dataJson));
  writeFileSync(path.join(outDir, "meta.json"), JSON.stringify({ generatedAt: now, counts }, null, 2));
  return counts;
}
