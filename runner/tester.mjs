// Real Xray-core tester: for one config, start an isolated Xray process with a
// local SOCKS inbound and push real HTTPS requests through the tunnel.
// A config only passes if at least 2 of 3 probes return HTTP 204 — a captive
// or spoofed page cannot fake that.
import { execFile, spawn } from "node:child_process";
import { writeFile, rm } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { buildXrayConfig } from "./xray-config.mjs";

const run = promisify(execFile);

const PROBES = [
  "https://www.gstatic.com/generate_204",
  "https://cp.cloudflare.com/generate_204",
  "https://www.gstatic.com/generate_204",
];

function waitPort(port, ms, isDead) {
  return new Promise((resolve) => {
    const start = Date.now();
    const attempt = () => {
      if (isDead() || Date.now() - start > ms) return resolve(false);
      const s = net.connect(port, "127.0.0.1");
      s.once("connect", () => { s.destroy(); resolve(true); });
      s.once("error", () => { s.destroy(); setTimeout(attempt, 80); });
    };
    attempt();
  });
}

async function probe(port, url) {
  try {
    const { stdout } = await run(
      "curl",
      ["-sS", "-o", "/dev/null", "--socks5-hostname", `127.0.0.1:${port}`,
       "--connect-timeout", "6", "--max-time", "9", "-w", "%{http_code} %{time_total}", url],
      { timeout: 12_000 },
    );
    const [code, secs] = stdout.trim().split(" ");
    if (code === "204") return Math.round(Number(secs) * 1000);
  } catch { /* failed probe */ }
  return null;
}

async function exitInfo(port) {
  try {
    const { stdout } = await run(
      "curl",
      ["-sS", "--socks5-hostname", `127.0.0.1:${port}`, "--max-time", "6",
       "https://ipwho.is/?fields=ip,country_code"],
      { timeout: 8000 },
    );
    const j = JSON.parse(stdout);
    return { country: j.country_code ?? null, exitIp: j.ip ?? null };
  } catch {
    return {};
  }
}

/**
 * Test one share link. Returns { ok, latencyMs?, country?, exitIp? }.
 * `port` must be unique per concurrent worker; `tmpDir` must exist.
 */
export async function testLink(link, { xrayBin, port, tmpDir }) {
  const fail = { ok: false };
  let cfg;
  try {
    cfg = buildXrayConfig(link, port);
  } catch {
    return fail;
  }
  const file = path.join(tmpDir, `client-${port}.json`);
  await writeFile(file, JSON.stringify(cfg));
  const proc = spawn(xrayBin, ["run", "-c", file], { stdio: "ignore" });
  let dead = false;
  proc.once("exit", () => (dead = true));
  proc.once("error", () => (dead = true));
  try {
    if (!(await waitPort(port, 4000, () => dead))) return fail;
    const times = [];
    for (const url of PROBES) {
      const ms = await probe(port, url);
      if (ms != null) times.push(ms);
    }
    if (times.length < 2) return fail;
    times.sort((a, b) => a - b);
    const latencyMs = times[Math.floor(times.length / 2)];
    return { ok: true, latencyMs, ...(await exitInfo(port)) };
  } finally {
    proc.kill("SIGKILL");
    rm(file, { force: true }).catch(() => {});
  }
}
