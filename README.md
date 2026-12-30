# VPN Config Hub

Collects VPN configs (VLESS / VMess / Trojan / Shadowsocks) from Telegram channels, tests them with a real
**Xray-core** in the cloud, removes dead/fake ones, ranks the rest, and publishes them as a
**subscription link** for v2rayN / v2rayNG / Hiddify plus a simple dashboard.

**Cost: $0. No credit card. No server of yours stays on.** All heavy work runs on free GitHub Actions
runners; GitHub Pages serves the dashboard and prebuilt feeds, while Vercel generates dynamic subscriptions.

```
GitHub Actions (every 30m, public repo, free standard runners)
  runner/collect-public.mjs     public channels via t.me/s (no Telegram login)
  runner/collect-sources.mjs    public GitHub/raw subscription sources
  runner/telegram_private.py    optional: private/member channels via a dedicated account (Telethon)
  runner/tester.mjs + Xray      3 real HTTPS probes per config, median latency, exit country
  runner/pipeline.mjs           dedupe → test → rank (stable/unstable/dead) → prune
        │ writes: sub/mix.txt · sub/base64.txt · data.json · store.json
        ▼ runner/publish.sh force-pushes to the orphan `feeds` branch
GitHub Pages (from the feeds branch) serves: dashboard (index.html) + data.json + /sub/*
Vercel (`vpn-hub-six.vercel.app`) serves dynamic subscription filters
Users: add the subscription URL once in their client → auto-update forever →
       Ctrl+R / "Test real delays" measures latency on *their own* ISP
```

## One-time setup (≈10 minutes)

1. **Create a public repository** on GitHub with this code (a *separate/dedicated* GitHub account is
   recommended — public repos get unlimited free standard Actions minutes; secrets stay private).
   ```bash
   cd vpn-config-hub && git init -b main && git add -A && git commit -m "VPN Config Hub"
   git remote add origin https://github.com/YOURNAME/vpn-config-hub.git && git push -u origin main
   ```
2. Public Telegram channels are listed in [`config/channels.json`](config/channels.json).
   Public raw feeds are listed in [`config/sources.json`](config/sources.json); both are read by the
   next scheduled or manually triggered collection run. Neither public source type requires Telegram
   credentials.
3. **First run**: GitHub → **Actions → Collect and test configs → Run workflow**. Watch it collect and
   test (test budget is capped at 35 min, job timeout 60 min).
4. **Turn on the website**: Settings → Pages → Deploy from branch → branch **`feeds`** → `/ (root)`.
   Your dashboard + subscription are now live at `https://YOURNAME.github.io/YOURREPO/`.
   (If the `feeds` branch doesn't appear yet, run step 3 once first.)

### Subscription URLs (share these)

| URL | Format |
|---|---|
| `https://YOURNAME.github.io/YOURREPO/sub/base64.txt` | base64 (default for v2rayN/v2rayNG/Hiddify) |
| `https://YOURNAME.github.io/YOURREPO/sub/mix.txt` | plain links, one per line |

The dashboard also publishes refreshed category feeds under `sub/category/`, filtered by status
(including healthy, dead, and untested), protocol, and country (including combinations). The dashboard
subscription URL uses prebuilt feeds for Global views with one status and optional protocol/country
filters; the dynamic endpoint handles combined statuses, operator/source filters, and rolling time windows.
Copy, TXT download, and Hiddify use the current filters and include all matching configs, not just the
visible page. Dynamic subscription URLs use `https://vpn-hub-six.vercel.app/api/subscription`.
The dashboard's operator selector currently exposes the **Global** view, based on tests from outside Iran.
ADSL, Irancell, and HamrahAval are shown as disabled until operator-specific internal testing is available;
they do not yet have separate measurements. Operator views use each config's `operatorTests.<operator>`
entry (`history`, `latencyMs`, `lastTestedAt`) to recalculate status, counts, and ordering; configs
without a result remain in the dataset and are categorized as untested for that operator. Copy, TXT
download, and subscription links use the selected operator's categories and delay measurements; exported
link remarks also show that operator's measured delay. Operator options unlock when their measurements
are present in the published feed.

In **v2rayN**: Subscription group → Subscription group settings → Add → paste URL → "Update subscription".
Then select all → **Test real delay (Ctrl+R)** → sort by Delay — that's latency on *your* ISP.
In **v2rayNG**: ⋯ → Subscriptions → + → paste URL → enable automatic update → ⋮ → Test real delays.
Remarks in the subscription show `★/☆ latency(cloud) PROTOCOL COUNTRY name` — cloud latency only
proves a config isn't dead/fake; your local Ctrl+R number is the real one for your operator.

The dashboard footer links to the [custom Windows v2rayN build](https://github.com/mosiam3/v2rayN-custom/releases/latest)
with sequential real-ping testing and automatic delay checks.

### Optional: private / membership-only channels

Public channels need no login at all. For channels your account has joined but `t.me/s` can't see:

1. Create a **dedicated** Telegram account (never your personal one), join the channels.
2. On your PC once: `pip install telethon && python runner/make_session.py`
   (get `api_id`/`api_hash` from https://my.telegram.org).
3. Repo **Settings → Secrets and variables → Actions** → add `TG_API_ID`, `TG_API_HASH`, `TG_SESSION`.
   Optionally `TG_CHANNELS` (comma-separated titles/usernames to limit to).
   Telegram may occasionally invalidate a session used from datacenter IPs — just re-run step 2.

## How ranking works

Test = Xray + 3 HTTPS `generate_204` probes through the config; ≥2 must return 204. Latency = median.

| Status | Rule |
|---|---|
| stable | last test passed, ≥3 tests, ≥80% pass rate |
| unstable | works now but new (<3 tests) or flaky |
| dead | never passed, failed twice in a row, or <50% pass rate |

Only *healthy* (stable/unstable with last test passed) configs enter the subscription.
Dead configs are retested at most daily (never-passed: weekly) and pruned after 14 days unseen.
Confirmed-dead entries (at least three tests and repeated failure evidence) are hidden from the public
dashboard/feed, but retained privately for periodic retesting. State lives in the Actions cache; raw
state is not published.

## Long-term notes

- **Store capacity**: up to 50,000 unique configs are retained; when over capacity, the lowest-scoring entries are pruned. The per-run Xray testing limit is separate.
- **Schedule stays alive**: every run force-pushes `feeds`, which counts as repo activity, so GitHub's
  60-day scheduled-workflow disable doesn't trigger. If it ever does: Actions tab → enable workflow.
- **Cron drift**: GitHub may run scheduled jobs minutes late (or occasionally drop one). The next run
  catches up; freshness target is ~30m, not seconds.
- **Update Xray** a few times a year: repo Variable `XRAY_VERSION` (default `v26.12.22`), or bump the
  default in `.github/workflows/*.yml`. CI (`ci.yml`) runs parser tests + a local tunnel smoke test on
  every push so format changes are caught immediately.
- **Costs/limits**: $0 while the repo stays public on standard runners. Keep the schedule modest and
  jobs short/bounded (bounded CI-style testing is the intended use; never leave tunnels open).
- **Local run** (no GitHub needed): install Xray, then
  `XRAY_BIN=./xray/xray node runner/pipeline.mjs` — outputs land in `state/publish/`.
- **Not included (yet)**: Hysteria2/TUIC/AnyTLS (would need a sing-box tester), per-user tokens,
  server-side filtering. The feed files are the product; filtering happens in clients/dashboard.

## Honest limits

- Results are measured from a datacenter outside Iran. They **remove dead/fake configs**; they do not
  prove a config works on MCI/Irancell/etc. The user's own client test (Ctrl+R) is the final word.
- A browser page cannot run Xray — the dashboard's "test" numbers are the cloud ones. Local testing
  lives in v2rayN/v2rayNG/Hiddify where it belongs.
- Public free configs die often; expect the healthy list to churn. Freshness comes from the 30m cycle.
