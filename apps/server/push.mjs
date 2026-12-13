import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { generateVAPIDKeys, sendNotification } from "web-push";
import { pool, locked } from "./db.mjs";
import { scenes, outcomes, vendors, uuid } from "../../packages/shared/demo.js";

export const fail = (status, message) =>
  Object.assign(new Error(message), { status });
const cred =
  process.env.VAPID_FILE ||
  (process.env.CREDENTIALS_DIRECTORY &&
    join(process.env.CREDENTIALS_DIRECTORY, "vapid.json"));
if (!cred && process.env.NODE_ENV === "production")
  throw Error("VAPID credentials required");
const keys = cred
  ? JSON.parse(await readFile(cred, "utf8"))
  : generateVAPIDKeys();
export const publicKey = keys.publicKey;
export function subscription(data) {
  if (!data || typeof data.endpoint !== "string" || data.endpoint.length > 3000)
    throw fail(400, "订阅格式无效");
  let url;
  try {
    url = new URL(data.endpoint);
  } catch {
    throw fail(400, "订阅地址无效");
  }
  const domain = url.hostname;
  const allowed =
    domain === "fcm.googleapis.com" ||
    domain === "updates.push.services.mozilla.com" ||
    domain.endsWith(".push.services.mozilla.com") ||
    domain.endsWith(".push.apple.com") ||
    domain.endsWith(".notify.windows.com");
  if (
    !allowed ||
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.hash
  )
    throw fail(400, "此推送服务域名尚未支持");
  if (
    !/^[\w-]{87}$/.test(data.keys?.p256dh) ||
    !/^[\w-]{22}$/.test(data.keys?.auth)
  )
    throw fail(400, "订阅密钥格式无效");
  return {
    domain,
    data: {
      endpoint: url.href,
      keys: { p256dh: data.keys.p256dh, auth: data.keys.auth },
    },
  };
}
function metadata(b) {
  if (
    !Object.hasOwn(scenes, b.scene) ||
    ![b.os, b.browser].every(
      (s) => typeof s === "string" && /^[A-Za-z0-9._ /()-]{1,60}$/.test(s),
    )
  )
    throw fail(400, "设备记录无效");
}
export async function pushApi(path, method, b, s) {
  const owner = [s.account, s.device];
  if (path === "status" && method === "GET") {
    const sub = await pool.query(
      "SELECT domain FROM push_subscriptions WHERE device=$1",
      [s.device],
    );
    const rows = await pool.query(
      "SELECT id, scene, os, browser, vendor, domain, transport, observation, created, due FROM push_trials WHERE device=$1 AND created > now()-interval '7 days' ORDER BY created DESC LIMIT 30",
      [s.device],
    );
    return { publicKey, domain: sub.rows[0]?.domain || "", trials: rows.rows };
  }
  if (method !== "POST") throw fail(405, "请求方式无效");
  if (path === "subscribe") {
    const sub = subscription(b);
    await pool.query(
      "INSERT INTO push_subscriptions(device,data,domain) VALUES($1,$2,$3) ON CONFLICT(device) DO UPDATE SET data=excluded.data, domain=excluded.domain",
      [s.device, sub.data, sub.domain],
    );
    return { domain: sub.domain };
  }
  if (path === "revoke") {
    await locked(async (db) => {
      await db.query("DELETE FROM push_subscriptions WHERE device=$1", [
        s.device,
      ]);
      await db.query(
        "UPDATE push_trials SET transport='cancelled' WHERE device=$1 AND transport='queued'",
        [s.device],
      );
    }, "push:" + s.account);
    return {};
  }
  if (path === "observe") {
    if (!uuid.test(b.id) || !Object.hasOwn(outcomes, b.outcome))
      throw fail(400, "记录无效");
    const result = await pool.query(
      "UPDATE push_trials SET observation=$1 WHERE id=$2 AND device=$3 RETURNING id",
      [b.outcome, b.id, s.device],
    );
    if (!result.rowCount) throw fail(404, "记录不存在");
    return {};
  }
  if (path !== "test" && path !== "unsupported") throw fail(404, "接口不存在");
  metadata(b);
  const vendor = b.vendor ?? "unknown";
  if (!Object.hasOwn(vendors, vendor)) throw fail(400, "请选择设备品牌");
  if (![0, 30, 120].includes(b.delay)) throw fail(400, "延时无效");
  return locked(async (db) => {
    const recent = await db.query(
      "SELECT count(*)::int AS n FROM push_trials WHERE account=$1 AND created > now()-interval '10 minutes'",
      [s.account],
    );
    if (recent.rows[0].n >= 3)
      throw fail(429, "每个测试账号十分钟最多三次，请稍后再试");
    const sub = await db.query(
      "SELECT domain FROM push_subscriptions WHERE device=$1",
      [s.device],
    );
    if (path === "test" && !sub.rowCount) throw fail(409, "请先订阅通知");
    const id = randomUUID(),
      manual = path === "unsupported";
    await db.query(
      "INSERT INTO push_trials(id,account,device,scene,os,browser,domain,transport,observation,due,vendor) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now()+$10*interval '1 second',$11)",
      [
        id,
        ...owner,
        b.scene,
        b.os,
        b.browser,
        sub.rows[0]?.domain || "",
        manual ? "unavailable" : "queued",
        manual ? "unsupported" : null,
        b.delay,
        vendor,
      ],
    );
    return { id };
  }, "push:" + s.account);
}
let busy = false;
export async function deliver() {
  if (busy) return;
  busy = true;
  try {
    const job = await pool.query(
      "UPDATE push_trials SET transport='sending' WHERE id=(SELECT id FROM push_trials WHERE transport='queued' AND due<=now() ORDER BY due FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id,device,due",
    );
    if (!job.rowCount) return;
    const { id, device, due } = job.rows[0];
    const sub = await pool.query(
      "SELECT data FROM push_subscriptions JOIN demo_sessions USING(device) WHERE device=$1 AND expires>now()",
      [device],
    );
    let status = "cancelled";
    if (sub.rowCount && Date.now() - Number(due) < 600000) {
      try {
        await sendNotification(
          sub.rows[0].data,
          JSON.stringify({ type: "test" }),
          {
            TTL: 600,
            timeout: 8000,
            vapidDetails: {
              subject: process.env.VAPID_SUBJECT || "https://ichat.cool",
              ...keys,
            },
          },
        );
        status = "accepted";
      } catch (e) {
        status = "failed";
        if ([404, 410].includes(e.statusCode))
          await pool.query(
            "DELETE FROM push_subscriptions WHERE device=$1 AND data=$2::jsonb",
            [device, sub.rows[0].data],
          );
      }
    }
    await pool.query("UPDATE push_trials SET transport=$1 WHERE id=$2", [
      status,
      id,
    ]);
  } finally {
    busy = false;
  }
}

export function notifyPush(accounts, body = "你有一条新消息") {
  if (!Array.isArray(accounts) || !accounts.length) return;
  const targets = [...new Set(accounts)];
  void (async () => {
    try {
      const { rows } = await pool.query(
        `SELECT s.device, p.data
         FROM demo_sessions s
         JOIN push_subscriptions p ON p.device = s.device
         WHERE s.account = ANY($1::text[]) AND s.expires > now()`,
        [targets],
      );
      if (!rows.length) return;
      const payload = JSON.stringify({
        type: "message",
        title: "iChat",
        body,
      });
      await Promise.allSettled(
        rows.map(async (row) => {
          try {
            await sendNotification(row.data, payload, {
              TTL: 3600,
              timeout: 8000,
              vapidDetails: {
                subject: process.env.VAPID_SUBJECT || "https://ichat.cool",
                ...keys,
              },
            });
          } catch (e) {
            if ([404, 410].includes(e?.statusCode)) {
              await pool
                .query(
                  "DELETE FROM push_subscriptions WHERE device=$1 AND data=$2::jsonb",
                  [row.device, row.data],
                )
                .catch(() => {});
            }
          }
        }),
      );
    } catch {}
  })();
}
