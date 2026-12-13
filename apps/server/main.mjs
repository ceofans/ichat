import { createServer } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { pagePolicy } from "./security-headers.mjs";
import { clientAddress } from "./request-security.mjs";
import { serveMovie } from "./media.mjs";
import { extname, relative, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import { people, uuid, isCode } from "../../packages/shared/demo.js";
import { pool, locked } from "./db.mjs";
import { loadSms } from "./sms.mjs";

if (process.env.NODE_ROLE === "relay") {
  const { startRelayNode } = await import("./relay.mjs");
  await startRelayNode();
} else {
const { checkBlobQuota } = await import("./blob-quota.mjs");
const { pushApi, deliver, fail } = await import("./push.mjs");
const { roomsApi, roster } = await import("./rooms.mjs");
const { loadAdmin, createAdminHandler } = await import("./admin.mjs");
const { handleNodePublicApi, issueRelayTicket, redeemRelayTicket } = await import("./nodes.mjs");
const { registerByEmail, loginByPassword, updateCredentials } = await import("./auth.mjs");

const origin = process.env.APP_ORIGIN || "http://127.0.0.1:18761";
const cookie = origin.startsWith("https:") ? "__Host-ichat" : "ichat-local";
const cookieFlags =
  "; Path=/; HttpOnly; SameSite=Strict" +
  (origin.startsWith("https:") ? "; Secure" : "");
const allowDemoAccounts = process.env.NODE_ENV !== "production" &&
  ["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname);
const sms = await loadSms();
const adminConfig = await loadAdmin();
const ttl = Number(process.env.MESSAGE_TTL_DAYS || 7);
if (!Number.isInteger(ttl) || ttl < 1 || ttl > 7)
  throw Error("MESSAGE_TTL_DAYS must be 1..7");
const sockets = new WebSocketServer({
  noServer: true,
  maxPayload: 2048,
  perMessageDeflate: false,
});
const signals = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false });
const probes = new WebSocketServer({ noServer: true, maxPayload: 128 });
function notifyRooms(accounts, type = "changed") {
  const targets = new Set(accounts);
  for (const ws of signals.clients) {
    if (targets.has(ws.session.account)) send(ws, { type });
  }
}
const log = (event) => console.error(JSON.stringify({ event }));
const hash = (text) => createHash("sha256").update(text).digest("hex");
// Previous releases only recognize plain token hashes for the two demo accounts.
const tokenHash = (secret) => (secret.startsWith("p.") ? "phone:" : "") + hash(secret);
const sessionHash = (req) =>
  tokenHash(
    (req.headers.cookie || "")
      .split(";")
      .map((t) => t.trim())
      .find((t) => t.startsWith(cookie + "="))
      ?.slice(cookie.length + 1) || "",
  );
const lookup = async (token) => {
  if (!allowDemoAccounts && !token.startsWith("phone:")) return;
  return (
    await pool.query(
      "SELECT s.account,s.device,s.expires,a.uid,a.email,(a.password_hash IS NOT NULL) AS has_password FROM demo_sessions s LEFT JOIN auth_accounts a ON a.account=s.account WHERE s.token_hash=$1 AND s.expires>now()",
      [token],
    )
  ).rows[0];
};
function dropSockets(device) {
  for (const ws of [...sockets.clients, ...signals.clients])
    if (ws.session.device === device) ws.close(4001, "session ended");
}
async function startSession(db, account, previous) {
  const prefix = Object.hasOwn(people, account) ? "" : "p.";
  const secret = prefix + randomBytes(32).toString("hex");
  const old = await db.query(
    "DELETE FROM demo_sessions WHERE account=$1 OR token_hash=$2 RETURNING device", [account, previous]);
  const row = await db.query(
    "INSERT INTO demo_sessions(account,token_hash,device,expires) VALUES($1,$2,$3,now()+interval '30 days') RETURNING account,device,expires,(SELECT uid FROM auth_accounts WHERE account=$1) AS uid,(SELECT email FROM auth_accounts WHERE account=$1) AS email,(SELECT password_hash IS NOT NULL FROM auth_accounts WHERE account=$1) AS has_password",
    [account, tokenHash(secret), randomUUID()]);
  return { secret, old: old.rows, session: row.rows[0] };
}
async function readRaw(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw fail(413, "文件超过 10 MB 限制");
    chunks.push(chunk);
  }
  if (!size) throw fail(400, "文件内容为空");
  return Buffer.concat(chunks);
}
async function readJson(req, limit = 8192) {
  if (!req.headers["content-type"]?.startsWith("application/json"))
    throw fail(415, "需要 JSON");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw fail(413, "请求过大");
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw Error();
    return value;
  } catch {
    throw fail(400, "请求格式错误");
  }
}
const dist = new URL("../../dist/", import.meta.url);
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webmanifest": "application/manifest+json",
};
const staticFiles = new Map();
for (const file of await readdir(dist, {
  recursive: true,
  withFileTypes: true,
})) {
  if (!file.isFile() || !types[extname(file.name)]) continue;
  const full = join(file.parentPath, file.name);
  staticFiles.set(
    "/" + relative(fileURLToPath(dist), full).split(sep).join("/"),
    full,
  );
}
const send = (ws, obj) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
};
const dirty = () => {
  for (const ws of sockets.clients) send(ws, { type: "changed" });
};
const handleAdminApi = createAdminHandler({
  adminConfig,
  origin,
  getOnlineAccounts: () => {
    const set = new Set();
    for (const ws of signals.clients) {
      if (ws.readyState === WebSocket.OPEN && ws.session?.account) {
        set.add(ws.session.account);
      }
    }
    return set;
  },
  dropUserSockets: dropSockets,
  readJson,
});
async function handle(req, res) {
  const url = new URL(req.url, origin);
  const path = url.pathname,
    method = req.method,
    token = sessionHash(req);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "microphone=(self), camera=(self), geolocation=()");
  if (path === "/access") {
    const next = url.searchParams.get("next");
    const destination = ["/push", "/install"].includes(next) ? next : "/";
    // An explicit empty fragment prevents old invite tokens following the redirect.
    res.writeHead(303, { Location: destination + "#" });
    return res.end();
  }
  if (path === "/api/login" && !allowDemoAccounts) throw fail(404, "接口不存在");
  const json = (data) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(data));
  };
  if (path === "/healthz") {
    await pool.query("SELECT 1");
    return json({ service: "ichat", database: "ok" });
  }
  if (path === "/ping" || path === "/api/nodes" || path.startsWith("/api/nodes/")) {
    const handled = await handleNodePublicApi(
      req,
      res,
      path,
      method,
      readJson,
      origin,
      (r, code, data) => {
        r.writeHead(code, { "Content-Type": "application/json" });
        r.end(JSON.stringify(data));
      },
    );
    if (handled !== false) return;
  }
  if (!path.startsWith("/api/")) {
    const file = staticFiles.get(
      ["/", "/push", "/install"].includes(path)
        ? "/index.html"
        : path === "/admin" || path === "/admin/"
          ? "/admin.html"
          : path,
    );
    if (!file || !["GET", "HEAD"].includes(method))
      throw fail(404, "页面不存在");
    if (extname(file) === ".html" || path === "/sw.js") {
      let relays = [];
      if (file === staticFiles.get("/index.html")) {
        const nodes = await pool.query("SELECT url FROM relay_nodes WHERE status='approved' AND version='relay-2' AND last_seen>now()-interval '3 minutes' ORDER BY id LIMIT 100").catch(() => ({rows:[]}));
        relays = nodes.rows.map((n) => n.url);
      }
      res.setHeader("Content-Security-Policy", pagePolicy(path, origin, relays));
    }
    res.setHeader("Content-Type", types[extname(file)]);
    if (path.startsWith("/assets/") || path.startsWith("/landing/"))
      res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    if (extname(file) === ".mp4") return serveMovie(req, res, file);
    return res.end(method === "HEAD" ? undefined : await readFile(file));
  }
  if (path.startsWith("/api/admin/")) {
    if (method === "POST" && req.headers.origin !== origin)
      throw fail(403, "请求来源不符");
    return await handleAdminApi(req, res, path, method, (r, code, data) => {
      r.writeHead(code, { "Content-Type": "application/json" });
      r.end(JSON.stringify(data));
    });
  }
  let body = {};
  if (path === "/api/rooms/blob" && method === "POST") {
    if (req.headers.origin !== origin) throw fail(403, "请求来源不符");
    const s = await lookup(token);
    if (!s) throw fail(401, "请重新登录");
    const room = url.searchParams.get("room") || "";
    const members = await roster(pool, room, s.account);
    const targets = members.map((x) => x.account).filter((x) => x !== s.account);
    if (!targets.length) throw fail(409, "没有接收人");
    const declared = Number(req.headers["content-length"] || 1);
    await checkBlobQuota(pool, s.account, declared);
    const data = await readRaw(req, 10.6 * 1024 * 1024);
    const id = randomUUID();
    await locked(async (db) => {
      await checkBlobQuota(db, s.account, data.length);
      const currentMembers = await roster(db, room, s.account);
      const pending = currentMembers.map((m) => m.account).filter((a) => a !== s.account);
      if (!pending.length) throw fail(409, "没有接收人");
      await db.query(
        "INSERT INTO chat_blobs(id,room,sender,data,pending,expires) VALUES($1,$2,$3,$4,$5,now()+$6*interval '1 day')",
        [id, room, s.account, data, pending, ttl]);
      await db.query("INSERT INTO blob_upload_usage(id,sender,bytes) VALUES($1,$2,$3)", [id,s.account,data.length]);
    }, "blob:" + s.account);
    return json({ id });
  }
  if (path.startsWith("/api/rooms/blob/") && method === "GET") {
    const s = await lookup(token);
    if (!s) throw fail(401, "请重新登录");
    const id = path.slice("/api/rooms/blob/".length);
    if (!uuid.test(id)) throw fail(400, "文件编号无效");
    const r = await pool.query(
      `SELECT b.data FROM chat_blobs b JOIN chat_members m ON m.room=b.room AND m.account=$2
       WHERE b.id=$1 AND b.expires>now()`,
      [id, s.account],
    );
    if (!r.rowCount) throw fail(404, "文件已清理或不存在");
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Length", String(r.rows[0].data.length));
    return res.end(r.rows[0].data);
  }
  if (path.startsWith("/api/rooms/blob/") && path.endsWith("/ack") && method === "POST") {
    if (req.headers.origin !== origin) throw fail(403, "请求来源不符");
    const s = await lookup(token);
    if (!s) throw fail(401, "请重新登录");
    const id = path.slice("/api/rooms/blob/".length, -4);
    if (!uuid.test(id)) throw fail(400, "文件编号无效");
    await pool.query(
      `UPDATE chat_blobs SET pending=array_remove(pending,$2) WHERE id=$1 AND $2=ANY(pending)`,
      [id, s.account],
    );
    await pool.query("DELETE FROM chat_blobs WHERE id=$1 AND cardinality(pending)=0", [id]);
    return json({});
  }
  if (method === "POST") {
    if (req.headers.origin !== origin) throw fail(403, "请求来源不符");
    if (path.startsWith("/api/sms/") && req.headers["x-ichat-display-mode"] !== "standalone")
      throw fail(403, "请从已安装的 iChat 图标打开后登录");
    if (path === "/api/rooms/post" && !(await lookup(token))) throw fail(401, "请重新登录");
    const limit =
      path === "/api/rooms/post"
        ? 550000
        : path === "/api/rooms/profile"
          ? 65536
          : 8192;
    body = await readJson(req, limit);
  }
  if (path.startsWith("/api/sms/") && !sms) throw fail(503, "短信验证尚未配置");
  if (path === "/api/sms/send" && method === "POST") {
    const address = clientAddress(req);
    return json(await sms.issue(body, address));
  }
  if (
    method === "POST" &&
    (path === "/api/login" ||
      path === "/api/sms/verify" ||
      path === "/api/auth/register" ||
      path === "/api/auth/login")
  ) {
    const begin = (db, account) => startSession(db, account, token);
    const address = clientAddress(req);
    let result;
    if (path === "/api/login") {
      if (typeof body.account !== "string" || !Object.hasOwn(people, body.account)) throw fail(400, "请选择测试账号");
      result = await locked((db) => begin(db, body.account), "account:" + body.account);
    } else if (path === "/api/sms/verify") {
      result = await sms.verify(body, begin);
    } else if (path === "/api/auth/register") {
      result = await registerByEmail(body, address, begin);
    } else {
      result = await loginByPassword(body, address, begin);
    }
    result.old.forEach((s) => dropSockets(s.device));
    res.setHeader(
      "Set-Cookie",
      cookie + "=" + result.secret + cookieFlags + "; Max-Age=2592000",
    );
    return json(result.session);
  }
  const s = await lookup(token);
  if (!s) throw fail(401, "请重新登录");
  if (path === "/api/relay-ticket" && method === "POST") return json(await issueRelayTicket(token, body));
  if (path === "/api/session" && method === "GET") return json(s);
  if (path === "/api/auth/credentials" && method === "POST") {
    return json(await updateCredentials(s.account, body));
  }
  if (path === "/api/logout" && method === "POST") {
    await pool.query("DELETE FROM demo_sessions WHERE token_hash=$1", [token]);
    dropSockets(s.device);
    res.setHeader("Set-Cookie", cookie + "=" + cookieFlags + "; Max-Age=0");
    return json({});
  }
  if (path.startsWith("/api/rooms/")) return json(await roomsApi(path.slice(11), method, body, s, notifyRooms, ttl, sms?.phoneTag));
  if (path.startsWith("/api/push/"))
    return json(await pushApi(path.slice(10), method, body, s));
  throw fail(404, "接口不存在");
}
const server = createServer((req, res) =>
  handle(req, res).catch((e) => {
    if (!e.status) log("http_request_failed");
    if (!res.headersSent)
      res.writeHead(e.status || 500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: e.status ? e.message : "服务暂不可用" }));
  }),
);
server.on("upgrade", async (req, socket, head) => {
  socket.on("error", () => {});
  const deny = (status) =>
    socket.end("HTTP/1.1 " + status + "\r\nConnection: close\r\n\r\n");
  try {
    if (
      req.url === "/ws-check" &&
      (!req.headers.origin || req.headers.origin === origin)
    ) {
      return probes.handleUpgrade(req, socket, head, (ws) =>
        ws.send("ichat-environment-ready", () => ws.close(1000)),
      );
    }
    if (req.headers.origin !== origin) return deny("403 Forbidden");
    if (req.url !== "/ws" && req.url !== "/live") return deny("404 Not Found");
    const isRelay = req.headers["x-ichat-relay-ticket"] !== undefined || req.headers["x-ichat-relay-proof"] !== undefined;
    const relay = isRelay ? await redeemRelayTicket(req.headers, req.url) : undefined;
    if (isRelay && !relay) return deny("401 Unauthorized");
    const token = isRelay ? relay.session_hash : sessionHash(req);
    const session = await lookup(token);
    if (!session) return deny("401 Unauthorized");
    const signaling = req.url === "/live";
    if (!signaling && !Object.hasOwn(people, session.account)) return deny("403 Forbidden");
    (signaling ? signals : sockets).handleUpgrade(req, socket, head, (ws) => {
      ws.relayId = relay?.id;
      ws.session = session;
      ws.token = token;
      ws.alive = true;
      ws.on("error", () => {});
      ws.on("pong", () => {
        ws.alive = true;
      });
      let chain = Promise.resolve(),
        queued = 0,
        windowStart = Date.now(),
        count = 0;
      ws.on("message", (data, binary) => {
        if (Date.now() - windowStart > 10000) {
          windowStart = Date.now();
          count = 0;
        }
        if (binary || ++count > 300 || ++queued > 64) return ws.close(1008);
        chain = chain
          .then(async () => {
            if (!(await lookup(token))) return ws.close(4001);
            let msg;
            try {
              msg = JSON.parse(data);
            } catch {
              return ws.close(1008);
            }
            if (!signaling) return frame(ws, msg);
            if (msg?.type !== "rtc" || !uuid.test(msg.id) || typeof msg.to !== "string" ||
                !["offer","answer","ice","end","request","accept"].includes(msg.kind) ||
                !["audio","video","file"].includes(msg.mode)) throw fail(400,"信令格式无效");
            const members = await roster(pool,msg.room,session.account);
            if (members.length !== 2 || !members.some(x=>x.account===msg.to && x.account!==session.account))
              throw fail(403,"无效接收人");
            const target = [...signals.clients].find(x=>x.session.account===msg.to && x.readyState===WebSocket.OPEN);
            if (!target || !(await lookup(target.token))) return send(ws,{type:"absent",id:msg.id});
            send(target,{type:"rtc",room:msg.room,id:msg.id,from:session.account,kind:msg.kind,mode:msg.mode,data:msg.data});
          })
          .catch((e) => {
            if (!e.status) log("ws_frame_failed");
            ws.close(e.status ? 1008 : 1011);
          })
          .finally(() => {
            queued--;
          });
      });
      send(ws, { type: "ready", device: session.device });
    });
  } catch {
    deny("503 Service Unavailable");
  }
});
async function frame(ws, m) {
  const { account, device } = ws.session;
  if (m?.type === "sync" && Number.isSafeInteger(m.after) && m.after >= 0) {
    const r = await pool.query(
      "SELECT id,sender,device,code,seq::float8,created,expires FROM demo_messages WHERE seq>$1 AND expires>now() ORDER BY seq LIMIT 32",
      [m.after],
    );
    return send(ws, { type: "page", rows: r.rows, more: r.rowCount === 32 });
  }
  if (!uuid.test(m?.id)) throw fail(400, "无效消息");
  if (m.type === "send" && isCode(m.code)) {
    const row = await locked(async (db) => {
      const result = await db.query(
        "INSERT INTO demo_messages(id,sender,device,code,seq,expires) VALUES($1,$2,$3,$4,nextval('chat_changes'),now()+$5*interval '1 day') ON CONFLICT(id) DO NOTHING RETURNING id",
        [m.id, account, device, m.code, ttl],
      );
      if (!result.rowCount) {
        const prior = await db.query(
          "SELECT sender,code FROM demo_messages WHERE id=$1",
          [m.id],
        );
        if (
          prior.rows[0]?.sender !== account ||
          (prior.rows[0].code !== null && prior.rows[0].code !== m.code)
        )
          throw fail(409, "重复标识冲突");
        return prior.rows[0];
      }
      return { code: m.code };
    });
    send(ws, { type: "stored", id: m.id, delivered: row.code === null });
    dirty();
    return;
  }
  if (m.type === "ack") {
    const r = await locked((db) =>
      db.query(
        "UPDATE demo_messages SET code=NULL,seq=nextval('chat_changes') WHERE id=$1 AND sender<>$2 AND code IS NOT NULL AND expires>now()",
        [m.id, account],
      ),
    );
    if (r.rowCount) dirty();
    return;
  }
  throw fail(400, "仅支持预置测试短句");
}
await pool.query(
  "UPDATE push_trials SET transport='unknown' WHERE transport='sending'",
);
setInterval(
  () => deliver().catch(() => log("push_worker_failed")),
  1000,
).unref();
async function cleanup() {
  await pool.query("DELETE FROM sms_challenges WHERE created<=now()-interval '24 hours'");
  await pool.query("UPDATE sms_challenges SET code_tag=NULL WHERE code_tag IS NOT NULL AND created<=now()-interval '5 minutes'");
  await pool.query("DELETE FROM demo_sessions WHERE expires<=now()");
  await pool.query("DELETE FROM relay_tickets WHERE expires<=now()");
  await pool.query("DELETE FROM admin_sessions WHERE expires<=now()");
  await pool.query("DELETE FROM demo_messages WHERE expires<=now()");
  await pool.query("DELETE FROM chat_packets WHERE expires<=now()");
  await pool.query("DELETE FROM blob_upload_usage WHERE created<=now()-interval '1 hour'");
  await pool.query("DELETE FROM chat_blobs WHERE expires<=now()");
  await pool.query("DELETE FROM friend_attempts WHERE created<=now()-interval '1 hour'");
  await pool.query("DELETE FROM chat_invites WHERE expires<=now()");
  await pool.query(
    "DELETE FROM push_trials WHERE created<now()-interval '7 days'",
  );
}
await cleanup();
setInterval(() => cleanup().catch(() => log("cleanup_failed")), 60000).unref();
setInterval(async () => {
  for (const ws of [...sockets.clients,...signals.clients]) {
    try {
      if (!ws.alive) ws.terminate();
      else if (ws.relayId && !(await pool.query("SELECT 1 FROM relay_nodes WHERE id=$1 AND status='approved'", [ws.relayId])).rowCount) ws.close(1008);
      else if (!(await lookup(ws.token))) ws.close(4001);
      else {
        ws.alive = false;
        ws.ping();
      }
    } catch {
      ws.terminate();
    }
  }
}, 25000).unref();
server.listen(
  Number(process.env.PORT || 18761),
  process.env.BIND_HOST || "127.0.0.1",
);
}
