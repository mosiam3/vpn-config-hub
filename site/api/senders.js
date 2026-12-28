"use strict";

const report = require("./report");

function cors(res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "content-type, x-admin-token");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
}

function tokenFrom(req) {
  return String(
    req.headers["x-admin-token"] ||
      (req.query && req.query.token) ||
      (req.body && req.body.token) ||
      "",
  ).trim();
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") return res.status(405).json({ error: "use GET" });

  const expected = report.adminToken();
  if (!expected) return res.status(503).json({ error: "admin token not configured" });
  if (tokenFrom(req) !== expected) return res.status(401).json({ error: "unauthorized" });

  let query;
  try {
    query = await report.getQuery();
  } catch (error) {
    return res.status(503).json({ error: "storage not ready", detail: error.message });
  }

  try {
    const limit = (req.query && req.query.limit) || 50;
    const senders = await report.listSenders(query, limit);
    const blocked = await report.listBlocked(query, 200);
    return res.status(200).json({ ok: true, senders, blocked });
  } catch (error) {
    return res.status(500).json({ error: "could not load senders", detail: error.message });
  }
};
