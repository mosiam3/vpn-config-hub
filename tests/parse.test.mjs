import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { extractLinks, parseLink, renameLink, b64encode, b64decode } from "../runner/parse.mjs";
import { buildOutbound } from "../runner/xray-config.mjs";
import subscriptionHandler from "../site/api/subscription.js";
import {
  computeStatus, computeScore, upsertLink, emptyStore, buildFeeds, buildCategoryFeeds, isConfirmedDead, prune, MAX_CONFIGS, writePublishDir,
} from "../runner/store.mjs";

const UUID = "11111111-2222-3333-4444-555555555555";

test("extractLinks pulls links out of messy text and trims trailing punctuation", () => {
  const text = `check this: vless://${UUID}@example.org:443?security=tls#Node%20One). and ss://abc@x.org:8388#two, done`;
  const links = extractLinks(text);
  assert.equal(links.length, 2);
  assert.ok(links[0].endsWith("#Node%20One"));
});

test("vless parses and dedupes regardless of remark", () => {
  const a = parseLink(`vless://${UUID}@node.example.org:443?security=tls&type=ws&path=%2F#Alpha`);
  const b = parseLink(`vless://${UUID}@node.example.org:443?security=tls&type=ws&path=%2F#Different%20Name`);
  assert.ok(a && b);
  assert.equal(a.protocol, "vless");
  assert.equal(a.name, "Alpha");
  assert.equal(a.hash, b.hash);
});

test("trojan parses with tls default", () => {
  const p = parseLink(`trojan://secretpass@node.example.org:443#T`);
  assert.equal(p.protocol, "trojan");
  assert.equal(p.security, "tls");
});

test("vmess parses base64 JSON and rename round-trips", () => {
  const json = { v: "2", ps: "VM Node", add: "node.example.org", port: "443", id: UUID, aid: "0", net: "ws", type: "none", host: "cdn.example.org", path: "/", tls: "tls" };
  const link = `vmess://${b64encode(JSON.stringify(json))}`;
  const p = parseLink(link);
  assert.equal(p.protocol, "vmess");
  assert.equal(p.name, "VM Node");
  const renamed = renameLink(link, "★ 42ms VMESS");
  const back = JSON.parse(b64decode(renamed.slice("vmess://".length)));
  assert.equal(back.ps, "★ 42ms VMESS");
});

test("shadowsocks parses userinfo form", () => {
  const p = parseLink(`ss://${b64encode("aes-256-gcm:hunter2")}@node.example.org:8388#SS%20Node`);
  assert.equal(p.protocol, "ss");
  assert.equal(p.port, 8388);
  assert.equal(p.name, "SS Node");
});

test("bogus / private / example hosts are rejected", () => {
  assert.equal(parseLink(`vless://${UUID}@127.0.0.1:443#x`), null);
  assert.equal(parseLink(`vless://${UUID}@192.168.1.5:443#x`), null);
  assert.equal(parseLink(`vless://${UUID}@example.com:443#x`), null);
  assert.equal(parseLink("not a link"), null);
});

test("renameLink for url-style links replaces fragment", () => {
  const link = `vless://${UUID}@node.example.org:443?security=tls#Old`;
  const out = renameLink(link, "☆ 900ms VLESS NL");
  assert.ok(out.includes("#%E2%98%86%20900ms%20VLESS%20NL"));
  assert.ok(out.startsWith(`vless://${UUID}@node.example.org:443`));
});

test("buildOutbound produces an outbound for every protocol", () => {
  const vmess = `vmess://${b64encode(JSON.stringify({ v: "2", ps: "n", add: "node.example.org", port: "443", id: UUID, aid: "0", net: "tcp", tls: "tls" }))}`;
  for (const link of [
    `vless://${UUID}@node.example.org:443?security=tls&type=tcp`,
    `vless://${UUID}@node.example.org:443?security=reality&pbk=abc&sid=01&type=tcp&flow=xtls-rprx-vision`,
    vmess,
    `trojan://pw@node.example.org:443?security=tls`,
    `ss://${b64encode("aes-256-gcm:pw")}@node.example.org:8388`,
  ]) {
    const ob = buildOutbound(link);
    assert.ok(ob.protocol && ob.settings, `${ob.protocol} missing fields`);
    if (ob.protocol !== "shadowsocks") assert.ok(ob.streamSettings, `${ob.protocol} missing streamSettings`);
  }
});

test("status rules", () => {
  assert.equal(computeStatus(""), "untested");
  assert.equal(computeStatus("1"), "unstable");
  assert.equal(computeStatus("111"), "stable");
  assert.equal(computeStatus("1111"), "stable");
  assert.equal(computeStatus("11011"), "stable"); // 4/5 = 80% pass rate, last ok
});

test("status rules 2", () => {
  assert.equal(computeStatus("0"), "dead");
  assert.equal(computeStatus("1100"), "dead"); // ends with 00
  assert.equal(computeStatus("1110"), "unstable"); // flaky but rate ok
  assert.equal(computeStatus("10000"), "dead"); // rate < 0.5
});

test("confirmed dead configs are excluded from published dashboard data", () => {
  const dead = { status: "dead", history: "000", testCount: 3 };
  const inconclusive = { status: "dead", history: "0", testCount: 1 };
  assert.equal(isConfirmedDead(dead), true);
  assert.equal(isConfirmedDead(inconclusive), false);

  const store = emptyStore();
  upsertLink(store, `vless://${UUID}@node.example.org:443?security=tls`, { now: 1 });
  const config = Object.values(store.configs)[0];
  Object.assign(config, dead, { link: `vless://${UUID}@node.example.org:443?security=tls` });
  const { dataJson, counts } = buildFeeds(store, 2);
  assert.equal(dataJson.others.length, 0);
  assert.equal(counts.confirmedDead, 1);
  assert.equal(counts.total, 0);
});

test("category feeds include selected statuses and protocol/country intersections", () => {
  const store = emptyStore();
  const vless = `vless://${UUID}@node.example.org:443?security=tls`;
  upsertLink(store, vless, { now: 1 });
  const stable = Object.values(store.configs)[0];
  Object.assign(stable, {
    status: "stable", history: "111", testCount: 3, country: "DE",
    operatorTests: { irancell: { history: "101", latencyMs: 275, lastTestedAt: 4 } },
  });
  upsertLink(store, `trojan://pw@dead.example.org:443?security=tls`, { now: 2 });
  const dead = Object.values(store.configs)[1];
  Object.assign(dead, { status: "dead", history: "00", testCount: 2, country: "NL" });
  upsertLink(store, `ss://${b64encode("aes-256-gcm:pw")}@new.example.org:8388`, { now: 3 });
  const untested = Object.values(store.configs)[2];
  Object.assign(untested, { status: "untested", history: "", testCount: 0, country: "DE" });

  const { dataJson } = buildFeeds(store, 4);
  assert.deepEqual(dataJson.configs[0].operatorTests, { irancell: { history: "101", latencyMs: 275, lastTestedAt: 4 } });
  const categories = buildCategoryFeeds([stable, dead, untested]);
  assert.ok(categories.has("healthy-protocol-vless-country-de"));
  assert.ok(categories.has("stable-protocol-vless"));
  assert.ok(categories.has("dead-country-nl"));
  assert.ok(categories.has("untested-protocol-ss"));
  assert.equal(categories.get("healthy-protocol-vless-country-de").mix.includes(vless), true);
  assert.equal(categories.get("all").mix.split("\n").length, 3);

  const outDir = mkdtempSync(path.join(os.tmpdir(), "vpn-feed-test-"));
  try {
    writePublishDir(store, outDir, 4);
    for (const name of ["dead.base64.txt", "untested.base64.txt", "all.base64.txt"]) {
      assert.ok(readFileSync(path.join(outDir, "sub/category", name), "utf8").trim(), `${name} should be published`);
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("dynamic subscription applies status, protocol, country, and search filters", async () => {
  const originalFetch = globalThis.fetch;
  const expected = [
    "vless://healthy-de-fast#Frankfurt backup",
    "vless://healthy-de#Frankfurt",
  ].join("\n");
  globalThis.fetch = async () => new Response(JSON.stringify({
    configs: [
      { link: "vless://healthy-de#Frankfurt", status: "stable", history: "111", protocol: "vless", country: "DE", name: "Frankfurt", host: "de.example", sourceChannel: "@source", latencyMs: 140 },
      { link: "vless://healthy-de-fast#Frankfurt backup", status: "stable", history: "111", protocol: "vless", country: "DE", name: "Frankfurt backup", host: "de2.example", latencyMs: 100 },
      { link: "vless://healthy-nl", status: "stable", history: "111", protocol: "vless", country: "NL", name: "Amsterdam", host: "nl.example" },
    ],
    others: [
      { link: "vless://dead-de", status: "dead", history: "00", protocol: "vless", country: "DE", name: "Frankfurt dead", host: "dead.example" },
    ],
  }));
  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(body) { this.body = body; },
  };
  try {
    await subscriptionHandler({
      method: "GET",
      url: "/api/subscription?status=healthy&protocol=vless&country=de&sort=latency&q=frankfurt",
    }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(Buffer.from(response.body.trim(), "base64").toString(), expected);
    assert.equal(response.headers["Content-Type"], "text/plain; charset=utf-8");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rolling age filters use last-seen timestamps and support hours, days, and weeks", () => {
  const { filterConfigs } = subscriptionHandler;
  const now = 10_000_000_000;
  const data = {
    configs: [
      { link: "vless://hour-boundary", lastSeenAt: now - 60 * 60 * 1000 },
      { link: "vless://old-hour", lastSeenAt: now - 60 * 60 * 1000 - 1 },
      { link: "vless://day-boundary", lastSeenAt: now - 2 * 24 * 60 * 60 * 1000 },
      { link: "vless://old-day", lastSeenAt: now - 2 * 24 * 60 * 60 * 1000 - 1 },
      { link: "vless://week-boundary", lastSeenAt: now - 2 * 7 * 24 * 60 * 60 * 1000 },
      { link: "vless://old-week", lastSeenAt: now - 2 * 7 * 24 * 60 * 60 * 1000 - 1 },
    ],
    others: [{ link: "vless://missing-date" }],
  };

  assert.deepEqual(filterConfigs(data, { age: "1h", now }).map(({ link }) => link), [
    "vless://hour-boundary",
  ]);
  assert.deepEqual(filterConfigs(data, { age: "2d", now }).map(({ link }) => link), [
    "vless://hour-boundary",
    "vless://old-hour",
    "vless://day-boundary",
  ]);
  assert.deepEqual(filterConfigs(data, { age: "2w", now }).map(({ link }) => link), [
    "vless://hour-boundary",
    "vless://old-hour",
    "vless://day-boundary",
    "vless://old-day",
    "vless://week-boundary",
  ]);
  assert.equal(filterConfigs(data, { now }).length, 7, "All keeps configs without timestamps");
});

test("dynamic subscription applies rolling age filters and does not cache them", async () => {
  const originalFetch = globalThis.fetch;
  const now = Date.now();
  globalThis.fetch = async () => new Response(JSON.stringify({
    configs: [
      { link: "vless://recent", lastSeenAt: now - 30 * 60 * 1000 },
      { link: "vless://expired", lastSeenAt: now - 25 * 60 * 60 * 1000 },
    ],
    others: [],
  }));
  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(body) { this.body = body; },
  };
  try {
    await subscriptionHandler({ method: "GET", url: "/api/subscription?status=all&age=24h" }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(Buffer.from(response.body.trim(), "base64").toString(), "vless://recent");
    assert.equal(response.headers["Cache-Control"], "no-store");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("dynamic subscription rejects invalid rolling age windows", async () => {
  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(body) { this.body = body; },
  };
  await subscriptionHandler({ method: "GET", url: "/api/subscription?age=0d" }, response);
  assert.equal(response.statusCode, 400);
});

test("dynamic subscription includes any selected status", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    configs: [
      { link: "vless://stable", status: "stable", history: "111", protocol: "vless", name: "Stable" },
      { link: "vless://unstable", status: "unstable", history: "101", protocol: "vless", name: "Unstable" },
    ],
    others: [
      { link: "vless://dead", status: "dead", history: "00", protocol: "vless", name: "Dead" },
      { link: "vless://untested", status: "untested", history: "", protocol: "vless", name: "Untested" },
    ],
  }));
  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(body) { this.body = body; },
  };
  try {
    await subscriptionHandler({ method: "GET", url: "/api/subscription?status=stable,dead" }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(
      Buffer.from(response.body.trim(), "base64").toString().split("\n"),
      ["vless://stable", "vless://dead"],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("dynamic subscription rejects combining all with another status", async () => {
  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(body) { this.body = body; },
  };
  await subscriptionHandler({ method: "GET", url: "/api/subscription?status=all,dead" }, response);
  assert.equal(response.statusCode, 400);
});

test("operator subscription reclassifies every config from that operator's own test history", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    configs: [
      {
        link: "vless://node-one", status: "stable", history: "111", protocol: "vless",
        country: "DE", name: "Node One", score: 900, latencyMs: 140,
        operatorTests: { irancell: { history: "111", latencyMs: 240, lastTestedAt: 3 } },
      },
    ],
    others: [
      {
        link: "vless://node-two", status: "dead", history: "000", protocol: "vless",
        country: "NL", name: "Node Two",
        operatorTests: { irancell: { history: "00", latencyMs: null, lastTestedAt: 2 } },
      },
      { link: "vless://node-three", status: "untested", history: "", protocol: "vless", name: "Node Three" },
    ],
  }));
  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(body) { this.body = body; },
  };
  try {
    await subscriptionHandler({
      method: "GET",
      url: "/api/subscription?operator=irancell&status=all&sort=latency",
    }, response);
    assert.equal(response.statusCode, 200);
    const operatorLinks = Buffer.from(response.body.trim(), "base64").toString().split("\n");
    assert.equal(operatorLinks.length, 3, "all configs remain in the operator's All category");
    assert.equal(decodeURIComponent(operatorLinks[0].split("#")[1]), "★ 240ms VLESS DE Node One");
    assert.equal(decodeURIComponent(operatorLinks[1].split("#")[1]), "· -- VLESS NL Node Two");

    const healthyResponse = { ...response, headers: {}, setHeader: response.setHeader, end: response.end };
    await subscriptionHandler({
      method: "GET",
      url: "/api/subscription?operator=irancell&status=healthy",
    }, healthyResponse);
    const healthyLinks = Buffer.from(healthyResponse.body.trim(), "base64").toString().split("\n");
    assert.equal(healthyLinks.length, 1);
    assert.equal(decodeURIComponent(healthyLinks[0].split("#")[1]), "★ 240ms VLESS DE Node One");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("score prefers proven-fast over flaky-slow", () => {
  const fast = computeScore("11111", 120);
  const slow = computeScore("11111", 2500);
  const flaky = computeScore("10101", 200);
  assert.ok(fast > slow && slow > flaky);
});

test("prune retains up to the configured config-store cap, preferring higher scores", () => {
  const store = emptyStore();
  store.configs = Object.fromEntries(Array.from({ length: MAX_CONFIGS + 1 }, (_, score) => [
    String(score),
    { hash: String(score), score, firstSeenAt: score, status: "untested", lastSeenAt: 1 },
  ]));

  assert.equal(prune(store, 2), 1);
  assert.equal(Object.keys(store.configs).length, MAX_CONFIGS);
  assert.equal(store.configs["0"], undefined);
  assert.ok(store.configs[String(MAX_CONFIGS)]);
});

test("parseMessages extracts t.me/s preview posts", async () => {
  const { parseMessages } = await import("../runner/collect-public.mjs");
  const html = `<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="mychan/42">
    <div class="tgme_widget_message_text js-message_text" dir="auto">new node: vless://${UUID}@node.example.org:443?security=tls#Hi<br>second line</div></div></div>
    <div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="otherchan/9">
    <div class="tgme_widget_message_text">should be skipped</div></div></div>`;
  const msgs = parseMessages(html, "mychan");
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].id, 42);
  assert.ok(msgs[0].text.includes("vless://"));
  assert.ok(msgs[0].text.includes("second line"));
});

test("source collector extracts plain and base64-encoded share links", async () => {
  const { extractSourceLinks } = await import("../runner/collect-sources.mjs");
  const link = `vless://${UUID}@node.example.org:443?security=tls`;
  assert.deepEqual(extractSourceLinks(`${link}\n`), [link]);
  assert.deepEqual(extractSourceLinks(b64encode(link)), [link]);
  assert.deepEqual(extractSourceLinks("README without links"), []);
});

test("source collector upserts fetched links and reports source failures", async () => {
  const { collectSources } = await import("../runner/collect-sources.mjs");
  const store = emptyStore();
  const link = `vless://${UUID}@node.example.org:443?security=tls`;
  const fakeFetch = async (url) => {
    if (url.endsWith("/missing.txt")) return new Response("not found", { status: 404 });
    return new Response(link, { status: 200 });
  };
  const result = await collectSources(store, [
    { url: "https://feed.example.org/configs.txt", name: "test source" },
    { url: "https://feed.example.org/missing.txt", name: "missing source" },
  ], 1000, fakeFetch);
  assert.deepEqual(result, { added: 1, seen: 0, sourcesOk: 1, sourcesFailed: 1 });
  assert.equal(Object.values(store.configs)[0].sourceChannel, "test source");
});

test("source collector limits valid links per feed", async () => {
  const { collectSources } = await import("../runner/collect-sources.mjs");
  const store = emptyStore();
  const links = [
    `vless://${UUID}@node.example.org:443?security=tls`,
    `trojan://pw@node2.example.org:443?security=tls`,
  ];
  await collectSources(store, [
    { url: "https://feed.example.org/configs.txt", maxLinks: 1 },
  ], 1000, async () => new Response(links.join("\n")));
  assert.equal(Object.keys(store.configs).length, 1);
});

test("upsertLink dedupes and tracks seen", () => {
  const store = emptyStore();
  const link = `vless://${UUID}@node.example.org:443?security=tls#A`;
  assert.equal(upsertLink(store, link, { source: "@chan", now: 1000 }), "added");
  assert.equal(upsertLink(store, link, { now: 2000 }), "seen");
  assert.equal(Object.keys(store.configs).length, 1);
  assert.equal(upsertLink(store, "garbage", {}), null);
});
