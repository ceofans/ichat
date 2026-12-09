import {
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pool } from "./db.mjs";
import { fail } from "./push.mjs";

const hash = (text) => createHash("sha256").update(text).digest("hex");
const attempts = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = attempts.get(ip);
  if (entry && now < entry.resetAt) {
    if (entry.count >= 6) throw fail(429, "登录尝试过多，请 15 分钟后再试");
  } else if (entry) {
    attempts.delete(ip);
  }
}

function recordFailure(ip) {
  const now = Date.now();
  const entry = attempts.get(ip);
  if (!entry || now >= entry.resetAt) {
    attempts.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
  } else {
    entry.count++;
  }
}

function verifyPassword(password, stored) {
  if (typeof password !== "string" || typeof stored !== "string") return false;
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, saltHex, keyHex] = parts;
  if (!/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(keyHex))
    return false;
  const derived = scryptSync(password, Buffer.from(saltHex, "hex"), 32);
  const expected = Buffer.from(keyHex, "hex");
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

export async function loadAdmin() {
  const file =
    process.env.ADMIN_FILE ||
    (process.env.CREDENTIALS_DIRECTORY &&
      join(process.env.CREDENTIALS_DIRECTORY, "admin.json"));
  if (!file) return null;
  try {
    const config = JSON.parse(await readFile(file, "utf8"));
    if (
      typeof config.username !== "string" ||
      !config.username.trim() ||
      typeof config.passwordHash !== "string" ||
      !config.passwordHash.startsWith("scrypt:")
    ) {
      throw Error("Invalid admin configuration");
    }
    return {
      username: config.username.trim(),
      passwordHash: config.passwordHash,
    };
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

export function createAdminHandler({
  adminConfig,
  origin,
  getOnlineAccounts,
  dropUserSockets,
  readJson,
}) {
  const cookieName = origin.startsWith("https:")
    ? "__Host-ichat-admin"
    : "ichat-admin-local";
  const cookieFlags =
    "; Path=/; HttpOnly; SameSite=Strict" +
    (origin.startsWith("https:") ? "; Secure" : "");

  function hashPassword(password) {
    const salt = randomBytes(16).toString("hex");
    const derived = scryptSync(password, Buffer.from(salt, "hex"), 32).toString(
      "hex",
    );
    return `scrypt:${salt}:${derived}`;
  }

  async function activePasswordHash() {
    const { rows } = await pool.query(
      "SELECT password_hash FROM admin_credentials WHERE username=$1",
      [adminConfig.username],
    );
    return rows[0]?.password_hash || adminConfig.passwordHash;
  }

  function readAdminToken(req) {
    const raw =
      (req.headers.cookie || "")
        .split(";")
        .map((t) => t.trim())
        .find((t) => t.startsWith(cookieName + "="))
        ?.slice(cookieName.length + 1) || "";
    return raw ? hash(raw) : "";
  }

  async function requireAdmin(req) {
    if (!adminConfig) throw fail(503, "后台尚未配置管理员凭据");
    const tokenHash = readAdminToken(req);
    if (!tokenHash) throw fail(401, "请先登录管理后台");
    const { rows } = await pool.query(
      "SELECT username, expires FROM admin_sessions WHERE token_hash=$1 AND expires>now()",
      [tokenHash],
    );
    if (!rows[0]) throw fail(401, "管理会话已失效，请重新登录");
    return { tokenHash, ...rows[0] };
  }

  return async function handleAdminApi(req, res, path, method, sendJson) {
    if (path === "/api/admin/session" && method === "GET") {
      if (!adminConfig) return sendJson(res, 200, { configured: false, authenticated: false });
      const tokenHash = readAdminToken(req);
      if (!tokenHash) return sendJson(res, 200, { configured: true, authenticated: false });
      const { rows } = await pool.query(
        "SELECT username, expires FROM admin_sessions WHERE token_hash=$1 AND expires>now()",
        [tokenHash],
      );
      if (!rows[0]) return sendJson(res, 200, { configured: true, authenticated: false });
      return sendJson(res, 200, {
        configured: true,
        authenticated: true,
        username: rows[0].username,
        expires: rows[0].expires,
      });
    }

    if (path === "/api/admin/login" && method === "POST") {
      if (!adminConfig) throw fail(503, "后台尚未配置管理员凭据");
      const ip =
        req.headers["x-real-ip"]?.toString() ||
        req.socket.remoteAddress ||
        "unknown";
      checkRateLimit(ip);
      const body = await readJson(req, 2048);
      const userOk =
        typeof body.username === "string" &&
        body.username.trim() === adminConfig.username;
      const passOk = verifyPassword(body.password, await activePasswordHash());
      if (!userOk || !passOk) {
        recordFailure(ip);
        throw fail(401, "管理员账号或密码错误");
      }
      attempts.delete(ip);
      const secret = randomBytes(32).toString("hex");
      await pool.query("DELETE FROM admin_sessions WHERE expires<=now()");
      await pool.query(
        "INSERT INTO admin_sessions(token_hash, username, expires) VALUES($1, $2, now() + interval '12 hours')",
        [hash(secret), adminConfig.username],
      );
      res.setHeader(
        "Set-Cookie",
        `${cookieName}=${secret}${cookieFlags}; Max-Age=43200`,
      );
      return sendJson(res, 200, { ok: true, username: adminConfig.username });
    }

    if (path === "/api/admin/logout" && method === "POST") {
      const tokenHash = readAdminToken(req);
      if (tokenHash) {
        await pool.query("DELETE FROM admin_sessions WHERE token_hash=$1", [
          tokenHash,
        ]);
      }
      res.setHeader("Set-Cookie", `${cookieName}=${cookieFlags}; Max-Age=0`);
      return sendJson(res, 200, { ok: true });
    }

    const admin = await requireAdmin(req);

    if (path === "/api/admin/password" && method === "POST") {
      const body = await readJson(req, 2048);
      const current = typeof body.currentPassword === "string" ? body.currentPassword : "";
      const next = typeof body.newPassword === "string" ? body.newPassword : "";
      if (!verifyPassword(current, await activePasswordHash())) {
        throw fail(400, "当前密码不正确");
      }
      if (next.length < 8 || next.length > 128) {
        throw fail(400, "新密码长度需为 8 至 128 位");
      }
      const nextHash = hashPassword(next);
      await pool.query(
        `INSERT INTO admin_credentials(username, password_hash, updated)
         VALUES($1, $2, now())
         ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash, updated=now()`,
        [admin.username, nextHash],
      );
      await pool.query(
        "DELETE FROM admin_sessions WHERE username=$1 AND token_hash<>$2",
        [admin.username, admin.tokenHash],
      );
      return sendJson(res, 200, { ok: true });
    }

    if (path === "/api/admin/overview" && method === "GET") {
      const onlineSet = getOnlineAccounts();
      const [
        { rows: [accStats] },
        { rows: [roomStats] },
        { rows: [smsStats] },
        { rows: [relayStats] },
        { rows: [blobStats] },
        { rows: users },
        { rows: relayNodes },
      ] = await Promise.all([
        pool.query(`
          SELECT
            count(*) FILTER (WHERE account NOT IN ('lin','yu'))::int AS total_users,
            count(*) FILTER (WHERE account NOT IN ('lin','yu') AND created >= date_trunc('day', now()))::int AS today_users,
            count(*) FILTER (WHERE account NOT IN ('lin','yu') AND created >= now() - interval '7 days')::int AS week_users,
            count(*) FILTER (WHERE account NOT IN ('lin','yu') AND EXISTS (
              SELECT 1 FROM demo_sessions s WHERE s.account = auth_accounts.account AND s.expires > now()
            ))::int AS active_sessions,
            count(*) FILTER (WHERE account NOT IN ('lin','yu') AND EXISTS (
              SELECT 1 FROM demo_sessions s JOIN push_subscriptions ps ON ps.device = s.device
              WHERE s.account = auth_accounts.account AND s.expires > now()
            ))::int AS push_enabled
          FROM auth_accounts
        `),
        pool.query(`
          SELECT
            count(*) FILTER (WHERE direct AND pair IS DISTINCT FROM 'lin/yu')::int AS direct_rooms,
            count(*) FILTER (WHERE NOT direct)::int AS group_rooms
          FROM chat_rooms
        `),
        pool.query(`
          SELECT
            count(*)::int AS sent_24h,
            count(*) FILTER (WHERE accepted)::int AS accepted_24h
          FROM sms_challenges
          WHERE created > now() - interval '24 hours'
        `),
        pool.query(`
          SELECT
            count(*) FILTER (WHERE content IS NOT NULL AND expires > now())::int AS pending_packets,
            coalesce(sum(length(content)) FILTER (WHERE content IS NOT NULL AND expires > now()), 0)::bigint AS pending_bytes
          FROM chat_packets
        `),
        pool.query(`
          SELECT
            count(*) FILTER (WHERE expires > now())::int AS pending_blobs,
            coalesce(sum(octet_length(data)) FILTER (WHERE expires > now()), 0)::bigint AS blob_bytes
          FROM chat_blobs
        `),
        pool.query(`
          SELECT
            a.account,
            a.uid,
            a.email,
            a.phone_masked,
            left(a.phone_tag, 10) AS phone_hash,
            a.created,
            a.last_login,
            p.alias,
            p.avatar,
            p.fingerprint,
            p.device AS profile_device,
            s.device AS session_device,
            s.expires AS session_expires,
            (ps.device IS NOT NULL) AS push_enabled,
            coalesce(ps.domain, '') AS push_domain,
            coalesce(rm.direct_count, 0)::int AS direct_count,
            coalesce(rm.group_count, 0)::int AS group_count
          FROM auth_accounts a
          LEFT JOIN chat_profiles p ON p.account = a.account
          LEFT JOIN demo_sessions s ON s.account = a.account AND s.expires > now()
          LEFT JOIN push_subscriptions ps ON ps.device = s.device
          LEFT JOIN (
            SELECT
              cm.account,
              count(*) FILTER (WHERE r.direct) AS direct_count,
              count(*) FILTER (WHERE NOT r.direct) AS group_count
            FROM chat_members cm
            JOIN chat_rooms r ON r.id = cm.room
            GROUP BY cm.account
          ) rm ON rm.account = a.account
          WHERE a.account NOT IN ('lin', 'yu')
          ORDER BY a.created DESC
          LIMIT 500
        `),
        pool.query(`
          SELECT id, name, region, url, status, version, last_seen, created
          FROM relay_nodes
          ORDER BY CASE status WHEN 'approved' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, created DESC
          LIMIT 100
        `),
      ]);

      const userList = users.map((u) => ({
        account: u.account,
        uid: u.uid ?? null,
        email: u.email || null,
        alias: u.alias || "未设置昵称",
        avatar: u.avatar || null,
        phoneMasked: u.phone_masked || null,
        phoneHash: u.phone_hash || "",
        created: u.created,
        lastLogin: u.last_login,
        online: onlineSet.has(u.account),
        signedIn: Boolean(u.session_device),
        sessionExpires: u.session_expires,
        device: u.session_device || u.profile_device || null,
        fingerprint: u.fingerprint || null,
        pushEnabled: Boolean(u.push_enabled),
        pushDomain: u.push_domain,
        directCount: u.direct_count,
        groupCount: u.group_count,
      }));

      const onlineRegistered = userList.filter((u) => u.online).length;

      return sendJson(res, 200, {
        generatedAt: new Date().toISOString(),
        stats: {
          totalUsers: accStats.total_users,
          todayUsers: accStats.today_users,
          weekUsers: accStats.week_users,
          onlineUsers: onlineRegistered,
          activeSessions: accStats.active_sessions,
          pushEnabled: accStats.push_enabled,
          directRooms: roomStats.direct_rooms,
          groupRooms: roomStats.group_rooms,
          smsSent24h: smsStats.sent_24h,
          smsAccepted24h: smsStats.accepted_24h,
          smsDailyQuota: 100,
          pendingPackets: relayStats.pending_packets,
          pendingBytes: Number(relayStats.pending_bytes || 0),
          pendingBlobs: blobStats.pending_blobs,
          blobBytes: Number(blobStats.blob_bytes || 0),
        },
        users: userList,
        nodes: relayNodes.map((n) => ({
          id: n.id,
          name: n.name,
          region: n.region,
          url: n.url,
          status: n.status,
          version: n.version,
          lastSeen: n.last_seen,
          created: n.created,
          alive:
            Boolean(n.last_seen) &&
            Date.now() - new Date(n.last_seen).getTime() < 3 * 60 * 1000,
        })),
      });
    }

    if (path === "/api/admin/nodes/status" && method === "POST") {
      const body = await readJson(req, 1024);
      const id = typeof body.id === "string" ? body.id.trim() : "";
      const action = typeof body.status === "string" ? body.status.trim() : "";
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw fail(400, "节点编号无效");
      if (action === "delete") {
        await pool.query("DELETE FROM relay_nodes WHERE id=$1", [id]);
        return sendJson(res, 200, { ok: true });
      }
      if (!["approved", "disabled", "pending"].includes(action)) {
        throw fail(400, "无效的节点状态");
      }
      await pool.query("UPDATE relay_nodes SET status=$2 WHERE id=$1", [
        id,
        action,
      ]);
      return sendJson(res, 200, { ok: true });
    }

    if (path === "/api/admin/users/kick" && method === "POST") {
      const body = await readJson(req, 1024);
      if (typeof body.account !== "string" || !body.account.trim()) {
        throw fail(400, "缺少账号参数");
      }
      const account = body.account.trim();
      const { rows } = await pool.query(
        "DELETE FROM demo_sessions WHERE account=$1 RETURNING device",
        [account],
      );
      for (const row of rows) dropUserSockets(row.device);
      return sendJson(res, 200, { ok: true, kicked: rows.length });
    }

    throw fail(404, "未找到管理接口");
  };
}
