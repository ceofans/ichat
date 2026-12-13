import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { pool } from "../apps/server/db.mjs";
import { clientAddress } from "../apps/server/request-security.mjs";
import { relayHeaders, verifiedRelayAddress } from "../apps/server/relay-proof.mjs";
import { pagePolicy } from "../apps/server/security-headers.mjs";
import { loginByPassword, hashPassword, verifyPassword } from "../apps/server/auth.mjs";
import { checkBlobQuota } from "../apps/server/blob-quota.mjs";

test("client address accepts only a configured proxy peer", () => {
  const before = process.env.TRUST_PROXY;
  const req = {socket:{remoteAddress:"127.0.0.1"}, headers:{"x-real-ip":"192.0.2.3"}};
  try {
    delete process.env.TRUST_PROXY;
    assert.equal(clientAddress(req), "127.0.0.1");
    process.env.TRUST_PROXY = "1";
    assert.equal(clientAddress(req), "192.0.2.3");
    req.socket.remoteAddress = "192.0.2.25";
    assert.equal(clientAddress(req), "192.0.2.25");
  } finally {
    if (before === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = before;
  }
});

test("password failures share an account budget across its aliases", async (t) => {
  const account = randomUUID();
  t.mock.method(pool, "query", async () => ({rows:[{account, password_hash:null}]}));
  for (let i=0; i<10; i++) {
    const identifier = i%2 ? "10001" : "fixture@example.invalid";
    await assert.rejects(loginByPassword({identifier,password:"fixture"}, "test-"+i), {status:401});
  }
  await assert.rejects(loginByPassword({identifier:"10001",password:"fixture"}, "other-fixture"), {status:429});
});

test("asynchronous password checks use the existing format and yield to the event loop", async () => {
  const password = randomUUID();
  const saved = await hashPassword(password);
  assert.match(saved, /^scrypt:[0-9a-f]{32}:[0-9a-f]{64}$/);
  let yielded = false;
  setImmediate(() => { yielded = true; });
  const checks = await Promise.all([verifyPassword(password, saved), verifyPassword("wrong", saved)]);
  assert.equal(yielded, true);
  assert.deepEqual(checks, [true, false]);
});

test("upload budget checks hourly count, bytes and pending bytes", async () => {
  for (const row of [{n:30,uploaded:0,outstanding:0}, {n:1,uploaded:104857600,outstanding:0},
    {n:0,uploaded:0,outstanding:524288000}]) {
    await assert.rejects(checkBlobQuota({query:async () => ({rows:[row]})}, "fixture", 1), {status:429});
  }
});
test("main policy permits only approved node origins and isolates landing analytics", () => {
  const origin = "https://chat.example";
  const policy = pagePolicy("/", origin, ["https://relay.example","https://invalid.example/path"]);
  assert.ok(policy.includes("wss://relay.example"));
  assert.ok(!policy.includes("invalid.example") && !policy.includes("hm.baidu.com"));
  assert.ok(pagePolicy("/landing/visits-v1.html",origin).includes("sandbox allow-scripts;"));
});

test("relay signs its observed address for one channel and one fresh ticket", () => {
  const key = "test-node-credential";
  const digest = createHash("sha256").update(key).digest("hex");
  const headers = relayHeaders(key, "/live", "1".repeat(64), "192.0.2.7");
  assert.equal(verifiedRelayAddress(digest, "/live", headers), "192.0.2.7");
  assert.equal(verifiedRelayAddress(digest, "/ws", headers), undefined);
  assert.equal(verifiedRelayAddress(digest, "/live", {...headers, "x-ichat-relay-time":"1000000000000"}), undefined);
});
