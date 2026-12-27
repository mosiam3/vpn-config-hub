"""Run ONCE on your own PC to create the TG_SESSION secret.

    pip install telethon
    python runner/make_session.py

Use a DEDICATED Telegram account (never your personal one): the session will
be used from GitHub datacenter IPs, and Telegram may log such a session out
occasionally — a burner account loses nothing if that happens.
Get api_id / api_hash from https://my.telegram.org
"""
from telethon.sessions import StringSession
from telethon.sync import TelegramClient

api_id = int(input("api_id: ").strip())
api_hash = input("api_hash: ").strip()

with TelegramClient(StringSession(), api_id, api_hash) as client:  # asks phone, code, 2FA password
    print("\nTG_SESSION (store as a GitHub repo secret, never commit it):\n")
    print(client.session.save())
    print("\nDone. Paste the string above into GitHub → Settings → Secrets → TG_SESSION.")
