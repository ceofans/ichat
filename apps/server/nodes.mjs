import { createHash, randomBytes, randomUUID } from "node:crypto";
import { verifiedRelayAddress } from "./relay-proof.mjs";
import { attemptMap } from "./request-security.mjs";
import { uuid } from "../../packages/shared/demo.js";
import { pool } from "./db.mjs";
import { fail } from "./push.mjs";

const hash = (v) => createHash("sha256").update(v).digest("hex");

function normalizeNodeUrl(raw) {
  if (typeof raw !== "string") throw fail(400, "节点地址无效");
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    throw fail(400, "节点地址格式错误");
  }
  if (u.protocol !== "https:") {
    throw fail(400, "节点地址必须以 https:// 开头");
  }
  if (u.username || u.password) throw fail(400, "节点地址不能包含凭据");
  return u.origin;
}

function cleanField(v, max, label) {
  if (typeof v !== "string") throw fail(400, label + "无效");
  const s = v.trim();
  if (!s || s.length > max || /[\u0000-\u001f\u007f]/.test(s)) {
    throw fail(400, label + "无效");
  }
  return s;
}

export async function handleNodePublicApi(req, res, path, method, readJson, origin, sendJson) {
  if (path === "/ping" && (method === "GET" || method === "HEAD")) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store");
    if (method === "HEAD") {
      res.writeHead(200);
      return res.end();
    }
    return sendJson(res, 200, {
      ok: true,
      role: "hub",
      name: process.env.NODE_NAME || "主枢纽节点",
      region: process.env.NODE_REGION || "HK",
      ts: Date.now(),
    });
  }

  if (path === "/api/nodes" && method === "GET") {
    const { rows } = await pool.query(
      `SELECT id, name, region, url, version, last_seen
       FROM relay_nodes
       WHERE status = 'approved' AND version='relay-2' AND url LIKE 'https://%' AND last_seen > now() - interval '3 minutes'
       ORDER BY region ASC, name ASC`,
    );
    return sendJson(res, 200, {
      hub: {
        id: "hub",
        name: process.env.NODE_NAME || "iChat 官方主枢纽",
        region: process.env.NODE_REGION || "HK",
        url: origin,
        primary: true,
      },
      relays: rows.map((r) => ({
        id: r.id,
        name: r.name,
        region: r.region,
        url: r.url,
        version: r.version,
        lastSeen: r.last_seen,
        primary: false,
      })),
    });
  }

  if (path === "/api/nodes/register" && method === "POST") {
    const body = await readJson(req, 4096);
    const name = cleanField(body.name, 48, "节点名称");
    const region = cleanField(body.region, 24, "节点区域");
    const url = normalizeNodeUrl(body.url);
    const version =
      typeof body.version === "string" ? body.version.trim().slice(0, 32) : "";
    if (url === origin) throw fail(400, "不能将主枢纽地址注册为中继节点");

    const existing = await pool.query(
      "SELECT id, token_hash, status FROM relay_nodes WHERE url = $1",
      [url],
    );
    if (existing.rowCount) {
      const provided = String(req.headers["x-ichat-node-token"] || "");
      if (!provided || hash(provided) !== existing.rows[0].token_hash) {
        throw fail(409, "该节点地址已注册，请携带原有 NODE_TOKEN 发送心跳");
      }
      await pool.query(
        "UPDATE relay_nodes SET name=$2, region=$3, version=$4, last_seen=now() WHERE id=$1",
        [existing.rows[0].id, name, region, version],
      );
      return sendJson(res, 200, {
        id: existing.rows[0].id,
        status: existing.rows[0].status,
      });
    }

    const id = randomUUID();
    const token = randomBytes(24).toString("hex");
    await pool.query(
      `INSERT INTO relay_nodes(id, name, region, url, token_hash, status, version, last_seen)
       VALUES($1, $2, $3, $4, $5, 'pending', $6, now())`,
      [id, name, region, url, hash(token), version],
    );
    return sendJson(res, 201, {
      id,
      status: "pending",
      nodeToken: token,
      note: "已提交至主枢纽待审核，请妥善保存 nodeToken 用于后续心跳",
    });
  }

  if (path === "/api/nodes/heartbeat" && method === "POST") {
    const token = String(req.headers["x-ichat-node-token"] || "");
    if (!token) throw fail(401, "缺少节点凭据");
    const body = await readJson(req, 2048).catch(() => ({}));
    const version =
      typeof body.version === "string" ? body.version.trim().slice(0, 32) : "";
    const { rows } = await pool.query(
      `UPDATE relay_nodes
       SET last_seen = now(),
           version = CASE WHEN $2 <> '' THEN $2 ELSE version END
       WHERE token_hash = $1
       RETURNING id, status`,
      [hash(token), version],
    );
    if (!rows[0]) throw fail(401, "节点凭据无效");
    return sendJson(res, 200, {
      ok: true,
      id: rows[0].id,
      status: rows[0].status,
    });
  }

  return false;
}

export async function issueRelayTicket(sessionHash, body) {
  if (!uuid.test(body.node) || !["/live","/ws"].includes(body.channel)) throw fail(400,"连接参数无效");
  const ticket = randomBytes(32).toString("hex");
  const {rows} = await pool.query(`INSERT INTO relay_tickets(digest,session_hash,node,channel,expires)
    SELECT $1,$2,id,$4,now()+interval '30 seconds' FROM relay_nodes
    WHERE id=$3 AND status='approved' AND version='relay-2' AND url LIKE 'https://%' AND last_seen>now()-interval '3 minutes'
    ON CONFLICT(session_hash,channel) DO UPDATE SET digest=excluded.digest,node=excluded.node,expires=excluded.expires
    RETURNING (SELECT url FROM relay_nodes WHERE id=$3) AS url`,[hash(ticket),sessionHash,body.node,body.channel]);
  if (!rows.length) throw fail(409,"该中继暂不可用");
  return {ticket,url:rows[0].url};
}

const relayConnections = attemptMap();

export async function redeemRelayTicket(headers, channel) {
  const ticket = headers["x-ichat-relay-ticket"];
  if (!/^[0-9a-f]{64}$/.test(ticket)) return;
  const digest = hash(ticket);
  const active = await pool.query(`SELECT n.token_hash,n.id FROM relay_tickets t JOIN relay_nodes n ON t.node=n.id
    WHERE t.digest=$1 AND t.channel=$2 AND t.expires>now() AND n.status='approved' AND n.version='relay-2'`,[digest,channel]);
  const node = active.rows[0];
  if (!node) return;
  const ip = verifiedRelayAddress(node.token_hash,channel,headers);
  if (!ip) return;
  const addressKey = node.id + "/" + ip;
  const previous = relayConnections.get(addressKey);
  const budget = previous?.resetAt > Date.now() ? previous : {count:0,resetAt:Date.now()+60000};
  if (budget.count >= 120) return;
  budget.count++;
  relayConnections.set(addressKey,budget);
  const {rows} = await pool.query(`DELETE FROM relay_tickets t USING relay_nodes n
    WHERE t.digest=$1 AND t.channel=$2 AND t.expires>now() AND n.id=t.node AND n.id=$3
    AND n.status='approved' AND n.token_hash=$4 RETURNING t.session_hash,n.id`,[digest,channel,node.id,node.token_hash]);
  return rows[0];
}
