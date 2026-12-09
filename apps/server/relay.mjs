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
  const version = "relay-1.0";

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

    // Transparent encrypted reverse proxy to Hub
    try {
      const target = hubUrl + url.pathname + url.search;
      const chunks = [];
      if (req.method !== "GET" && req.method !== "HEAD") {
        let size = 0;
        for await (const c of req) {
          size += c.length;
          if (size > 11 * 1024 * 1024) {
            res.writeHead(413, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ error: "Payload too large" }));
          }
          chunks.push(c);
        }
      }
      const headers = new Headers();
      for (const h of ["content-type", "cookie", "x-ichat-display-mode"]) {
        if (req.headers[h]) headers.set(h, String(req.headers[h]));
      }
      headers.set("origin", hubUrl);
      const upstream = await fetch(target, {
        method: req.method,
        headers,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(60000),
      });
      const outHeaders = {};
      for (const [k, v] of upstream.headers.entries()) {
        if (!["transfer-encoding", "connection", "content-encoding"].includes(k)) {
          outHeaders[k] = v;
        }
      }
      res.writeHead(upstream.status, outHeaders);
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.end(buf);
    } catch {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "中继节点连接主枢纽失败" }));
    }
  });

  // Transparent encrypted WebSocket relay (/live)
  server.on("upgrade", (req, socket, head) => {
    if (req.url !== "/live" && req.url !== "/ws") {
      return socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    }
    const wsHub = hubUrl.replace(/^http/, "ws") + req.url;
    wss.handleUpgrade(req, socket, head, (client) => {
      const upstream = new WebSocket(wsHub, {
        headers: {
          origin: hubUrl,
          ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}),
        },
      });
      const closeBoth = () => {
        if (client.readyState === WebSocket.OPEN) client.close();
        if (upstream.readyState === WebSocket.OPEN) upstream.close();
      };
      client.on("message", (data, isBinary) => {
        if (upstream.readyState === WebSocket.OPEN) {
          upstream.send(data, { binary: isBinary });
        }
      });
      upstream.on("message", (data, isBinary) => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(data, { binary: isBinary });
        }
      });
      client.on("close", closeBoth);
      upstream.on("close", closeBoth);
      client.on("error", closeBoth);
      upstream.on("error", closeBoth);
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
