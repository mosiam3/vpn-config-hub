# AI Goal Recap: VPN Config Hub and Custom Clients

This handoff summarizes the user's goals, published work, and open tasks for the next agent. Preserve measurement provenance and be clear about what has actually been tested.

## Product direction

VPN Config Hub collects VPN configurations, tests them in the cloud, and presents a dashboard and subscriptions. Cloud measurements and user-device/operator measurements are different data sources; do not present them as interchangeable or let user reports masquerade as cloud tests.

The user wants operator views for Global, ADSL, Irancell, and Hamrah Aval. The selected operator should govern displayed classifications and the configurations used by subscription links, copy, download, and Hiddify actions. The former bespoke desktop/mobile VPN app is discontinued; do not restart that project. The current client efforts are the independent custom Windows v2rayN and Android v2rayNG repositories.

## VPN Config Hub work already published

Repository: `mosiam3/vpn-config-hub`.

- Operator-aware subscription filtering and output were previously implemented on `main`.
- The dashboard footer links to the custom Windows v2rayN download.
- Recent dashboard updates on `main` and `feeds`: show at most five configurations initially with “See more”; make row actions responsive without horizontal overflow; remove search; center statistics and categories; replace unprofessional/AI-sounding Persian copy and remove unnecessary UX drafts.
- The dashboard time-window control supports All, last 24 hours, last 7 days, and a custom rolling duration in hours/days/weeks. It filters by `lastSeenAt` and carries the duration into dynamic subscription URLs served at `https://vpn-hub-six.vercel.app/api/subscription`.
- Status-tile counts recalculate for the active operator, protocol, country, source, and time window; they remain independent of which status tiles are selected.
- The latest recorded Pages deployment succeeded; the current full Node test suite passes 50 tests, including rolling-age subscription coverage.
- Live page: <https://mosiam3.github.io/vpn-config-hub/>.

Keep the current dashboard layout and copy decisions unless the user asks to change them.

## Custom Windows v2rayN work

Repository: `mosiam3/v2rayN-custom`, a standalone customization based on upstream v2rayN 7.25.6.

- Real-ping batch size is configurable (default 1), automatic Real ping can scan groups on a configurable interval while the app is open, and the default profile order is Delay.
- A Windows x64 release workflow is published. The last recorded release is `custom-v7.25.6.2`, linked from the dashboard footer.
- Earlier validation reported 134 tests passing and successful WPF Windows-target and Avalonia builds.

The user requested three in-client send buttons for ADSL, Irancell, and Hamrah Aval. Before sending, show one compact group-level preview with the source title and successful/failed ping counts, then ask for confirmation. Do not require per-config review or silently upload. Verify the operator only if a reliable method exists; otherwise clearly mark it as user-selected/unverified.

Check the current Windows repository before claiming these send buttons exist or implementing them. Keep uploads privacy-preserving: no raw configs, credentials, share links, submitter identifiers, or unnecessary network details. Failed pings must remain explicit.

## Measurement reporting API

The Hub repository contains `site/api/report.js`. The existing endpoint is described as accepting at most 300 rows per request and rate-limiting to 240 rows per minute. The Android client batches 180 rows and waits at least 61 seconds between successful uploads. Verify the current API implementation and deployment configuration before changing this contract.

Keep locally submitted measurements identifiable by operator and provenance, separate from cloud results, and subject to validation/aggregation. Do not imply that one device's result is independently verified or represents a whole carrier.

## Android v2rayNG work in progress

Repository: `mosiam3/v2rayNG-custom`, branch `master`. Sequential best-server scan code and a schedule-test fix are pushed through commit `c2c4a7f7`. Workflow run `52655001669` passed focused and full Play Store debug unit tests, Kotlin compilation, and debug assembly. Stable release `v2.4.9.9` was not published: `Decode Keystore` failed because the `APP_KEYSTORE_BASE64` GitHub Actions secret is unset, so the signing/build/release steps were skipped. The latest available release remains `v2.4.9.8`.

The requested opt-in flow uses the phone's own mobile data between 2:00 and 7:00 a.m. Tehran time:

- Test the selected subscription/group one configuration at a time to minimize load on older phones.
- Sort tested configurations by measured delay, upload hashed configuration IDs and results, choose the lowest successful delay, and request connection through Android's normal VPN permission flow.
- Provide a manual “test all and connect” action in Settings and an opt-in automatic scan when the app is opened during the window.
- Stop starting probes before 7:00 a.m. Large groups may not finish in one window; rate limits may also prevent every result from uploading before the cutoff.

Important limits: the app cannot verify that the active carrier is Irancell; the user must ensure the Irancell SIM is active and the phone is using direct cellular data rather than Wi-Fi or another VPN. The scan does not independently wake the app at 2:00 a.m. No physical-device or Irancell-network test has been performed. Android may require the user to approve VPN access before connecting.

## Current next steps

1. Have the repository owner configure the existing matching Android signing keystore and credentials as GitHub Actions secrets (starting with `APP_KEYSTORE_BASE64`), then rerun `build.yml` for `v2.4.9.9`. Do not retrieve signing material from public repositories or switch to a different key.
2. Verify the stable release and APK assets after signing succeeds.
3. Install on a physical Android device and test sequential probing, cutoff/cancellation, report upload, delay sorting, best-server selection, and Android's VPN permission/connect flow on Irancell cellular data.
4. Inspect the current Windows v2rayN repository and the Hub API before implementing its three send buttons and group-level confirmation. Add tests for counts, confirmation, unavailable operator verification, and preventing raw-config upload.
5. Keep this recap current when release status, implementation status, or validation results change.
