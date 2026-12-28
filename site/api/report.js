"use strict";

// Receive address for local Real-ping results from the custom v2rayN (Windows).
//
// POST /api/report  with JSON:
//   {
//     "client": "v2rayN-custom/7.25.6.2",        // optional, max 40 chars
//     "group": "My free configs",                 // optional, max 80 chars
//     "operator": "irancell",                     // adsl | irancell | hamrah-aval
//     "measuredAt": 1766900000000,                // optional, epoch ms
//     "results": [                                 // max 300, at least 1
//       { "linkId": "<64 hex>", "ok": true, "latencyMs": 123 },
//       { "linkId": "<64 hex>", "ok": false }
//     ]
//   }
//
// linkId = sha256 hex of the share link with its "#name" part removed.
// Both sides compute it from the same link string, so no raw link is uploaded.
//
// The app never sends a config itself, only this id plus the test result.
// Results land in table ping_reports and stay out of the public feed until the
// aggregation job reads them and writes operatorTests.

const { createHash } = require("node:crypto");

const OPERATORS = new Set(["adsl", "irancell", "hamrah-aval"]);
const MAX_RESULTS = 300;
const MAX_LATENCY_MS = 60_000;
const MAX_RESULTS_PER_MINUTE = 240;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

/** Public, non-secret id for a share link. */
function linkIdFor(link) {
  return sha256(String(link).split("#")[0]);
}

/**
 * Check one request body and turn it into rows.
 * Pure: no database, no clock of its own.
 */
function normalizeReport(body, now = Date.now()) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "body must be a JSON object" };
  }
  const operator = String(body.operator || "").toLowerCase();
  if (!OPERATORS.has(operator)) {
    return { error: "operator must be adsl, irancell or hamrah-aval" };
  }
  if (!Array.isArray(body.results) || body.results.length === 0) {
    return { error: "results must be a non-empty array" };
  }
  if (body.results.length > MAX_RESULTS) {
    return { error: `results is limited to ${MAX_RESULTS} items` };
  }

  const client = body.client ? String(body.client).slice(0, 40) : null;
  const group = body.group ? String(body.group).slice(0, 80) : null;

  const sentAt = Number(body.measuredAt);
  const week = 7 * 24 * 60 * 60 * 1000;
  const measuredAt = Number.isFinite(sentAt) && Math.abs(now - sentAt) <= week
    ? new Date(sentAt)
    : new Date(now);

  const seen = new Set();
  const rows = [];
  let skipped = 0;

  for (const item of body.results) {
    if (!item || typeof item !== "object") return { error: "each result must be an object" };
    const linkId = String(item.linkId || "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(linkId)) return { error: "linkId must be 64 hex characters" };
    if (seen.has(linkId)) {
      skipped += 1;
      continue;
    }
    seen.add(linkId);

    const latency = item.latencyMs === null || item.latencyMs === undefined
      ? null
      : Number(item.latencyMs);
    const hasLatency = Number.isFinite(latency) && latency > 0;
    const ok = typeof item.ok === "boolean" ? item.ok : hasLatency;

    if (ok && !(hasLatency && latency <= MAX_LATENCY_MS)) {
      return { error: `an ok result needs latencyMs between 1 and ${MAX_LATENCY_MS}` };
    }

    rows.push({
      linkId,
      operator,
      ok,
      latencyMs: ok ? Math.round(latency) : null,
      measuredAt,
      client,
      group,
    });
  }

  if (rows.length === 0) return { error: "no usable results" };
  return { rows, skipped };
}

/** Throws when the sender is over the per-minute cap. */
async function checkRateLimit(query, ipHash, incoming) {
  const { rows } = await query(
    "select count(*)::int as n from ping_reports where ip_hash = $1 and received_at > now() - interval '1 minute'",
    [ipHash],
  );
  const used = rows[0]?.n ?? 0;
  if (used + incoming > MAX_RESULTS_PER_MINUTE) {
    return { exceeded: true, used };
  }
  return { exceeded: false, used };
}

async function saveRows(query, rows, ipHash) {
  const params = [];
  const values = rows.map((row) => {
    const base = params.length;
    params.push(row.linkId, row.operator, row.ok, row.latencyMs, row.measuredAt, ipHash, row.client, row.group);
    return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8})`;
  });
  await query(
    `insert into ping_reports (link_id, operator, ok, latency_ms, measured_at, ip_hash, client, group_title)
     values ${values.join(",")}`,
    params,
  );
  return rows.length;
}

const SCHEMA = `
create table if not exists ping_reports (
  id bigserial primary key,
  link_id text not null,
  operator text not null check (operator in ('adsl','irancell','hamrah-aval')),
  ok boolean not null,
  latency_ms integer,
  measured_at timestamptz not null,
  received_at timestamptz not null default now(),
  ip_hash text not null,
  client text,
  group_title text,
  matched boolean,
  constraint ok_needs_latency check ((ok = false) or (latency_ms is not null and latency_ms > 0))
);
create index if not exists ping_reports_lookup on ping_reports (operator, link_id, measured_at desc);
create index if not exists ping_reports_ip on ping_reports (ip_hash, received_at desc);
create index if not exists ping_reports_unmatched on ping_reports (matched) where matched is null;
`;

let poolPromise = null;
let schemaReady = null;

async function getQuery() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  if (!poolPromise) {
    const { Pool } = require("pg");
    poolPromise = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  }
  const pool = await poolPromise;
  const query = (text, params) => pool.query(text, params);
  if (!schemaReady) schemaReady = query(SCHEMA);
  await schemaReady;
  return query;
}

function ipHashOf(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = forwarded || req.socket?.remoteAddress || "unknown";
  return sha256(`report|${ip}|${process.env.REPORT_SALT || ""}`).slice(0, 32);
}

function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body) {
    try {
      return JSON.parse(req.body);
    } catch {
      return null;
    }
  }
  return null;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method === "GET") return res.status(200).json({ ok: true, service: "ping report intake" });
  if (req.method !== "POST") return res.status(405).json({ error: "use POST" });

  const body = readBody(req);
  const parsed = normalizeReport(body, Date.now());
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  let query;
  try {
    query = await getQuery();
  } catch (error) {
    return res.status(503).json({ error: "storage not ready", detail: error.message });
  }

  try {
    const ipHash = ipHashOf(req);
    const limit = await checkRateLimit(query, ipHash, parsed.rows.length);
    if (limit.exceeded) {
      res.setHeader("Retry-After", "60");
      return res.status(429).json({ error: "too many results in one minute", used: limit.used });
    }
    const saved = await saveRows(query, parsed.rows, ipHash);
    return res.status(202).json({ ok: true, saved, skipped: parsed.skipped });
  } catch (error) {
    return res.status(500).json({ error: "could not save results", detail: error.message });
  }
};

module.exports.normalizeReport = normalizeReport;
module.exports.linkIdFor = linkIdFor;
module.exports.checkRateLimit = checkRateLimit;
module.exports.saveRows = saveRows;
module.exports.SCHEMA = SCHEMA;
module.exports.MAX_RESULTS = MAX_RESULTS;
module.exports.MAX_RESULTS_PER_MINUTE = MAX_RESULTS_PER_MINUTE;
