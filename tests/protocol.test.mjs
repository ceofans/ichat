import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createECDH } from "node:crypto";
import { generateRequestDetails } from "web-push";
import https from "node:https";
import { EventEmitter } from "node:events";
import { pool } from "../apps/server/db.mjs";
import { subscription, publicKey, deliver } from "../apps/server/push.mjs";
import { phrases, isCode } from "../packages/shared/demo.js";
test("only synthetic message codes are serializable", () => {
  for (let i = 0; i < phrases.length; i++) assert.equal(isCode(i), true);
  for (const code of [null, "1", -1, 6, {}, "arbitrary text"])
    assert.equal(isCode(code), false);
});
test("queue worker signs the encrypted request with VAPID and records provider acceptance", async (t) => {
  const ec = createECDH("prime256v1");
  ec.generateKeys();
  const data = {
    endpoint: "https://web.push.apple.com/local-test",
    keys: {
      p256dh: ec.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  };
  let saved, details, encrypted;
  t.mock.method(pool, "query", async (sql, params) => {
    if (sql.startsWith("UPDATE push_trials SET transport='sending'"))
      return {
        rowCount: 1,
        rows: [{ id: "synthetic", device: "test", due: new Date() }],
      };
    if (sql.startsWith("SELECT data")) return { rowCount: 1, rows: [{ data }] };
    saved = params[0];
    return { rowCount: 1 };
  });
  t.mock.method(https, "request", (opts, cb) => {
    details = opts;
    const req = new EventEmitter();
    req.write = (buf) => {
      encrypted = buf;
    };
    req.end = () => {
      const res = Object.assign(new EventEmitter(), {
        statusCode: 201,
        headers: {},
      });
      cb(res);
      res.emit("end");
    };
    return req;
  });
  await deliver();
  assert.equal(saved, "accepted");
  assert.equal(details.method, "POST");
  const hdr = Object.fromEntries(
    Object.entries(details.headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  assert.match(hdr.authorization, /^vapid t=/);
  assert.equal(hdr["content-encoding"], "aes128gcm");
  assert.ok(encrypted.length > 100 && !encrypted.includes('{"type":"test"}'));
});
test("subscription validates endpoint and key lengths; Web Push produces encrypted wire payload", () => {
  const ec = createECDH("prime256v1");
  ec.generateKeys();
  const data = {
    endpoint: "https://web.push.apple.com/Q-test-only",
    keys: {
      p256dh: ec.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  };
  const sub = subscription(data);
  assert.equal(sub.domain, "web.push.apple.com");
  assert.equal(publicKey.length, 87);
  const request = generateRequestDetails(
    data,
    Buffer.from("synthetic notification"),
    { TTL: 600 },
  );
  assert.ok(request.body.length > 21);
  assert.equal(request.body.includes("synthetic notification"), false);
  for (const endpoint of [
    "https://example.invalid/test",
    "http://web.push.apple.com/test",
    "https://web.push.apple.com:8080/test",
  ])
    assert.throws(() => subscription({ ...data, endpoint }));
  assert.throws(() => subscription({ ...data, keys: {} }));
});
