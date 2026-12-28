"use strict";

const report = require("./report");

function cors(res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "content-type, x-admin-token");
  res.setHeader("Access-Control-Allow-Methods", "POST, DELETE, OPTIONS");
}

function tokenFrom(req, body) {
  return String(
    req.headers["x-admin-token"] ||
      (req.query && req.query.token) ||
      (body && body.token) ||
      "",
  ).trim();
}

function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body) {
    try { return JSON.parse(req.body); } catch { return null; }
  }
  return null;
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") return res.status(204).end();

  const body = readBody(req);
  const expected = report.adminToken();
  if (!expected) return res.status(503).json({ error: "admin token not configured" });
  if (tokenFrom(req, body) !== expected) return res.status(401).json({ error: "unauthorized" });

  let query;
  try {
    query = await report.getQuery();
  } catch (error) {
    return res.status(503).json({ error: "storage not ready", detail: error.message });
  }

  if (req.method === "POST") {
    if (!body) return res.status(400).json({ error: "body must be a JSON object" });
    try {
      const id = await report.blockSender(query, {
        senderHash: body.senderHash || body.sender_hash,
        ipHash: body.ipHash || body.ip_hash,
        reason: body.reason,
        expiresAt: body.expiresAt || body.expires_at,
      });
      return res.status(201).json({ ok: true, id });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  }

  if (req.method === "DELETE") {
    try {
      await report.unblockSender(query, {
        id: body?.id ?? (req.query && req.query.id),
        senderHash: body?.senderHash || body?.sender_hash || (req.query && req.query.senderHash),
        ipHash: body?.ipHash || body?.ip_hash || (req.query && req.query.ipHash),
      });
      return res.status(200).json({ ok: true });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  }

  return res.status(405).json({ error: "use POST or DELETE" });
};
