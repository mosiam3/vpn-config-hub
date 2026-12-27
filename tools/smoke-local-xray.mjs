// End-to-end smoke proof with NO external configs needed:
//   starts a local Xray VLESS server (127.0.0.1) → tester-style client
//   (built by the same buildXrayConfig the pipeline uses) → curls
//   generate_204 through the tunnel → expects HTTP 204.
// If this passes, the Xray version + outbound format + tester mechanics all work.
//
// Env: XRAY_BIN (default ./xray/xray)
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { buildXrayConfig } from "../runner/xray-config.mjs";

const run = promisify(execFile);
const XRAY = process.env.XRAY_BIN ?? "./xray/xray";
const UUID = "22222222-3333-4444-5555-666666666666";
const SERVER_PORT = 12443;
const SOCKS_PORT = 22081;

const serverCfg = {
  log: { loglevel: "warning" },
  inbounds: [{
    listen: "127.0.0.1", port: SERVER_PORT, protocol: "vless",
    settings: { clients: [{ id: UUID, email: "smoke@test" }], decryption: "none" },
  }],
  outbounds: [{ protocol: "freedom", tag: "direct" }],
};

const link = `vless://${UUID}@127.0.0.1:${SERVER_PORT}?security=none&type=tcp#local-smoke`;
const clientCfg = buildXrayConfig(link, SOCKS_PORT);

const tmp = mkdtempSync(path.join(os.tmpdir(), "xray-smoke-"));
const procs = [];
function start(name, cfg) {
  const file = path.join(tmp, `${name}.json`);
  writeFileSync(file, JSON.stringify(cfg));
  const p = spawn(XRAY, ["run", "-c", file], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  p.stdout.on("data", (d) => (log += d));
  p.stderr.on("data", (d) => (log += d));
  p.getLog = () => log;
  procs.push(p);
  return p;
}
function waitPort(port, ms = 8000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const attempt = () => {
      const s = net.connect(port, "127.0.0.1");
      s.once("connect", () => { s.destroy(); resolve(); });
      s.once("error", () => {
        s.destroy();
        if (Date.now() - t0 > ms) reject(new Error(`port ${port} never opened`));
        else setTimeout(attempt, 100);
      });
    };
    attempt();
  });
}

try {
  const server = start("server", serverCfg);
  const client = start("client", clientCfg);
  await waitPort(SERVER_PORT);
  await waitPort(SOCKS_PORT);

  const { stdout } = await run("curl", [
    "-sS", "-o", "/dev/null", "--socks5-hostname", `127.0.0.1:${SOCKS_PORT}`,
    "--connect-timeout", "6", "--max-time", "10", "-w", "%{http_code} %{time_total}",
    "https://www.gstatic.com/generate_204",
  ], { timeout: 15_000 });
  const [code, secs] = stdout.trim().split(" ");
  console.log(`smoke: HTTP ${code} in ${secs}s through local VLESS tunnel`);
  if (code !== "204") throw new Error(`expected 204, got ${code}`);
  console.log("SMOKE PASS: Xray server+client, outbound build, SOCKS probe all work.");
} catch (e) {
  console.error(`SMOKE FAIL: ${e.message}`);
  for (const p of procs) if (p.getLog) console.error("--- xray log ---\n" + p.getLog().slice(-2000));
  process.exitCode = 1;
} finally {
  for (const p of procs) p.kill("SIGKILL");
  rmSync(tmp, { recursive: true, force: true });
}
