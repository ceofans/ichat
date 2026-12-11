import { isIP } from "node:net";

const normalize = (ip) => ip?.replace(/^::ffff:(?=\d+\.)/, "");
const approvedPeers = new Set((process.env.TRUST_PROXY_PEERS || "127.0.0.1,::1")
  .split(",").map((ip) => normalize(ip.trim())));

export function clientAddress(req) {
  const peer = normalize(req.socket.remoteAddress);
  const ip = req.headers["x-real-ip"];
  if (process.env.TRUST_PROXY === "1" && approvedPeers.has(peer) &&
      typeof ip === "string" && isIP(ip)) return normalize(ip);
  return peer || "unknown";
}

export function attemptMap() {
  const entries = new Map();
  setInterval(() => {
    for (const [key, entry] of entries) {
      if (entry.resetAt <= Date.now()) entries.delete(key);
    }
  }, 300000).unref();
  return entries;
}
