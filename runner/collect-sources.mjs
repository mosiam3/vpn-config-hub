// Collect config links from public, text-based subscription and config feeds.
import { b64decode, extractLinks, parseLink } from "./parse.mjs";
import { upsertLink } from "./store.mjs";

const MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_LINKS = 1000;
const LINK_PREFIX = /(?:vless|vmess|trojan|ss):\/\//i;
const BASE64_TEXT = /^[A-Za-z0-9+/_=\-\s]+$/;

async function readLimited(response, limit) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (declaredLength > limit) throw new Error(`response exceeds ${limit} byte limit`);
  if (!response.body) return "";

  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error(`response exceeds ${limit} byte limit`);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export function extractSourceLinks(text) {
  const body = String(text ?? "").replace(/^\uFEFF/, "");
  const direct = extractLinks(body);
  if (direct.length || !BASE64_TEXT.test(body.trim())) return direct;

  const compact = body.replace(/\s+/g, "");
  if (compact.length < 16) return [];
  try {
    const decoded = b64decode(compact);
    return LINK_PREFIX.test(decoded) ? extractLinks(decoded) : [];
  } catch {
    return [];
  }
}

export async function collectSources(store, sources, now = Date.now(), fetchImpl = fetch) {
  const stats = { added: 0, seen: 0, sourcesOk: 0, sourcesFailed: 0 };
  for (const source of sources) {
    const url = String(source.url ?? "").trim();
    if (!url) continue;
    let parsedUrl;
    try {
      parsedUrl = new URL(url);
    } catch {
      stats.sourcesFailed++;
      console.warn(`  ${source.name ?? url}: invalid source URL`);
      continue;
    }
    if (parsedUrl.protocol !== "https:") {
      stats.sourcesFailed++;
      console.warn(`  ${source.name ?? url}: only HTTPS sources are supported`);
      continue;
    }

    const name = String(source.name ?? parsedUrl.hostname);
    try {
      const response = await fetchImpl(url, {
        headers: { "user-agent": "Mozilla/5.0 (compatible; VpnConfigHub/1.0)" },
        redirect: "follow",
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await readLimited(response, MAX_BYTES);
      const maxLinks = Number.isSafeInteger(source.maxLinks) && source.maxLinks > 0
        ? source.maxLinks
        : DEFAULT_MAX_LINKS;
      let added = 0;
      let seen = 0;
      for (const link of extractSourceLinks(text)) {
        if (!parseLink(link)) continue;
        if (added + seen >= maxLinks) break;
        const result = upsertLink(store, link, { source: name, sourceUrl: url, now });
        if (result === "added") added++;
        else if (result === "seen") seen++;
      }
      stats.added += added;
      stats.seen += seen;
      stats.sourcesOk++;
      console.log(`  ${name}: +${added} new configs, ${seen} already known`);
    } catch (error) {
      stats.sourcesFailed++;
      console.warn(`  ${name}: failed — ${error.message} (will retry next run)`);
    }
  }
  return stats;
}
