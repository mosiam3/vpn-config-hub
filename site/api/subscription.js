"use strict";

const DATA_URL = "https://raw.githubusercontent.com/mosiam3/vpn-config-hub/feeds/data.json";
const STATUSES = new Set(["all", "healthy", "stable", "unstable", "dead", "untested"]);
const SORTS = new Set(["best", "latency", "newest", "lastTested"]);
const OPERATORS = new Set(["global", "adsl", "irancell", "hamrah-aval"]);
const AGE_UNITS = { h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000, w: 7 * 24 * 60 * 60 * 1000 };

function ageWindowMs(age) {
  if (age === "all") return null;
  const match = /^([1-9]\d{0,3})([hdw])$/.exec(age);
  if (!match) throw new RangeError("Invalid age window");
  return Number(match[1]) * AGE_UNITS[match[2]];
}

function testFor(config, operator) {
  if (operator === "global") return config;
  return config.operatorTests?.[operator] ?? { history: "", latencyMs: null, score: 0, lastTestedAt: null };
}

function statusFor(config, operator) {
  if (operator === "global") return config.status;
  const history = String(testFor(config, operator).history || "");
  if (!history) return "untested";
  const passes = [...history].filter((result) => result === "1").length;
  const rate = passes / history.length;
  if (!history.endsWith("1")) {
    if (passes === 0 || history.endsWith("00") || rate < 0.5) return "dead";
    return "unstable";
  }
  return history.length >= 3 && rate >= 0.8 ? "stable" : "unstable";
}

function scoreFor(config, operator) {
  const test = testFor(config, operator);
  if (operator === "global") return test.score ?? 0;
  if (!test.history) return 0;
  const passes = [...test.history].filter((result) => result === "1").length;
  const rate = passes / test.history.length;
  if (!test.history.endsWith("1")) return Math.round(rate * 100);
  return Math.round(rate * 700 + Math.max(0, 300 - (test.latencyMs ?? 3000) / 10));
}

function operatorLink(config, operator) {
  if (operator === "global") return config.link;
  const test = testFor(config, operator);
  const status = statusFor(config, operator);
  const mark = status === "stable" ? "★" : status === "unstable" ? "☆" : "·";
  const latency = test.latencyMs ? `${test.latencyMs}ms` : "--";
  const label = `${mark} ${latency} ${String(config.protocol || "").toUpperCase()} ${config.country ? `${config.country} ` : ""}${config.name || config.host}`.slice(0, 70);
  if (String(config.link).startsWith("vmess://")) {
    const body = config.link.slice("vmess://".length).split("#")[0];
    const json = JSON.parse(Buffer.from(body, "base64").toString("utf8"));
    json.ps = label;
    return `vmess://${Buffer.from(JSON.stringify(json), "utf8").toString("base64")}`;
  }
  return `${config.link.split("#")[0]}#${encodeURIComponent(label)}`;
}

function filterConfigs(data, { status = "all", protocol = "all", country = "all", sort = "best", q = "", operator = "global", source = "all", age = "all", now = Date.now() } = {}) {
  const statuses = Array.isArray(status) ? status : String(status).split(",");
  const configs = [...(data.configs || []), ...(data.others || [])];
  const maxAgeMs = ageWindowMs(age);
  const matches = configs.filter((config) => {
    if (maxAgeMs !== null) {
      const lastSeenAt = Number(config.lastSeenAt ?? config.firstSeenAt);
      if (!Number.isFinite(lastSeenAt) || lastSeenAt < now - maxAgeMs) return false;
    }
    const configStatus = statusFor(config, operator);
    const healthy = (configStatus === "stable" || configStatus === "unstable") &&
      String(testFor(config, operator).history || "").endsWith("1");
    if (!statuses.includes("all") && !statuses.some((selected) =>
      selected === "healthy" ? healthy : configStatus === selected)) return false;
    if (protocol !== "all" && config.protocol !== protocol) return false;
    if (country !== "all" && String(config.country || "").toLowerCase() !== country) return false;
    if (source !== "all" && String(config.sourceChannel ?? "") !== source) return false;
    if (q) {
      const haystack = [config.name, config.host, config.country, config.protocol, config.sourceChannel]
        .join(" ").toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
  const comparators = {
    best: (a, b) => scoreFor(b, operator) - scoreFor(a, operator) ||
      (testFor(a, operator).latencyMs ?? 1e9) - (testFor(b, operator).latencyMs ?? 1e9),
    latency: (a, b) => (testFor(a, operator).latencyMs ?? 1e9) - (testFor(b, operator).latencyMs ?? 1e9) ||
      scoreFor(b, operator) - scoreFor(a, operator),
    newest: (a, b) => b.firstSeenAt - a.firstSeenAt,
    lastTested: (a, b) => (testFor(b, operator).lastTestedAt ?? 0) - (testFor(a, operator).lastTestedAt ?? 0),
  };
  return matches.sort(comparators[sort]);
}

function writeError(res, statusCode, message) {
  res.statusCode = statusCode;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.end(message);
}

async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return writeError(res, 405, "Method not allowed");
  }

  const params = new URL(req.url, "https://vpn-config-hub.invalid").searchParams;
  const statuses = [...new Set((params.get("status") || "healthy").split(","))];
  const status = statuses.length === 1 ? statuses[0] : statuses;
  const protocol = (params.get("protocol") || "all").toLowerCase();
  const country = (params.get("country") || "all").toLowerCase();
  const sort = params.get("sort") || "best";
  const q = (params.get("q") || "").trim().toLowerCase();
  const operator = (params.get("operator") || "global").toLowerCase();
  const source = (params.get("source") || "all").trim();
  const age = (params.get("age") || "all").toLowerCase();
  if (!statuses.length || statuses.some((value) => !STATUSES.has(value)) ||
      (statuses.includes("all") && statuses.length !== 1) ||
      !OPERATORS.has(operator) || !/^[a-z0-9-]{1,20}$/.test(protocol) ||
      !/^(all|[a-z0-9-]{1,8})$/.test(country) || !SORTS.has(sort) ||
      (age !== "all" && !/^[1-9]\d{0,3}[hdw]$/.test(age)) || q.length > 100 ||
      (source !== "all" && source.length > 200)) {
    return writeError(res, 400, "Invalid subscription filters");
  }

  try {
    const response = await fetch(DATA_URL, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Feed request failed: HTTP ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data.configs) || !Array.isArray(data.others)) {
      throw new Error("Feed data has an invalid shape");
    }
    const links = filterConfigs(data, { status, protocol, country, sort, q, operator, source, age })
      .map((config) => operatorLink(config, operator));
    const encoded = links.length ? `${Buffer.from(links.join("\n"), "utf8").toString("base64")}\n` : "";
    res.statusCode = 200;
    res.setHeader("Cache-Control", age === "all" ? "public, s-maxage=120, stale-while-revalidate=300" : "no-store");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Access-Control-Allow-Origin", "*");
    return res.end(encoded);
  } catch (error) {
    console.error("Subscription feed generation failed:", error);
    return writeError(res, 502, "Subscription feed is temporarily unavailable");
  }
}

module.exports = handler;
module.exports.filterConfigs = filterConfigs;
