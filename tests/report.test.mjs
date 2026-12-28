import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import report from "../site/api/report.js";

const { normalizeReport, linkIdFor, checkRateLimit, saveRows, MAX_RESULTS } = report;

const id = (n) => createHash("sha256").update(`link-${n}`).digest("hex");

test("report accepts a valid operator batch", () => {
  const out = normalizeReport({
    operator: "irancell",
    group: "my group",
    client: "v2rayN-custom/7.25.6.2",
    results: [
      { linkId: id(1), ok: true, latencyMs: 120 },
      { linkId: id(2), ok: false, latencyMs: -1 },
    ],
  });
  assert.equal(out.error, undefined);
  assert.equal(out.rows.length, 2);
  assert.equal(out.rows[0].latencyMs, 120);
  assert.equal(out.rows[1].ok, false);
  assert.equal(out.rows[1].latencyMs, null);
  assert.equal(out.rows[0].operator, "irancell");
});

test("report rejects an unknown operator", () => {
  const out = normalizeReport({ operator: "global", results: [{ linkId: id(1), ok: true, latencyMs: 90 }] });
  assert.equal(out.error, "operator must be adsl, irancell or hamrah-aval");
});

test("report rejects a link that is not 64 hex characters", () => {
  const out = normalizeReport({ operator: "adsl", results: [{ linkId: "abc", ok: true, latencyMs: 90 }] });
  assert.equal(out.error, "linkId must be 64 hex characters");
});

test("report rejects an ok result without a real latency", () => {
  const out = normalizeReport({ operator: "adsl", results: [{ linkId: id(1), ok: true, latencyMs: -1 }] });
  assert.match(out.error, /latencyMs between 1 and 60000/);
});

test("report treats a ping without ok as ok only when latency is positive", () => {
  const out = normalizeReport({
    operator: "hamrah-aval",
    results: [{ linkId: id(1), latencyMs: 55 }, { linkId: id(2), latencyMs: -1 }],
  });
  assert.equal(out.rows[0].ok, true);
  assert.equal(out.rows[1].ok, false);
});

test("report drops duplicate ids in one request and keeps the count", () => {
  const out = normalizeReport({
    operator: "adsl",
    results: [{ linkId: id(1), latencyMs: 10 }, { linkId: id(1), latencyMs: 20 }],
  });
  assert.equal(out.rows.length, 1);
  assert.equal(out.skipped, 1);
});

test("report rejects an oversized batch", () => {
  const results = Array.from({ length: MAX_RESULTS + 1 }, (_, i) => ({ linkId: id(i), latencyMs: 10 }));
  assert.match(normalizeReport({ operator: "adsl", results }).error, /limited to 300/);
});

test("report rejects an empty body", () => {
  assert.equal(normalizeReport(null).error, "body must be a JSON object");
  assert.equal(normalizeReport({ operator: "adsl", results: [] }).error, "results must be a non-empty array");
});

test("report keeps a measured time that is close to now and drops an old one", () => {
  const now = 1_766_900_000_000;
  const fresh = normalizeReport({ operator: "adsl", measuredAt: now - 60_000, results: [{ linkId: id(1), latencyMs: 5 }] }, now);
  assert.equal(fresh.rows[0].measuredAt.getTime(), now - 60_000);
  const old = normalizeReport({ operator: "adsl", measuredAt: now - 40 * 86_400_000, results: [{ linkId: id(1), latencyMs: 5 }] }, now);
  assert.equal(old.rows[0].measuredAt.getTime(), now);
});

test("linkId ignores the #name part of a link", () => {
  const link = "vless://uuid@example.com:443?type=ws#My%20Config";
  assert.equal(linkIdFor(link), linkIdFor("vless://uuid@example.com:443?type=ws#Other%20Name"));
  assert.notEqual(linkIdFor(link), linkIdFor("vless://uuid@example.com:443?type=grpc#My%20Config"));
});

test("rate limit counts earlier results from the same sender", async () => {
  const calls = [];
  const query = async (text, params) => {
    calls.push({ text, params });
    return { rows: [{ n: 230 }] };
  };
  const out = await checkRateLimit(query, "ip1", 20);
  assert.equal(out.exceeded, true);
  assert.match(calls[0].text, /interval '1 minute'/);
});

test("saveRows inserts every row with a parameterized query", async () => {
  let seen = null;
  const query = async (text, params) => {
    seen = { text, params };
    return { rows: [] };
  };
  const rows = normalizeReport({
    operator: "irancell",
    client: "v2rayN-custom/7.25.6.2",
    group: "g",
    results: [{ linkId: id(1), latencyMs: 100 }, { linkId: id(2), latencyMs: -1 }],
  }).rows;
  const saved = await saveRows(query, rows, "ip1");
  assert.equal(saved, 2);
  assert.match(seen.text, /insert into ping_reports/);
  assert.equal(seen.params.length, 18);
  assert.equal(seen.params[0], rows[0].linkId);
  assert.equal(seen.params[3], 100);
  assert.equal(seen.params[5], "ip1");
  assert.equal(seen.params[6], null); // sender_hash is null when no senderId
  assert.equal(seen.params[12], null); // row1 latencyMs
});
