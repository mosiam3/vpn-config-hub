# AI goal recap: VPN Config Hub and custom v2rayN

This handoff summarizes the user's goals, what is already published, and the next
cross-repository task. Read this before making related changes.

## Product goal

VPN Config Hub collects VPN configs, tests them in the cloud, and serves a
dashboard and subscriptions. Users also use v2rayN locally for Real ping
measurements that reflect their own network. Global/cloud results and
operator-specific results are different measurements and must not be presented
as interchangeable.

The user wants operator views for Global, ADSL, Irancell, and HamrahAval. Global
uses tests from foreign/cloud IPs. Internal operator measurements should fill in
over time. A selected operator should govern the displayed classifications and
the configs used by subscription links, copy, download, and Hiddify actions.

## Work already published

### VPN Config Hub — `mosiam3/vpn-config-hub`

- Operator-aware subscription filtering and dashboard work was committed to
  `main` (`9ff2b85`). This includes operator measurements, filtering and
  operator-specific subscription output.
- The dashboard footer links to the custom Windows v2rayN release.
- The Pages `feeds` branch was updated and its latest build completed
  successfully. The live page is
  `https://mosiam3.github.io/vpn-config-hub/`.
- The project's focused test suite passed: 21 tests.

### Custom v2rayN — `mosiam3/v2rayN-custom`

- This is a standalone public custom repository based on upstream v2rayN 7.25.6;
  it is not an upstream fork.
- Real ping batch size is configurable (default 1), automatic Real ping can
  scan all groups on a configurable interval while v2rayN is open, and profiles
  default to sorting by Delay.
- A Windows x64 release workflow is published. Release
  `custom-v7.25.6.2` completed successfully; its ZIP is linked from the
  dashboard footer.
- Earlier local validation reported 134 v2rayN tests passing and successful
  WPF Windows-target and Avalonia builds.

## Agreed next feature: send local measurements to the hub

The user likes three explicit send buttons in v2rayN, one each for **ADSL**,
**Irancell**, and **HamrahAval**, with a send icon. Start with a deliberate
button press after local Real ping; do not silently upload results.

Before sending, show one compact confirmation/preview for the whole selected
source group or request:

- a short title identifying where the request comes from (for example, the
  selected v2rayN group);
- the count of successful/positive pings and failed/negative pings;
- the selected destination operator and an explicit confirmation action.

The user does **not** want to review configs individually. Operator verification
is desirable if a trustworthy, low-friction method exists, but it is optional:
do not block sending if verification is unavailable. Never label a
user-selected operator as independently verified. If the operator cannot be
verified, retain it as the user's selection.

Upload only measurements that can be matched safely to configs in the hub.
Do not upload raw share links, credentials, or full configs. Define a stable,
non-secret config identifier plus operator, latency/result, timestamp, and
minimal source metadata. Treat failed pings explicitly and do not turn missing
results into successful measurements. Avoid exposing submitter network details
or personal identifiers in public feeds.

## Prerequisites and implementation notes

- GitHub Pages is static and cannot accept POST requests. A receiving API with
  authentication, validation, abuse protection, and a reviewed publication
  path must exist before the v2rayN buttons can send data.
- Keep the first iteration manual and opt-in. Automatic uploads may be
  considered later only as an explicit setting.
- Coordinate the API payload and config identity between these two repositories
  before implementing either side. Account for duplicate configs and avoid
  allowing uploaded reports to overwrite or masquerade as cloud tests.
- Preserve separate operator histories/results; one user's measurement should
  not silently become a trusted operator-wide truth. Consider aggregation and
  provenance when surfacing submitted results.
- The current custom build already has a Settings UI and a Windows release
  workflow; use those existing patterns when extending it.

## Current next steps

1. Design and deploy an authenticated measurement-ingestion API; decide where
   submissions are stored and how they are validated/aggregated.
2. Agree a privacy-safe payload and config matching strategy across both repos.
3. Add the three operator send buttons and the single group-level preview in
   v2rayN, including the best-effort operator-verification status.
4. Add API tests and v2rayN tests for success/failure counts, confirmation,
   unavailable verification, and no raw-config upload.
5. Publish a new custom Windows release and update/verify the dashboard link if
   its target changes.
