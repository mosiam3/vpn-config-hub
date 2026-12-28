// Turn local Real-ping reports (table ping_reports) into per-operator results
// on the store configs.
//
// A report carries only a linkId: the sha256 hex of the share link with its
// "#name" part removed. The same rule runs here, so no raw link is stored or
// uploaded.
//
// Rules:
//   - Match against every config in the store, not only the published ones.
//   - A real ping (latency > 0) counts as a pass. A fail never becomes a pass.
//   - Each operator keeps its own history; global tests are not touched.
import { createHash } from "node:crypto";

export const HISTORY_MAX = 10;
export const KEEP_DAYS = 14;
const DAY = 86_400_000;

/** Public, non-secret id for a share link (same rule as site/api/report.js). */
export function linkIdFor(link) {
  return createHash("sha256").update(String(link).split("#")[0]).digest("hex");
}

/** Map linkId -> store hash for every config that has a link. */
export function linkIdMap(configs) {
  const map = new Map();
  for (const config of configs) {
    if (!config || !config.link || !config.hash) continue;
    const id = linkIdFor(config.link);
    if (!map.has(id)) map.set(id, config.hash);
  }
  return map;
}

/**
 * Pure step: reports + configs -> per-config operator results.
 * Returns { byHash, matched, matchedIds }: byHash is { hash: { operator: test } }.
 */
export function buildOperatorTests(rows, configs, { now = Date.now(), historyMax = HISTORY_MAX, keepDays = KEEP_DAYS } = {}) {
  const ids = linkIdMap(configs);
  const groups = new Map();
  const matchedIds = [];

  for (const row of rows) {
    const hash = ids.get(String(row.linkId || "").toLowerCase());
    if (!hash) continue;
    const at = row.measuredAt ? new Date(row.measuredAt).getTime() : NaN;
    if (!Number.isFinite(at) || now - at > keepDays * DAY) continue;
    if (row.id !== undefined && row.id !== null) matchedIds.push(row.id);
    const key = `${hash}\u0000${row.operator}`;
    if (!groups.has(key)) groups.set(key, { hash, operator: row.operator, rows: [] });
    const group = groups.get(key);
    group.rows.push({
      at,
      ok: row.ok === true && Number(row.latencyMs) > 0,
      latencyMs: Number.isFinite(Number(row.latencyMs)) ? Number(row.latencyMs) : null,
    });
  }

  const byHash = {};
  for (const { hash, operator, rows: list } of groups.values()) {
    list.sort((a, b) => a.at - b.at);
    const recent = list.slice(-historyMax);
    const passes = recent.filter((item) => item.ok).length;
    let latencyMs = null;
    for (let i = recent.length - 1; i >= 0; i--) {
      if (recent[i].ok) {
        latencyMs = Math.round(recent[i].latencyMs);
        break;
      }
    }
    byHash[hash] ??= {};
    byHash[hash][operator] = {
      history: recent.map((item) => (item.ok ? "1" : "0")).join(""),
      latencyMs,
      lastTestedAt: recent[recent.length - 1].at,
      samples: recent.length,
      passCount: passes,
    };
  }

  return { byHash, matched: Object.keys(byHash).length, matchedIds };
}

async function readReports(pool, keepDays) {
  const { rows } = await pool.query(
    `select id, link_id as "linkId", operator, ok, latency_ms as "latencyMs", measured_at as "measuredAt"
       from ping_reports
      where received_at > now() - ($1 || ' days')::interval
      order by measured_at asc`,
    [String(keepDays)],
  );
  return rows;
}

/**
 * Read the reports, write operatorTests onto the store configs, and flag the
 * used rows as matched. Never throws: a database problem must not stop a
 * collection run.
 */
export async function attachOperatorTests(store, { databaseUrl = process.env.DATABASE_URL, now = Date.now() } = {}) {
  const configs = Object.values(store.configs || {});
  if (!databaseUrl) return { skipped: "DATABASE_URL is not set", configs: configs.length };
  if (configs.length === 0) return { skipped: "store is empty", configs: 0 };

  let Pool;
  try {
    ({ Pool } = await import("pg"));
  } catch (error) {
    return { skipped: `pg is not installed (${error.message})`, configs: configs.length };
  }

  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const rows = await readReports(pool, KEEP_DAYS);
    const { byHash, matched, matchedIds } = buildOperatorTests(rows, configs, { now });

    for (const [hash, tests] of Object.entries(byHash)) {
      const config = store.configs[hash];
      if (config) config.operatorTests = { ...(config.operatorTests || {}), ...tests };
    }

    if (matchedIds.length > 0) {
      await pool.query("update ping_reports set matched = true where id = any($1::bigint[])", [matchedIds]);
    }
    await pool.query("delete from ping_reports where received_at < now() - interval '30 days'");

    return { reports: rows.length, matched, configs: configs.length };
  } catch (error) {
    return { error: error.message, configs: configs.length };
  } finally {
    await pool.end().catch(() => {});
  }
}
