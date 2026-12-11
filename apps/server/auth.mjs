import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { attemptMap } from "./request-security.mjs";
import { locked, pool } from "./db.mjs";
import { fail } from "./push.mjs";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UID_RE = /^\d{5,10}$/;

const loginAttempts = attemptMap();
const regAttempts = attemptMap();
const accountFailures = attemptMap();

function hitLimit(map, key, max, windowMs, msg) {
  const now = Date.now();
  const entry = map.get(key);
  if (entry && now < entry.resetAt) {
    if (entry.count >= max) throw fail(429, msg);
  } else if (entry) {
    map.delete(key);
  }
}

function recordAttempt(map, key, windowMs) {
  const now = Date.now();
  const entry = map.get(key);
  if (!entry || now >= entry.resetAt) {
    map.set(key, { count: 1, resetAt: now + windowMs });
  } else {
    entry.count++;
  }
}

export function cleanEmail(value) {
  if (typeof value !== "string") throw fail(400, "请输入有效的邮箱地址");
  const email = value.trim().toLowerCase();
  if (email.length < 5 || email.length > 120 || !EMAIL_RE.test(email)) {
    throw fail(400, "请输入有效的邮箱地址");
  }
  return email;
}

export function checkPassword(value) {
  if (typeof value !== "string" || value.length < 8 || value.length > 128) {
    throw fail(400, "密码长度需为 8 至 128 位");
  }
  return value;
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, Buffer.from(salt, "hex"), 32).toString(
    "hex",
  );
  return `scrypt:${salt}:${derived}`;
}

const dummyHash = hashPassword(randomBytes(32).toString("hex"));

export function verifyPassword(password, stored) {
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

export async function registerByEmail(body, address, startSession) {
  hitLimit(
    regAttempts,
    address,
    10,
    60 * 60 * 1000,
    "注册过于频繁，请稍后再试",
  );
  const email = cleanEmail(body.email);
  const password = checkPassword(body.password);
  const passwordHash = hashPassword(password);
  recordAttempt(regAttempts, address, 60 * 60 * 1000);

  return await locked(async (db) => {
    const dup = await db.query(
      "SELECT 1 FROM auth_accounts WHERE lower(email) = $1",
      [email],
    );
    if (dup.rowCount) throw fail(409, "该邮箱已注册，请直接登录");
    const account = randomUUID();
    await db.query(
      "INSERT INTO auth_accounts(account, email, password_hash, last_login, uid) VALUES($1, $2, $3, now(), nextval('auth_account_uid_seq'))",
      [account, email, passwordHash],
    );
    return startSession(db, account);
  }, "email:" + email);
}

export async function loginByPassword(body, address, startSession) {
  hitLimit(
    loginAttempts,
    address,
    10,
    15 * 60 * 1000,
    "密码错误次数过多，请 15 分钟后再试",
  );
  const raw =
    typeof body.identifier === "string" ? body.identifier.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!raw || !password) throw fail(400, "请输入账号 ID / 邮箱和密码");

  let queryRow;
  if (UID_RE.test(raw)) {
    const r = await pool.query(
      "SELECT account, password_hash FROM auth_accounts WHERE uid = $1::bigint",
      [Number(raw)],
    );
    queryRow = r.rows[0];
  } else if (EMAIL_RE.test(raw.toLowerCase())) {
    const r = await pool.query(
      "SELECT account, password_hash FROM auth_accounts WHERE lower(email) = $1",
      [raw.toLowerCase()],
    );
    queryRow = r.rows[0];
  } else {
    throw fail(400, "请输入正确的账号 ID（如 10001）或邮箱地址");
  }

  const accountKey = queryRow?.account || (UID_RE.test(raw) ? String(Number(raw)) : raw.toLowerCase());
  const windowMs = 15 * 60 * 1000;
  const limitMessage = "密码错误次数过多，请 15 分钟后再试";
  // Recheck after the database lookup so concurrent requests share the same budget.
  hitLimit(loginAttempts, address, 10, windowMs, limitMessage);
  hitLimit(accountFailures, accountKey, 10, windowMs, limitMessage);
  const stored = queryRow?.password_hash || dummyHash;
  if (!verifyPassword(password, stored) || !queryRow?.password_hash) {
    recordAttempt(loginAttempts, address, windowMs);
    recordAttempt(accountFailures, accountKey, windowMs);
    const failed = accountFailures.get(accountKey);
    if (failed.count === 10) failed.resetAt = Date.now() + windowMs;
    throw fail(401, "账号或密码错误");
  }
  accountFailures.delete(accountKey);

  return await locked(async (db) => {
    await db.query(
      "UPDATE auth_accounts SET last_login = now() WHERE account = $1",
      [queryRow.account],
    );
    return startSession(db, queryRow.account);
  }, "account:" + queryRow.account);
}

export async function updateCredentials(account, body) {
  if (account === "lin" || account === "yu") {
    throw fail(403, "共享测试账号不支持修改密码或邮箱");
  }
  const hasEmail = Object.hasOwn(body, "email") && typeof body.email === "string" && body.email.trim().length > 0;
  const hasNewPassword =
    Object.hasOwn(body, "newPassword") &&
    typeof body.newPassword === "string" &&
    body.newPassword.length > 0;
  if (!hasEmail && !hasNewPassword) {
    throw fail(400, "请填写要绑定的邮箱或要设置的新密码");
  }
  const nextEmail = hasEmail ? cleanEmail(body.email) : null;
  const nextPasswordHash = hasNewPassword
    ? hashPassword(checkPassword(body.newPassword))
    : null;

  return await locked(async (db) => {
    const { rows } = await db.query(
      "SELECT email, password_hash FROM auth_accounts WHERE account = $1",
      [account],
    );
    const cur = rows[0];
    if (!cur) throw fail(404, "账号不存在");
    if (hasNewPassword && cur.password_hash) {
      const current =
        typeof body.currentPassword === "string" ? body.currentPassword : "";
      if (!verifyPassword(current, cur.password_hash)) {
        throw fail(400, "当前密码不正确");
      }
    }
    if (nextEmail) {
      const dup = await db.query(
        "SELECT account FROM auth_accounts WHERE lower(email) = $1 AND account <> $2",
        [nextEmail, account],
      );
      if (dup.rowCount) throw fail(409, "该邮箱已被其他账号使用");
    }
    const { rows: updated } = await db.query(
      `UPDATE auth_accounts
       SET email = COALESCE($2, email),
           password_hash = COALESCE($3, password_hash)
       WHERE account = $1
       RETURNING email, (password_hash IS NOT NULL) AS has_password`,
      [account, nextEmail, nextPasswordHash],
    );
    return {
      email: updated[0]?.email || null,
      hasPassword: Boolean(updated[0]?.has_password),
    };
  }, "account:" + account);
}
