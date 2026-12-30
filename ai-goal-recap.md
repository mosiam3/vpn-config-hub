# AI Goal Recap

This file records the product goals and implementation constraints for the next agent working on VPN Config Hub and its related client projects.

## Product direction

VPN Config Hub is a public-facing dashboard for collecting, testing, and presenting VPN configurations and their measured performance. It is not a replacement for the discontinued desktop/mobile VPN app. The user is interested in keeping the dashboard and its measurement integrations useful, while letting a client app use real test results to choose a responsive server.

## Dashboard work already published

The latest dashboard work is on both `main` and `feeds`:

- Show no more than five configurations initially, with a “See more” control for the rest.
- Make action buttons responsive and use available row width without overflowing the page.
- Remove the search bar and center the statistics and category rows.
- Replace unprofessional or AI-sounding Persian copy and remove unnecessary UX-draft artifacts.

Keep these layout and copy decisions intact unless the user requests a change.

## Android v2rayNG direction

The user wants an opt-in, low-impact Android workflow that uses the phone's own Irancell mobile-data allowance between 2:00 and 7:00 a.m. Tehran time:

- Test one configuration at a time, rather than running a concurrent batch that can slow an older phone.
- Test the selected subscription/group, order results by measured delay, and request a connection to the fastest successful configuration.
- Allow a manual “test all and connect” action in Settings, plus an opt-in automatic scan when the app is opened during the test window.
- Share results with Hub using hashed configuration identifiers, not raw configuration strings.
- Ask Android's existing VPN permission flow to connect; the app cannot silently grant that OS-level permission.

Implementation of this flow was pushed to `mosiam3/v2rayNG-custom` on `master` as commit `254d1932` and requests a `v2.4.9.9` release. Check the Actions run and release status before telling the user it is available. No physical-device or Irancell-network test has been performed.

Important limits to communicate:

- Carrier identity is not verified by the app. The user must ensure an Irancell SIM is active and that the phone is using cellular data directly, not Wi-Fi or another VPN.
- The scan starts when the app is opened in the configured time window (or the manual Settings action is used); it does not independently wake the app at 2:00 a.m.
- Probes are sequential and the scan stops starting new tests before 7:00 a.m. Large groups may not finish in one window.
- Reports are sent as rate-limited batches; if there is not enough time before the window closes, some results may remain unreported.

## Windows v2rayN integration request

The user previously requested a customized Windows v2rayN download link in the Hub footer and three in-client result-sharing buttons (ADSL, Irancell, and Hamrah Aval). Sharing should show only a concise source title and positive/negative ping counts, then ask for confirmation; do not require reviewing each configuration. Verify the operator only if the client can do so reliably; otherwise label it as user-selected/unverified. Check the current Windows fork and dashboard before claiming this is implemented.

## Working principles

- Do not revive the discontinued VPN app; the current client direction is the customized Android v2rayNG app.
- Preserve measured-delay sorting and sequential probing as explicit product requirements.
- Be clear about what is tested on a real phone/network versus what is only covered by CI.
- Do not claim Irancell verification, complete overnight scans, or automatic Android VPN permission that the platform cannot guarantee.
