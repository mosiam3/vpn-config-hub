"""Optional: collect configs from channels a (dedicated) Telegram account has
joined, including PRIVATE / membership-only channels. Uses Telethon (MTProto)
with a saved StringSession.

Env:
  TG_API_ID, TG_API_HASH, TG_SESSION   (required, from GitHub Secrets)
  TG_CHANNELS   optional comma-separated channel titles/usernames to limit to
                (empty = every joined broadcast channel)
  HISTORY_LIMIT first-run history depth per channel (default 300)
  STATE_DIR     where tg-progress.json + telegram-inbox.jsonl live (default state)

Outputs (consumed by pipeline.mjs):
  $STATE_DIR/telegram-inbox.jsonl   one JSON per message: {text, source, sourceUrl}
  $STATE_DIR/tg-progress.json       {"<channelId>": lastMessageId}
"""
import asyncio
import json
import os
import re
import sys

from telethon import TelegramClient
from telethon.sessions import StringSession

STATE_DIR = os.environ.get("STATE_DIR", "state")
HISTORY_LIMIT = int(os.environ.get("HISTORY_LIMIT", "300"))
WANTED = [c.strip().lower().lstrip("@") for c in os.environ.get("TG_CHANNELS", "").split(",") if c.strip()]
LINK_RE = re.compile(r"(vless|vmess|trojan|ss)://", re.I)


def load_progress():
    path = os.path.join(STATE_DIR, "tg-progress.json")
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


async def main():
    os.makedirs(STATE_DIR, exist_ok=True)
    progress = load_progress()
    inbox_path = os.path.join(STATE_DIR, "telegram-inbox.jsonl")

    client = TelegramClient(
        StringSession(os.environ["TG_SESSION"]),
        int(os.environ["TG_API_ID"]),
        os.environ["TG_API_HASH"],
    )
    await client.connect()
    if not await client.is_user_authorized():
        sys.exit("Telegram session is no longer authorized — run runner/make_session.py again and update the TG_SESSION secret.")

    found_total = 0
    with open(inbox_path, "w", encoding="utf-8") as inbox:
        async for dialog in client.iter_dialogs():
            ent = dialog.entity
            if not dialog.is_channel or not getattr(ent, "broadcast", False):
                continue
            uname = (getattr(ent, "username", None) or "").lower()
            title = dialog.name or uname or str(ent.id)
            if WANTED and title.lower() not in WANTED and uname not in WANTED:
                continue

            key = str(ent.id)
            last = int(progress.get(key, 0))
            limit = HISTORY_LIMIT if last == 0 else 500
            max_id = last
            hits = 0
            async for m in client.iter_messages(ent, min_id=last, limit=limit):
                max_id = max(max_id, m.id)
                parts = [m.message or ""]
                for e in m.entities or []:
                    url = getattr(e, "url", None)
                    if url:
                        parts.append(url)
                text = "\n".join(parts)
                if LINK_RE.search(text):
                    link = f"https://t.me/{uname}/{m.id}" if uname else f"https://t.me/c/{ent.id}/{m.id}"
                    inbox.write(json.dumps({"text": text, "source": title, "sourceUrl": link}, ensure_ascii=False) + "\n")
                    hits += 1
            progress[key] = max_id
            found_total += hits
            print(f"{title}: {hits} messages with links (progress -> {max_id})")

    with open(os.path.join(STATE_DIR, "tg-progress.json"), "w", encoding="utf-8") as f:
        json.dump(progress, f)
    await client.disconnect()
    print(f"Done. {found_total} messages written to inbox.")


asyncio.run(main())
