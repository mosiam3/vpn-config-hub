"use strict";

const DATA_URL = "https://raw.githubusercontent.com/mosiam3/vpn-config-hub/feeds/data.json";
const STATUSES = new Set(["all", "healthy", "stable", "unstable", "dead", "untested"]);
const SORTS = new Set(["best", "latency", "newest", "lastTested"]);

function filterConfigs(data, { status, protocol, country, sort, q }) {
  const configs = [...(data.configs || []), ...(data.others || [])];
  const matches = configs.filter((config) => {
    const healthy = (config.status === "stable" || config.status === "unstable") &&
      String(config.history || "").endsWith("1");
    if (status === "healthy" && !healthy) return false;
    if (status !== "all" && status !== "healthy" && config.status !== status) return false;
    if (protocol !== "all" && config.protocol !== protocol) return false;
    if (country !== "all" && String(config.country || "").toLowerCase() !== country) return false;
    if (q) {
      const haystack = [config.name, config.host, config.country, config.protocol, config.sourceChannel]
        .join(" ").toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
  const comparators = {
    best: (a, b) => b.score - a.score || (a.latencyMs ?? 1e9) - (b.latencyMs ?? 1e9),
    latency: (a, b) => (a.latencyMs ?? 1e9) - (b.latencyMs ?? 1e9) || b.score - a.score,
    newest: (a, b) => b.firstSeenAt - a.firstSeenAt,
    lastTested: (a, b) => (b.lastTestedAt ?? 0) - (a.lastTestedAt ?? 0),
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
  const status = params.get("status") || "healthy";
  const protocol = (params.get("protocol") || "all").toLowerCase();
  const country = (params.get("country") || "all").toLowerCase();
  const sort = params.get("sort") || "best";
  const q = (params.get("q") || "").trim().toLowerCase();
  if (!STATUSES.has(status) || !/^[a-z0-9-]{1,20}$/.test(protocol) ||
      !/^(all|[a-z0-9-]{1,8})$/.test(country) || !SORTS.has(sort) || q.length > 100) {
    return writeError(res, 400, "Invalid subscription filters");
  }

  try {
    const response = await fetch(DATA_URL, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Feed request failed: HTTP ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data.configs) || !Array.isArray(data.others)) {
      throw new Error("Feed data has an invalid shape");
    }
    const links = filterConfigs(data, { status, protocol, country, sort, q }).map((config) => config.link);
    const encoded = links.length ? `${Buffer.from(links.join("\n"), "utf8").toString("base64")}\n` : "";
    res.statusCode = 200;
    res.setHeader("Cache-Control", "public, s-maxage=120, stale-while-revalidate=300");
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
