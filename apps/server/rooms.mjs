import { createHash, randomBytes, randomUUID } from "node:crypto";
import { locked, pool } from "./db.mjs";
import { fail, notifyPush } from "./push.mjs";
import { people, uuid } from "../../packages/shared/demo.js";

const hash = (v) => createHash("sha256").update(v).digest("hex");
const cleanName = (v) =>
  typeof v === "string" &&
  v.trim().length > 0 &&
  v.trim().length <= 32 &&
  !/[\u0000-\u001f\u007f]/.test(v);
const isDemo = (v) => Object.hasOwn(people, v);
const checked = (ok, status, message) => {
  if (!ok) throw fail(status, message);
};
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
export async function roster(db, room, account) {
  checked(uuid.test(room), 400, "会话编号无效");
  const { rows } = await db.query(
    `SELECT m.account,p.fingerprint,p.device FROM chat_members m LEFT JOIN chat_profiles p ON p.account=m.account
    WHERE room=$1 AND EXISTS(SELECT 1 FROM chat_members WHERE room=$1 AND account=$2) ORDER BY m.account`,
    [room, account],
  );
  checked(rows.length, 403, "无法访问会话");
  return rows;
}
async function connectFriends(db, owner, account) {
  const pair = [account, owner].sort().join("/");
  const { rows } = await db.query(
    `INSERT INTO chat_rooms VALUES($1,$2,'单聊',true,$3) ON CONFLICT(pair) DO UPDATE SET pair=excluded.pair RETURNING id`,
    [randomUUID(), owner, pair],
  );
  const id = rows[0].id;
  await db.query(
    "INSERT INTO chat_members VALUES($1,$2),($1,$3) ON CONFLICT DO NOTHING",
    [id, account, owner],
  );
  await db.query(`UPDATE friend_requests SET status='accepted',responded=now()
    WHERE status='pending' AND ((sender=$1 AND target=$2) OR (sender=$2 AND target=$1))`,[owner,account]);
  return id;
}

export async function roomsApi(action, method, b, s, notify, ttl, phoneTag) {
  const account = s.account;
  if (action === "list" && method === "GET") {
    const [{ rows }, { rows: reqRows }] = await Promise.all([
      pool.query(
        `SELECT r.id,r.title,r.owner,r.direct,json_agg(json_build_object(
        'account',m.account,'uid',a.uid,'name',p.alias,'avatar',p.avatar,'key',p.public_key,'fingerprint',p.fingerprint,'device',p.device) ORDER BY m.account) members
        FROM chat_members mine JOIN chat_rooms r ON r.id=mine.room JOIN chat_members m ON m.room=r.id
        LEFT JOIN auth_accounts a ON a.account=m.account
        LEFT JOIN chat_profiles p ON p.account=m.account WHERE mine.account=$1 GROUP BY r.id ORDER BY r.id`,
        [account],
      ),
      pool.query(
        "SELECT count(*)::int AS n FROM friend_requests WHERE target=$1 AND status='pending'",
        [account],
      ),
    ]);
    return { rooms: rows, pendingRequests: reqRows[0]?.n || 0 };
  }
  if (action === "requests" && method === "GET") {
    const {rows} = await pool.query(`SELECT f.id,a.uid,p.alias AS name FROM friend_requests f
      JOIN auth_accounts a ON a.account=f.sender LEFT JOIN chat_profiles p ON p.account=f.sender
      WHERE f.target=$1 AND f.status='pending' ORDER BY f.created DESC`,[account]);
    return {requests: rows};
  }
  checked(method === "POST", 405, "请求方式不符");
  if (action === "profile") {
    const hasAvatar = Object.hasOwn(b, "avatar");
    const avatarVal = b.avatar || null;
    checked(
      typeof b.key === "string" &&
        b.key.length < 5000 &&
        /^-----BEGIN PGP PUBLIC KEY BLOCK-----[\s\S]+-----END PGP PUBLIC KEY BLOCK-----\s*$/.test(
          b.key,
        ) &&
        /^[0-9a-f]{40,64}$/.test(b.fingerprint) &&
        cleanName(b.name) &&
        (!hasAvatar ||
          avatarVal === null ||
          (typeof avatarVal === "string" &&
            avatarVal.length <= 48000 &&
            /^data:image\/(?:jpeg|webp|png);base64,[A-Za-z0-9+/]+=*$/.test(
              avatarVal,
            ))),
      400,
      "设备资料无效",
    );
    const peers = await locked(async (db) => {
      const active = await db.query(
        "SELECT device,expires>now()+interval '30 days'-interval '5 minutes' AS fresh FROM demo_sessions WHERE account=$1 AND expires>now()",
        [account],
      );
      checked(active.rows[0]?.device === s.device, 401, "请重新登录");
      const old = await db.query(
        "SELECT * FROM chat_profiles WHERE account=$1",
        [account],
      );
      checked(
        old.rows[0]?.device !== s.device ||
          old.rows[0].public_key === b.key ||
          (active.rows[0].fresh && b.replace === old.rows[0].fingerprint),
        409,
        "恢复密钥需要重新登录，并在五分钟内操作",
      );
      const nextAvatar = hasAvatar ? avatarVal : (old.rows[0]?.avatar ?? null);
      const alias = isDemo(account) ? people[account] : b.name.trim();
      const prior = old.rows[0];
      if (prior && prior.device === s.device && prior.alias === alias &&
          prior.public_key === b.key && prior.fingerprint === b.fingerprint &&
          prior.avatar === nextAvatar) return [];
      await db.query(
        `INSERT INTO chat_profiles(account,alias,public_key,fingerprint,device,avatar) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT(account) DO UPDATE SET
        alias=excluded.alias,public_key=excluded.public_key,fingerprint=excluded.fingerprint,device=excluded.device,avatar=excluded.avatar`,
        [
          account,
          alias,
          b.key,
          b.fingerprint,
          s.device,
          nextAvatar,
        ],
      );
      const others = await db.query(
        `SELECT DISTINCT m.account FROM chat_members mine JOIN chat_members m ON m.room=mine.room WHERE mine.account=$1 AND m.account<>$1`,
        [account],
      );
      return others.rows.map((r) => r.account);
    }, "account:" + account);
    if (peers.length) notify(peers);
    return {};
  }
  if (action === "invite") {
    checked(!isDemo(account), 403, "共享测试账号使用固定联系人");
    const token = randomBytes(16).toString("hex");
    await pool.query(
      `INSERT INTO chat_invites VALUES($1,$2,now()+interval '15 minutes')
      ON CONFLICT(owner) DO UPDATE SET token=excluded.token,expires=excluded.expires`,
      [hash(token), account],
    );
    return { token };
  }
  if (action === "join") {
    checked(
      !isDemo(account) && /^[0-9a-f]{32}$/.test(b.token),
      400,
      "邀请码无效",
    );
    const out = await locked(async (db) => {
      const r = await db.query(
        "DELETE FROM chat_invites WHERE token=$1 AND expires>now() RETURNING owner",
        [hash(b.token)],
      );
      const owner = r.rows[0]?.owner;
      checked(owner && owner !== account, 400, "邀请码无效或已过期");
      const id = await connectFriends(db, owner, account);
      return { id, owner };
    }, "invites");
    notify([account, out.owner]);
    return { id: out.id };
  }
  if (action === "add") {
    checked(!isDemo(account), 403, "共享测试账号使用固定联系人");
    const rawTrim = typeof b.query === "string" ? b.query.trim() : "";
    const raw = rawTrim.replace(/[ ()-]/g, "");
    checked(rawTrim.length > 0 && rawTrim.length <= 120, 400, "请输入对方账号 ID、邮箱或手机号");
    const isUid = /^\d{5,10}$/.test(raw);
    const isPhone = /^(?:\+?86|0086)?1[3-9]\d{9}$/.test(raw);
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawTrim.toLowerCase());
    checked(isUid || isPhone || isEmail, 400, "请输入正确的账号 ID（如 10001）、邮箱或 11 位手机号");
    const target = await locked(async (db) => {
      const usage = await db.query("SELECT count(*)::int AS n FROM friend_attempts WHERE sender=$1 AND created>now()-interval '1 hour'", [account]);
      checked(usage.rows[0].n < 20, 429, "好友申请过于频繁，请稍后再试");
      await db.query("INSERT INTO friend_attempts(sender) VALUES($1)", [account]);
      let target;
      if (isUid && Number(raw) > 2147483647) return;
      if (isUid) {
        const r = await db.query(
          "SELECT account FROM auth_accounts WHERE uid=$1",
          [Number(raw)],
        );
        target = r.rows[0]?.account;
      } else if (isEmail) {
        const r = await db.query(
          "SELECT account FROM auth_accounts WHERE lower(email)=$1",
          [rawTrim.toLowerCase()],
        );
        target = r.rows[0]?.account;
      } else {
        checked(typeof phoneTag === "function", 503, "当前环境暂不支持手机号查找");
        const r = await db.query(
          "SELECT account FROM auth_accounts WHERE phone_tag=$1",
          [phoneTag(raw)],
        );
        target = r.rows[0]?.account;
      }
      if (!target || target === account || isDemo(target)) return;
      const pair = [account,target].sort().join("/");
      const r = await db.query(`INSERT INTO friend_requests(id,sender,target,status)
        SELECT $1,$2,$3,'pending' WHERE NOT EXISTS(SELECT 1 FROM chat_rooms WHERE pair=$4)
        ON CONFLICT(sender,target) DO UPDATE SET status='pending',created=now(),responded=NULL
        WHERE friend_requests.status='declined' AND friend_requests.responded<=now()-interval '24 hours'
        RETURNING target`, [randomUUID(),account,target,pair]);
      return r.rows[0]?.target;
    }, "invites");
    if (target) {
      notify([target]);
      notifyPush([target], "你收到一条新的好友申请");
    }
    return {sent: true};
  }
  if (action === "accept" || action === "decline") {
    checked(uuid.test(b.id), 400, "申请编号无效");
    const result = await locked(async (db) => {
      const {rows} = await db.query("SELECT sender,status FROM friend_requests WHERE id=$1 AND target=$2 FOR UPDATE",[b.id,account]);
      const request = rows[0];
      checked(request, 404, "找不到好友申请");
      if (action === "decline") {
        checked(request.status !== "accepted", 409, "申请已接受");
        if (request.status === "pending") await db.query("UPDATE friend_requests SET status='declined',responded=now() WHERE id=$1", [b.id]);
        return {};
      }
      checked(request.status !== "declined", 409, "申请已拒绝");
      const id = await connectFriends(db, request.sender, account);
      return {id, sender:request.sender};
    }, "invites");
    if (result.id) {
      notify([account,result.sender]);
      notifyPush([result.sender], "对方已通过你的好友申请");
    }
    return result.id ? {id:result.id} : {};
  }
  if (action === "group") {
    checked(
      cleanName(b.title) &&
        Array.isArray(b.members) &&
        b.members.length > 0 &&
        b.members.length <= 15,
      400,
      "请选择联系人并填写群名称",
    );
    const members = [...new Set([account, ...b.members])];
    const id = randomUUID();
    await locked(async (db) => {
      const contacts = await db.query(
        `SELECT m.account FROM chat_members mine JOIN chat_rooms r ON r.id=mine.room AND r.direct
        JOIN chat_members m ON m.room=r.id WHERE mine.account=$1`,
        [account],
      );
      checked(
        members.every((x) => contacts.rows.some((y) => y.account === x)),
        403,
        "只能从联系人中选取群成员",
      );
      checked(
        (
          await db.query(
            "SELECT 1 FROM chat_rooms WHERE owner=$1 AND NOT direct LIMIT 50",
            [account],
          )
        ).rowCount < 50,
        429,
        "已达建群上限",
      );
      await db.query("INSERT INTO chat_rooms VALUES($1,$2,$3,false,NULL)", [
        id,
        account,
        b.title.trim(),
      ]);
      await db.query("INSERT INTO chat_members SELECT $1,unnest($2::text[])", [
        id,
        members,
      ]);
    }, "account:" + account);
    notify(members);
    return { id };
  }
  if (action === "manage") {
    checked(
      cleanName(b.title) &&
        Array.isArray(b.members) &&
        b.members.length <= 16 &&
        b.members.includes(account),
      400,
      "群名称或成员选择无效",
    );
    const members = [...new Set(b.members)];
    checked(members.length >= 2, 400, "请至少保留一位其他成员");
    const touched = await locked(async (db) => {
      const previous = (await roster(db, b.room, account)).map(
        (m) => m.account,
      );
      checked(
        (
          await db.query(
            "SELECT 1 FROM chat_rooms WHERE id=$1 AND owner=$2 AND NOT direct",
            [b.room, account],
          )
        ).rowCount,
        403,
        "仅群主可管理群成员",
      );
      const contacts = await db.query(
        `SELECT m.account FROM chat_members mine JOIN chat_rooms r ON r.id=mine.room AND r.direct JOIN chat_members m ON m.room=r.id WHERE mine.account=$1`,
        [account],
      );
      checked(
        members.every(
          (x) =>
            previous.includes(x) || contacts.rows.some((m) => m.account === x),
        ),
        403,
        "只能邀请自己的联系人",
      );
      await db.query("UPDATE chat_rooms SET title=$2 WHERE id=$1", [
        b.room,
        b.title.trim(),
      ]);
      for (const old of previous.filter((x) => !members.includes(x))) {
        await db.query(
          "DELETE FROM chat_members WHERE room=$1 AND account=$2",
          [b.room, old],
        );
        await db.query(
          `UPDATE chat_packets SET pending=array_remove(pending,$2),content=CASE WHEN cardinality(pending)=1 THEN NULL ELSE content END,
          seq=nextval(pg_get_serial_sequence('chat_packets','seq')) WHERE room=$1 AND $2=ANY(pending)`,
          [b.room, old],
        );
      }
      await db.query(
        "INSERT INTO chat_members SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING",
        [b.room, members],
      );
      return [...new Set([...previous, ...members])];
    }, "room:" + b.room);
    notify(touched);
    return {};
  }
  if (action === "page") {
    checked(Number.isSafeInteger(b.after) && b.after >= 0, 400, "同步位置无效");
    const before = b.pendingBefore ?? null;
    checked(before === null || (Number.isSafeInteger(before) && before > 0), 400, "同步位置无效");
    const { rows } = await pool.query(
      `SELECT p.id,p.room,p.sender,p.device,p.seq::float8,p.created,p.pending,
      CASE WHEN $1=ANY(p.pending) THEN p.content END content FROM chat_packets p
      JOIN chat_members m ON m.room=p.room AND m.account=$1 WHERE p.seq>$2 AND p.expires>now()
      AND (p.sender=$1 OR $1=ANY(p.targets))
      AND ($3::bigint IS NULL OR (p.seq <= $3 AND $1=ANY(p.pending))) ORDER BY p.seq LIMIT 32`,
      [account, b.after, before],
    );
    const batch = [];
    let bytes = 0;
    for (const row of rows) {
      const size = row.content ? row.content.length : 128;
      if (batch.length > 0 && bytes + size > 600000) break;
      batch.push(row);
      bytes += size;
    }
    return { rows: batch, more: batch.length < rows.length || rows.length === 32 };
  }
  if (action === "post") {
    checked(
      uuid.test(b.id) &&
        typeof b.content === "string" &&
        b.content.length < 520000 &&
        b.content.startsWith("-----BEGIN PGP MESSAGE-----") &&
        b.content.trimEnd().endsWith("-----END PGP MESSAGE-----"),
      400,
      "消息封装无效",
    );
    const digest = hash(b.content);
    const result = await locked(async (db) => {
      const members = await roster(db, b.room, account);
      const prior = (
        await db.query(
          "SELECT room,sender,digest,pending FROM chat_packets WHERE id=$1",
          [b.id],
        )
      ).rows[0];
      if (prior) {
        checked(
          prior.room === b.room &&
            prior.sender === account &&
            prior.digest === digest,
          409,
          "消息编号冲突",
        );
        return { pending: prior.pending };
      }
      checked(
        Array.isArray(b.keys) &&
          members.every((x) => x.fingerprint) &&
          same(
            members.map((x) => x.account + "/" + x.fingerprint),
            b.keys,
          ),
        409,
        "成员设备已变化，请刷新后确认",
      );
      const targets = members
        .map((x) => x.account)
        .filter((x) => x !== account);
      checked(targets.length > 0, 409, "没有接收人");
      const usage = await db.query(
        `SELECT count(*)::int n,coalesce(sum(length(content)),0)::int bytes FROM chat_packets WHERE sender=$1 AND created>now()-interval '1 hour'`,
        [account],
      );
      checked(
        usage.rows[0].n < 360 &&
          usage.rows[0].bytes + b.content.length < 12 * 1024 * 1024,
        429,
        "发送较多，请稍后再试",
      );
      await db.query(
        `INSERT INTO chat_packets(id,room,sender,device,content,digest,expires,targets,pending)
        VALUES($1,$2,$3,$4,$5,$6,now()+$7*interval '1 day',$8,$8)`,
        [b.id, b.room, account, s.device, b.content, digest, ttl, targets],
      );
      return { pending: targets };
    }, "room:" + b.room);
    notify(result.pending, "messages");
    notifyPush(result.pending);
    return result;
  }
  if (action === "ack") {
    const ids = Array.isArray(b.ids) ? [...new Set(b.ids)] : [b.id];
    checked(
      ids.length > 0 && ids.length <= 64 && ids.every((x) => uuid.test(x)),
      400,
      "消息编号无效",
    );
    const { rows } = await locked(
      (db) =>
        db.query(
          `UPDATE chat_packets p SET pending=array_remove(p.pending,$2),
        content=CASE WHEN cardinality(p.pending)=1 THEN NULL ELSE p.content END,
        seq=nextval(pg_get_serial_sequence('chat_packets','seq'))
        WHERE p.id=ANY($1::uuid[]) AND $2=ANY(p.pending) AND EXISTS(SELECT 1 FROM chat_members WHERE room=p.room AND account=$2)
        RETURNING sender`,
          [ids, account],
        ),
      "ack:" + account,
    );
    notify(rows.map((x) => x.sender), "messages");
    return {};
  }
  throw fail(404, "接口不存在");
}
