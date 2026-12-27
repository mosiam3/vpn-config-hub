// Parse, validate, deduplicate and rename proxy share links.
// Protocols: vless:// vmess:// trojan:// ss://
// Pure Node builtins — no dependencies, nothing to rot over time.
import { createHash } from "node:crypto";

export const PROTOCOLS = ["vless", "vmess", "trojan", "ss"];

const LINK_RE = /(?<![a-z0-9])(?:vless|vmess|trojan|ss):\/\/[^\s<>"'`]+/gi;

/** Pull every supported share link out of free text (Telegram messages etc). */
export function extractLinks(text) {
  const found = String(text ?? "").match(LINK_RE) ?? [];
  return found.map((s) => s.replace(/[)\]}>,.;|]+$/, ""));
}

export const b64decode = (input) =>
  Buffer.from(String(input).trim().replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
export const b64encode = (input) => Buffer.from(String(input), "utf8").toString("base64");

const sha1 = (s) => createHash("sha1").update(s).digest("hex");
export const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function isBogusHost(host) {
  const h = String(host).toLowerCase();
  if (!h || h.length > 253) return true;
  if (h === "localhost" || h === "0.0.0.0" || h === "::1" || h === "::") return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^(example\.com|your[-_.]?domain|domain\.com)/.test(h)) return true;
  return false;
}

const validPort = (p) => Number.isInteger(p) && p > 0 && p < 65536;

function parseVmess(link) {
  const body = link.slice("vmess://".length).split("#")[0];
  const j = JSON.parse(b64decode(body));
  const host = String(j.add ?? "").trim();
  const port = Number(j.port);
  const id = String(j.id ?? "").trim();
  if (!host || !id || !validPort(port) || isBogusHost(host)) return null;
  const network = String(j.net || "tcp");
  const tls = String(j.tls || "none") || "none";
  const identity = JSON.stringify([
    host, port, id, String(j.aid ?? "0"), network, String(j.type ?? ""),
    String(j.host ?? ""), String(j.path ?? ""), tls, String(j.sni ?? ""), String(j.scy ?? ""),
  ]);
  return {
    protocol: "vmess", link: `vmess://${body}`, hash: sha1(`vmess|${identity}`),
    name: String(j.ps ?? "").trim(), host, port, network, security: tls,
  };
}

function parseUrlLike(link, protocol) {
  const url = new URL(link);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port);
  const user = safeDecode(url.username);
  if (!host || !user || !validPort(port) || isBogusHost(host)) return null;
  const params = url.searchParams;
  const network = params.get("type") || "tcp";
  const security = params.get("security") || (protocol === "trojan" ? "tls" : "none");
  const sorted = [...params.entries()]
    .filter(([, v]) => v !== "")
    .sort(([a, b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  return {
    protocol, link, hash: sha1(`${protocol}|${user}|${host.toLowerCase()}|${port}|${sorted}`),
    name: safeDecode(url.hash.replace(/^#/, "")).trim(), host, port, network, security,
  };
}

function parseSs(link) {
  let body = link.slice("ss://".length);
  let name = "";
  const hashIdx = body.indexOf("#");
  if (hashIdx >= 0) {
    name = safeDecode(body.slice(hashIdx + 1)).trim();
    body = body.slice(0, hashIdx);
  }
  const qIdx = body.indexOf("?");
  if (qIdx >= 0) {
    if (/plugin=/i.test(body.slice(qIdx))) return null; // plugin variants not supported by tester
    body = body.slice(0, qIdx);
  }
  body = body.replace(/\/$/, "");

  let method = "", password = "", hostport = "";
  const at = body.lastIndexOf("@");
  if (at >= 0) {
    const userinfo = body.slice(0, at);
    hostport = body.slice(at + 1);
    const decoded = userinfo.includes(":") ? safeDecode(userinfo) : b64decode(userinfo);
    const c = decoded.indexOf(":");
    if (c < 0) return null;
    method = decoded.slice(0, c);
    password = decoded.slice(c + 1);
  } else {
    const decoded = b64decode(body);
    const a = decoded.lastIndexOf("@");
    if (a < 0) return null;
    hostport = decoded.slice(a + 1);
    const cred = decoded.slice(0, a);
    const c = cred.indexOf(":");
    if (c < 0) return null;
    method = cred.slice(0, c);
    password = cred.slice(c + 1);
  }
  const lastColon = hostport.lastIndexOf(":");
  if (lastColon < 0) return null;
  const host = hostport.slice(0, lastColon).replace(/^\[|\]$/g, "");
  const port = Number(hostport.slice(lastColon + 1));
  if (!method || !password || !host || !validPort(port) || isBogusHost(host)) return null;
  return {
    protocol: "ss",
    link: link.split("#")[0] + (name ? `#${encodeURIComponent(name)}` : ""),
    hash: sha1(`ss|${method}|${password}|${host.toLowerCase()}|${port}`),
    name, host, port, network: "tcp", security: "none",
  };
}

/** Parse one share link. Returns null for invalid/bogus/unsupported links. */
export function parseLink(raw) {
  const link = String(raw ?? "").trim();
  const idx = link.indexOf("://");
  if (idx < 0 || link.length > 4096) return null;
  const proto = link.slice(0, idx).toLowerCase();
  try {
    if (proto === "vmess") return parseVmess(link);
    if (proto === "vless") return parseUrlLike(link, "vless");
    if (proto === "trojan") return parseUrlLike(link, "trojan");
    if (proto === "ss") return parseSs(link);
  } catch {
    return null;
  }
  return null;
}

/** Return the same link but with a new display name (remark). */
export function renameLink(link, newName) {
  try {
    if (link.startsWith("vmess://")) {
      const body = link.slice("vmess://".length).split("#")[0];
      const json = JSON.parse(b64decode(body));
      json.ps = newName;
      return `vmess://${b64encode(JSON.stringify(json))}`;
    }
    return `${link.split("#")[0]}#${encodeURIComponent(newName)}`;
  } catch {
    return link;
  }
}
