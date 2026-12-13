import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { fail } from "./push.mjs";

const derive = promisify(scrypt);
// Each scrypt operation needs about 16 MiB. Bound memory and waiting requests.
let waiting = 0;
let tail = Promise.resolve();

async function deriveKey(password, salt) {
  if (waiting >= 32) throw fail(429, "登录请求较多，请稍后再试");
  waiting++;
  const work = tail.then(() => derive(password, Buffer.from(salt, "hex"), 32));
  tail = work.then(
    () => {},
    () => {},
  );
  try {
    return await work;
  } finally {
    waiting--;
  }
}

export async function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const result = await deriveKey(password, salt);
  return "scrypt:" + salt + ":" + result.toString("hex");
}

export async function verifyPassword(password, stored) {
  if (typeof password !== "string" || typeof stored !== "string") return false;
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, key] = parts;
  if (!/^[0-9a-f]+$/i.test(salt) || !/^[0-9a-f]{64}$/i.test(key)) return false;
  const derived = await deriveKey(password, salt);
  return timingSafeEqual(derived, Buffer.from(key, "hex"));
}
