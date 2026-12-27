// Converts vless:// vmess:// trojan:// ss:// share links into an Xray outbound.
// Throws on anything we cannot represent (the config is then reported as failed).
// Uses the flat outbound `settings` format of Xray-core >= 26 (vnext/servers were removed).

const b64 = (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
const dec = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const list = (s) => (s ? String(s).split(",").map((x) => x.trim()).filter(Boolean) : undefined);

function buildStream(p) {
  let net = String(p.net || "tcp").toLowerCase();
  if (net === "raw") net = "tcp";
  if (net === "http") net = "h2";
  if (net === "splithttp") net = "xhttp";
  if (net === "mkcp") net = "kcp";
  if (net === "quic") throw new Error("quic transport unsupported");

  const s = { network: net };
  const security = String(p.security || "none").toLowerCase();

  if (security === "tls") {
    s.security = "tls";
    s.tlsSettings = {
      serverName: p.sni || p.host || p.address,
      fingerprint: p.fp || "chrome",
      ...(p.alpn ? { alpn: list(dec(p.alpn)) } : {}),
      ...(p.allowInsecure === "1" || p.allowInsecure === "true" ? { allowInsecure: true } : {}),
    };
  } else if (security === "reality") {
    if (!p.pbk) throw new Error("reality without public key");
    s.security = "reality";
    s.realitySettings = {
      serverName: p.sni || p.address,
      fingerprint: p.fp || "chrome",
      publicKey: p.pbk,
      shortId: p.sid || "",
      spiderX: p.spx ? dec(p.spx) : "",
    };
  }

  const path = p.path ? dec(p.path) : "";
  const host = p.host ? dec(p.host) : "";
  switch (net) {
    case "tcp":
      if (p.headerType === "http") {
        s.tcpSettings = {
          header: {
            type: "http",
            request: {
              version: "1.1",
              method: "GET",
              path: list(path || "/"),
              headers: { Host: list(host) ?? [], "User-Agent": ["Mozilla/5.0"], Connection: ["keep-alive"] },
            },
          },
        };
      }
      break;
    case "ws":
      s.wsSettings = { path: path || "/", ...(host ? { headers: { Host: host } } : {}) };
      break;
    case "grpc":
      s.grpcSettings = {
        serviceName: p.serviceName ? dec(p.serviceName) : path,
        multiMode: p.mode === "multi",
        ...(p.authority ? { authority: p.authority } : {}),
      };
      break;
    case "h2":
      s.httpSettings = { path: path || "/", ...(host ? { host: list(host) } : {}) };
      break;
    case "httpupgrade":
      s.httpupgradeSettings = { path: path || "/", ...(host ? { host } : {}) };
      break;
    case "xhttp":
      s.xhttpSettings = { path: path || "/", ...(host ? { host } : {}), mode: p.mode || "auto" };
      break;
    case "kcp":
      s.kcpSettings = { header: { type: p.headerType || "none" }, ...(p.seed ? { seed: p.seed } : {}) };
      break;
    default:
      throw new Error(`unsupported transport ${net}`);
  }
  return s;
}

function fromUrl(link, protocol) {
  const url = new URL(link);
  const address = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port);
  const user = dec(url.username);
  const q = Object.fromEntries(url.searchParams.entries());
  const stream = buildStream({
    ...q,
    net: q.type,
    security: q.security || (protocol === "trojan" ? "tls" : "none"),
    address,
  });
  if (protocol === "vless") {
    return {
      protocol: "vless",
      settings: { address, port, id: user, encryption: q.encryption || "none", ...(q.flow ? { flow: q.flow } : {}), level: 0 },
      streamSettings: stream,
    };
  }
  return {
    protocol: "trojan",
    settings: { address, port, password: user, level: 0 },
    streamSettings: stream,
  };
}

function fromVmess(link) {
  const j = JSON.parse(b64(link.slice("vmess://".length).split("#")[0]));
  const address = String(j.add);
  const stream = buildStream({
    net: j.net,
    security: j.tls === "tls" ? "tls" : "none",
    sni: j.sni,
    fp: j.fp,
    alpn: j.alpn,
    host: j.host,
    path: j.path,
    headerType: j.type,
    serviceName: j.path,
    mode: j.type === "multi" ? "multi" : undefined,
    address,
  });
  return {
    protocol: "vmess",
    settings: { address, port: Number(j.port), id: String(j.id), security: j.scy || "auto", level: 0 },
    streamSettings: stream,
  };
}

function fromSs(link) {
  let body = link.slice("ss://".length).split("#")[0].split("?")[0].replace(/\/$/, "");
  let method, password, hostport;
  const at = body.lastIndexOf("@");
  if (at >= 0) {
    const ui = body.slice(0, at);
    hostport = body.slice(at + 1);
    const d = ui.includes(":") ? dec(ui) : b64(ui);
    const c = d.indexOf(":");
    method = d.slice(0, c);
    password = d.slice(c + 1);
  } else {
    const d = b64(body);
    const a = d.lastIndexOf("@");
    hostport = d.slice(a + 1);
    const cred = d.slice(0, a);
    const c = cred.indexOf(":");
    method = cred.slice(0, c);
    password = cred.slice(c + 1);
  }
  const colon = hostport.lastIndexOf(":");
  const address = hostport.slice(0, colon).replace(/^\[|\]$/g, "");
  const port = Number(hostport.slice(colon + 1));
  if (!method || !password || !address || !port) throw new Error("bad shadowsocks link");
  return { protocol: "shadowsocks", settings: { address, port, method, password, level: 0 } };
}

export function buildOutbound(link) {
  const proto = link.slice(0, link.indexOf("://")).toLowerCase();
  switch (proto) {
    case "vless":
      return fromUrl(link, "vless");
    case "trojan":
      return fromUrl(link, "trojan");
    case "vmess":
      return fromVmess(link);
    case "ss":
      return fromSs(link);
    default:
      throw new Error(`unsupported protocol ${proto}`);
  }
}

export function buildXrayConfig(link, socksPort) {
  const outbound = buildOutbound(link);
  return {
    log: { loglevel: "none" },
    inbounds: [
      { tag: "in", listen: "127.0.0.1", port: socksPort, protocol: "socks", settings: { udp: false, auth: "noauth" } },
    ],
    outbounds: [{ ...outbound, tag: "proxy" }],
  };
}
