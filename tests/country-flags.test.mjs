import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const dashboard = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
const countryLabelSource = dashboard.match(/function countryLabel\(country\) \{[\s\S]*?\n\}/)?.[0];
assert.ok(countryLabelSource, "countryLabel helper exists in the dashboard");
const ageWindowSource = dashboard.match(/function ageWindowMs\(value\) \{[\s\S]*?\n\}/)?.[0];
const categoryFilteredSource = dashboard.match(/function categoryFiltered\(\) \{[\s\S]*?\n\}/)?.[0];
const statusCountsSource = dashboard.match(/function statusCounts\(configs\) \{[\s\S]*?\n\}/)?.[0];
assert.ok(ageWindowSource && categoryFilteredSource && statusCountsSource, "category statistics helpers exist in the dashboard");

const context = vm.createContext({});
vm.runInContext(`${countryLabelSource}\nglobalThis.countryLabel = countryLabel;`, context);

const now = 10_000_000_000;
const statsContext = vm.createContext({
  AGE_UNIT_MS: { h: 3600000, d: 86400000, w: 604800000 },
  ALL: [
    { status: "stable", healthy: true, protocol: "vless", country: "DE", sourceChannel: "@a", lastSeenAt: now - 3600000 },
    { status: "unstable", healthy: true, protocol: "trojan", country: "NL", sourceChannel: "@a", lastSeenAt: now - 30 * 3600000 },
    { status: "unstable", healthy: false, protocol: "trojan", country: "NL", sourceChannel: "@b", lastSeenAt: now - 2 * 3600000 },
    { status: "dead", healthy: false, protocol: "ss", country: "DE", sourceChannel: "@b", lastSeenAt: now - 3 * 3600000 },
    { status: "untested", healthy: false, protocol: "vless", country: "US", sourceChannel: "@c", lastSeenAt: now - 3600000 },
  ],
  state: { timeWindow: "all", protocol: "all", country: "all", source: "all", statuses: ["healthy"] },
  Date: { now: () => now },
  statusFor: (config) => config.status,
  healthyFor: (config) => config.healthy,
});
vm.runInContext(
  `${ageWindowSource}\n${categoryFilteredSource}\n${statusCountsSource}\n` +
  "globalThis.categoryCounts = () => JSON.stringify(statusCounts(categoryFiltered()));",
  statsContext,
);

test("country labels include a flag emoji and retain the country code", () => {
  for (const [code, expected] of Object.entries({
    AT: "🇦🇹 AT",
    BE: "🇧🇪 BE",
    BR: "🇧🇷 BR",
    CA: "🇨🇦 CA",
    CH: "🇨🇭 CH",
    UK: "🇬🇧 UK",
  })) {
    assert.equal(context.countryLabel(code), expected);
  }
});

test("invalid country codes do not produce a misleading flag", () => {
  assert.equal(context.countryLabel("invalid"), "??");
});

test("dashboard uses its bundled Vazirmatn font for text and controls", () => {
  const fontUrl = new URL("../site/assets/fonts/Vazirmatn-VF.woff2", import.meta.url);
  assert.ok(existsSync(fontUrl));
  assert.match(dashboard, /font-family:"Vazirmatn",system-ui/);
  assert.match(dashboard, /button,input,select,textarea\{font-family:inherit\}/);
});

test("custom time window accepts typed digits and uses centered Persian unit labels", () => {
  assert.match(dashboard, /id="customTimeValue" type="text" inputmode="numeric"/);
  assert.match(dashboard, /class="dropdown-custom-apply"[^>]*>\+<\/button>/);
  assert.match(dashboard, /timeUnitHour:"ساعت", timeUnitDay:"روز", timeUnitWeek:"هفته"/);
  assert.match(dashboard, /\.dropdown-custom-row select\{appearance:none;[^}]*text-align:center;text-align-last:center/);
});

test("status counts follow category filters but not status-tile selections", () => {
  const counts = () => JSON.parse(statsContext.categoryCounts());
  assert.deepEqual(counts(), { all: 5, healthy: 2, stable: 1, unstable: 2, dead: 1, untested: 1 });

  statsContext.state.protocol = "trojan";
  assert.deepEqual(counts(), { all: 2, healthy: 1, stable: 0, unstable: 2, dead: 0, untested: 0 });

  statsContext.state.protocol = "all";
  statsContext.state.source = "@a";
  assert.deepEqual(counts(), { all: 2, healthy: 2, stable: 1, unstable: 1, dead: 0, untested: 0 });

  statsContext.state.source = "all";
  statsContext.state.country = "DE";
  statsContext.state.statuses = ["dead"];
  assert.deepEqual(counts(), { all: 2, healthy: 1, stable: 1, unstable: 0, dead: 1, untested: 0 });

  statsContext.state.country = "all";
  statsContext.state.timeWindow = "1d";
  assert.deepEqual(counts(), { all: 4, healthy: 1, stable: 1, unstable: 1, dead: 1, untested: 1 });
});
