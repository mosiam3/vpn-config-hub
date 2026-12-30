import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const dashboard = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
const countryLabelSource = dashboard.match(/function countryLabel\(country\) \{[\s\S]*?\n\}/)?.[0];
assert.ok(countryLabelSource, "countryLabel helper exists in the dashboard");

const context = vm.createContext({});
vm.runInContext(`${countryLabelSource}\nglobalThis.countryLabel = countryLabel;`, context);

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
