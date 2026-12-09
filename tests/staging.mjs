import assert from "node:assert/strict";
import { randomUUID, createECDH, randomBytes } from "node:crypto";
import { WebSocket } from "ws";
const base = "http://127.0.0.1:18762";
async function api(path, body, cookie = "") {
  return fetch(base + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      Origin: base,
      "Content-Type": "application/json",
      Cookie: cookie,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}
async function login(account) {
  const r = await api("login", { account });
  assert.equal(r.status, 200);
  return r.headers.get("set-cookie").split(";")[0];
}
async function socket(cookie) {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws", {
    headers: { Origin: base, Cookie: cookie },
  });
  const entries = [],
    waiters = new Set();
  ws.on("message", (buf) => {
    entries.push(JSON.parse(buf));
    for (const f of waiters) f();
  });
  function until(test) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        waiters.delete(f);
        reject(Error("Frame timeout"));
      }, 5000);
      function f() {
        const idx = entries.findIndex(test);
        if (idx < 0) return;
        clearTimeout(timeout);
        waiters.delete(f);
        resolve(entries.splice(idx, 1)[0]);
      }
      waiters.add(f);
      f();
    });
  }
  await until((m) => m.type === "ready");
  return { ws, until, send: (m) => ws.send(JSON.stringify(m)) };
}
assert.equal((await api("push/test", { delay: 0 })).status, 401);
const alice = await login("lin"),
  bob = await login("yu"),
  a = await socket(alice),
  b = await socket(bob);
try {
  const id = randomUUID();
  for (let i = 0; i < 2; i++) {
    a.send({ type: "send", id, code: 4 });
    await a.until((m) => m.type === "stored" && m.id === id);
  }
  b.send({ type: "sync", after: 0 });
  const page = await b.until((m) => m.type === "page");
  assert.equal(page.rows.filter((r) => r.id === id).length, 1);
  const msg = page.rows.find((r) => r.id === id);
  assert.equal(msg.code, 4);
  b.send({ type: "ack", id });
  await b.until((m) => m.type === "changed");
  let received = false;
  for (let i = 0; i < 5 && !received; i++) {
    b.send({ type: "sync", after: msg.seq });
    const next = await b.until((m) => m.type === "page");
    received = next.rows.some((r) => r.id === id && r.code === null);
    if (!received) await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(received);
  console.log(
    "PASS duplicate client ID, incremental cursor, ACK clears payload",
  );
  const key = createECDH("prime256v1");
  key.generateKeys();
  const sub = {
    endpoint: "https://web.push.apple.com/ichat-offline-fixture",
    keys: {
      p256dh: key.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  };
  assert.equal((await api("push/subscribe", sub, alice)).status, 200);
  const meta = {
    os: "Test OS",
    browser: "Test Browser",
    scene: "locked",
    delay: 120,
  };
  const first = await api("push/test", meta, alice);
  assert.equal(first.status, 200);
  const trial = await first.json();
  assert.equal((await api("push/revoke", {}, alice)).status, 200);
  assert.equal(
    (await api("push/observe", { id: trial.id, outcome: "missed" }, bob))
      .status,
    404,
  );
  assert.equal((await api("push/test", meta, alice)).status, 409);
  for (let i = 0; i < 2; i++)
    assert.equal((await api("push/unsupported", meta, alice)).status, 200);
  assert.equal((await api("push/unsupported", meta, alice)).status, 429);
  const history = await (await api("push/status", undefined, alice)).json();
  assert.equal(history.domain, "");
  assert.equal(
    history.trials.find((r) => r.id === trial.id).transport,
    "cancelled",
  );
  assert.ok(
    history.trials.every(
      (r) => !("data" in r) && !("keys" in r) && !("endpoint" in r),
    ),
  );
  console.log(
    "PASS push authentication, subscription, delayed queue, cancellation, ownership, rate limit and redacted audit",
  );
  const close = new Promise((r) => a.ws.once("close", r));
  await login("lin");
  assert.equal(await close, 4001);
  assert.equal((await api("session", undefined, alice)).status, 401);
  console.log("PASS new device revokes previous HTTP and WSS session");
} finally {
  a.ws.close();
  b.ws.close();
}
