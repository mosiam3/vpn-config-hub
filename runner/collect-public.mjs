// Collect share links from PUBLIC Telegram channels through the web preview
// (https://t.me/s/<channel>) — no Telegram login, no API keys needed.
// Mutates `store` directly (progress lives in store.channelsProgress).
import { upsertLink } from "./store.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'", "&nbsp;": " " };

function decode(s) {
  return s
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (m) => ENTITIES[m] ?? m)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

export function parseMessages(html, username) {
  const out = [];
  const parts = html.split("tgme_widget_message_wrap").slice(1);
  for (const part of parts) {
    const post = part.match(/data-post="([^"]+)"/);
    if (!post) continue;
    const [chan, idStr] = post[1].split("/");
    if (chan.toLowerCase() !== username.toLowerCase()) continue;
    const id = Number(idStr);
    if (!id) continue;
    const texts = [...part.matchAll(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/g)].map((m) =>
      decode(m[1].replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")),
    );
    if (texts.length) out.push({ id, text: texts.join("\n") });
  }
  return out;
}

async function fetchPage(username, before) {
  const url = `https://t.me/s/${username}${before ? `?before=${before}` : ""}`;
  const res = await fetch(url, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; VpnConfigHub/1.0)" },
    signal: AbortSignal.timeout(30_000),
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function collectChannel(username, lastMessageId, { firstPages = 5, nextPages = 3 }) {
  const first = lastMessageId === 0;
  const maxPages = first ? firstPages : nextPages;
  const messages = [];
  let before = null;
  let title = null;
  for (let page = 0; page < maxPages; page++) {
    const html = await fetchPage(username, before);
    if (page === 0) title = html.match(/<meta property="og:title" content="([^"]*)"/)?.[1] ?? null;
    const msgs = parseMessages(html, username);
    if (!msgs.length) break;
    messages.push(...msgs);
    const minId = Math.min(...msgs.map((m) => m.id));
    if (!first && minId <= lastMessageId) break;
    if (minId <= 1) break;
    before = minId;
    await sleep(800);
  }
  return { messages: messages.filter((m) => m.id > lastMessageId), title: title ? decode(title) : null };
}

/**
 * channels: [{ username, enabled?, firstPages?, nextPages? }]
 * Returns stats { added, seen, channelsOk, channelsFailed }.
 */
export async function collectPublic(store, channels, now = Date.now()) {
  const stats = { added: 0, seen: 0, channelsOk: 0, channelsFailed: 0 };
  for (const ch of channels) {
    if (ch.enabled === false) continue;
    const username = String(ch.username ?? "").trim().replace(/^@/, "");
    if (!username) continue;
    const progress = store.channelsProgress[username] ?? { lastMessageId: 0 };
    try {
      const { messages, title } = await collectChannel(username, progress.lastMessageId, ch);
      let added = 0, seen = 0;
      for (const m of messages) {
        if (!/(vless|vmess|trojan|ss):\/\//i.test(m.text)) continue;
        const { extractLinks } = await import("./parse.mjs");
        for (const link of extractLinks(m.text)) {
          const r = upsertLink(store, link, {
            source: `@${username}`,
            sourceUrl: `https://t.me/${username}/${m.id}`,
            now,
          });
          if (r === "added") added++;
          else if (r === "seen") seen++;
        }
      }
      const maxId = messages.length ? Math.max(...messages.map((m) => m.id)) : progress.lastMessageId;
      store.channelsProgress[username] = { lastMessageId: maxId, title: title ?? progress.title ?? null, lastFetchedAt: now };
      stats.added += added;
      stats.seen += seen;
      stats.channelsOk++;
      console.log(`  @${username}: ${messages.length} new msgs, +${added} new configs`);
    } catch (e) {
      stats.channelsFailed++;
      console.warn(`  @${username}: failed — ${e.message} (will retry next run)`);
    }
    await sleep(1000);
  }
  return stats;
}
