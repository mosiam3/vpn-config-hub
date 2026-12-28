import assert from "node:assert/strict";
import test from "node:test";
import { buildOperatorTests, linkIdFor } from "../runner/operator-tests.mjs";

const NOW = 1_766_900_000_000;
const HOUR = 3_600_000;

const configs = [
  { hash: "h1", link: "vless://a@one.example:443?type=ws#Name%20One" },
  { hash: "h2", link: "vless://b@two.example:443?type=grpc#Name%20Two" },
];

const id = (link) => linkIdFor(link);
const report = (link, operator, ok, latencyMs, hoursAgo, extra = {}) => ({
  id: Math.round(hoursAgo * 1000) + (operator.length * 100) + (ok ? 0 : 1),
  linkId: id(link),
  operator,
  ok,
  latencyMs,
  measuredAt: new Date(NOW - hoursAgo * HOUR).toISOString(),
  ...extra,
});

test("linkId ignores the #name part, as the endpoint does", () => {
  assert.equal(id("vless://a@one.example:443?type=ws#Name%20One"), id("vless://a@one.example:443?type=ws#Other"));
  assert.notEqual(id("vless://a@one.example:443?type=ws#x"), id("vless://a@one.example:8443?type=ws#x"));
});

test("a real ping becomes a pass and a fail stays a fail", () => {
  const { byHash } = buildOperatorTests(
    [report(configs[0].link, "adsl", true, 90, 3), report(configs[0].link, "adsl", false, -1, 2)],
    configs,
    { now: NOW },
  );
  assert.equal(byHash.h1.adsl.history, "10");
  assert.equal(byHash.h1.adsl.latencyMs, 90);
  assert.equal(byHash.h1.adsl.samples, 2);
  assert.equal(byHash.h1.adsl.passCount, 1);
});

test("an ok report with no latency is not a pass", () => {
  const { byHash } = buildOperatorTests([report(configs[0].link, "irancell", true, null, 1)], configs, { now: NOW });
  assert.equal(byHash.h1.irancell.history, "0");
  assert.equal(byHash.h1.irancell.latencyMs, null);
});

test("each operator keeps its own history", () => {
  const { byHash } = buildOperatorTests(
    [
      report(configs[0].link, "adsl", true, 50, 5),
      report(configs[0].link, "irancell", false, -1, 4),
      report(configs[0].link, "hamrah-aval", true, 300, 3),
    ],
    configs,
    { now: NOW },
  );
  assert.equal(byHash.h1.adsl.history, "1");
  assert.equal(byHash.h1.irancell.history, "0");
  assert.equal(byHash.h1["hamrah-aval"].history, "1");
});

test("history keeps only the newest reports and counts them in time order", () => {
  const rows = Array.from({ length: 12 }, (_, i) =>
    report(configs[1].link, "adsl", i % 3 !== 0, 100 + i, 12 - i));
  const { byHash } = buildOperatorTests(rows, configs, { now: NOW });
  const test1 = byHash.h2.adsl;
  assert.equal(test1.history.length, 10);
  assert.equal(test1.samples, 10);
  assert.equal(test1.history[9], "1"); // last report (i = 11) is a pass
});

test("a report for a config the store does not know is not matched", () => {
  const { byHash, matched } = buildOperatorTests(
    [report("vless://zzz@unknown.example:443#x", "adsl", true, 40, 1)],
    configs,
    { now: NOW },
  );
  assert.deepEqual(byHash, {});
  assert.equal(matched, 0);
});

test("a report older than the keep window is ignored", () => {
  const { byHash } = buildOperatorTests([report(configs[0].link, "adsl", true, 40, 24 * 20)], configs, { now: NOW });
  assert.deepEqual(byHash, {});
});

test("query ids of used reports are returned for the matched flag", () => {
  const row = report(configs[0].link, "adsl", true, 40, 1);
  const { matchedIds } = buildOperatorTests([row], configs, { now: NOW });
  assert.deepEqual(matchedIds, [row.id]);
});

test("attachOperatorTests skips cleanly without a database", async () => {
  const { attachOperatorTests } = await import("../runner/operator-tests.mjs");
  const store = { configs: { h1: { ...configs[0], operatorTests: { adsl: { history: "1" } } } } };
  const out = await attachOperatorTests(store, { databaseUrl: "" });
  assert.match(out.skipped, /DATABASE_URL/);
  assert.equal(store.configs.h1.operatorTests.adsl.history, "1");
});
