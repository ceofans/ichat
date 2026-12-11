import { clientAddress } from "./request-security.mjs";
import { relayHeaders } from "./relay-proof.mjs";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { WebSocketServer, WebSocket } from "ws";

export async function startRelayNode() {
  const hubUrl = (process.env.HUB_URL || "https://ichat.cool").replace(/\/+$/, "");
  const nodeName = process.env.NODE_NAME || "Community Relay";
  const nodeRegion = process.env.NODE_REGION || "Global";
  const publicUrl = (process.env.NODE_PUBLIC_URL || "").replace(/\/+$/, "");
  const tokenFile = process.env.NODE_TOKEN_FILE || "/tmp/ichat-relay-token";
  const port = Number(process.env.PORT || 18761);
  const host = process.env.BIND_HOST || "0.0.0.0";
  const version = "relay-2";

  let nodeToken = process.env.NODE_TOKEN || "";
  if (!nodeToken) {
    try {
      nodeToken = (await readFile(tokenFile, "utf8")).trim();
    } catch {}
  }

  async function registerOrHeartbeat() {
    if (!publicUrl) return;
    try {
      if (!nodeToken) {
        const res = await fetch(`${hubUrl}/api/nodes/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: nodeName,
            region: nodeRegion,
            url: publicUrl,
            version,
          }),
          signal: AbortSignal.timeout(10000),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.nodeToken) {
          nodeToken = data.nodeToken;
          await mkdir(dirname(tokenFile), { recursive: true }).catch(() => {});
          await writeFile(tokenFile, nodeToken, { mode: 0o600 }).catch(() => {});
          console.error(
            JSON.stringify({
              event: "relay_registered",
              id: data.id,
              status: data.status,
              hub: hubUrl,
            }),
          );
        }
        return;
      }
      const res = await fetch(`${hubUrl}/api/nodes/heartbeat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-iChat-Node-Token": nodeToken,
        },
        body: JSON.stringify({ version }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        console.error(
          JSON.stringify({ event: "relay_heartbeat", status: data.status }),
        );
      }
    } catch {
      console.error(JSON.stringify({ event: "relay_heartbeat_failed" }));
    }
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: 65536 });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://relay.local");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-iChat-Display-Mode");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return res.end();
    }
    if (url.pathname === "/ping" || url.pathname === "/healthz") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      return res.end(
        JSON.stringify({
          ok: true,
          role: "relay",
          name: nodeName,
          region: nodeRegion,
          hub: hubUrl,
          ts: Date.now(),
        }),
      );
    }

    res.writeHead(404);
    res.end();
  });

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {});
    const channel = req.url;
    const ticket = /^ichat-ticket-([0-9a-f]{64})$/.exec(req.headers["sec-websocket-protocol"] || "")?.[1];
    if (!["/ws","/live"].includes(channel) || req.headers.origin !== hubUrl || !nodeToken || !ticket) {
      return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    }
    const upstream = new WebSocket(hubUrl.replace(/^http/, "ws") + channel, {
      headers: { origin:hubUrl, ...relayHeaders(nodeToken,channel,ticket,clientAddress(req)) },
      maxPayload:65536, handshakeTimeout:8000
    });
    socket.once("close", () => upstream.terminate());
    upstream.once("error", () => socket.destroy());
    upstream.once("open", () => {
      if (socket.destroyed) return upstream.terminate();
      wss.handleUpgrade(req, socket, head, (client) => {
        const bridge = (source, target) => {
          source.on("message", (data,binary) => {
            if (target.readyState === WebSocket.OPEN && target.bufferedAmount < 262144)
              target.send(data, {binary});
            else source.terminate();
          });
          source.on("error", () => target.terminate());
          source.on("close", (code) => {
            if (target.readyState === WebSocket.OPEN) target.close(code === 4001 ? 4001 : 1001);
          });
        };
        bridge(client,upstream);
        bridge(upstream,client);
      });
    });
  });

  server.listen(port, host, () => {
    console.error(
      JSON.stringify({
        event: "relay_started",
        name: nodeName,
        region: nodeRegion,
        hub: hubUrl,
        port,
      }),
    );
    void registerOrHeartbeat();
    setInterval(() => void registerOrHeartbeat(), 45000).unref();
  });
}
