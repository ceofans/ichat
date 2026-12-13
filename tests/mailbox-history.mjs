import { build } from "vite";
import * as pgp from "openpgp";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const mod = await build({
  configFile: false,
  publicDir: false,
  logLevel: "error",
  build: {
    write: false,
    lib: { entry: "apps/web/mailbox.ts", formats: ["es"], fileName: "mailbox" },
    minify: false,
    target: "es2022",
  },
});
const code = [mod]
  .flat()
  .flatMap((m) => m.output)
  .find((c) => c.type === "chunk" && c.isEntry).code;
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--no-proxy-server"],
});
try {
  console.log("chromium", browser.version());
  const page = await browser.newPage();
  await page.route("**/*", (route) =>
    route.fulfill(
      route.request().url().endsWith("/mailbox.js")
        ? { contentType: "text/javascript", body: code }
        : { contentType: "text/html", body: '<div id="app"></div>' },
    ),
  );
  await page.goto("http://127.0.0.1:18997/");
  page.on("console", (msg) => console.log(msg.text()));
  const navigation = page.waitForEvent("framenavigated", { timeout: 120000 });
  await page
    .evaluate(async () => {
      const { mailbox } = await import("/mailbox.js");
      const db = await new Promise((ok, fail) => {
        const r = indexedDB.open("ichat-preview-v1", 2);
        r.onsuccess = () => ok(r.result);
        r.onerror = () => fail(r.error);
      });
      const write = (store, cb) =>
        new Promise((resolve, reject) => {
          const t = db.transaction(store, "readwrite");
          t.oncomplete = resolve;
          t.onerror = () => reject(t.error);
          cb(t.objectStore(store));
        });
      const get = (s, k) =>
        new Promise((resolve, reject) => {
          const q = db.transaction(s).objectStore(s).get(k);
          q.onsuccess = () => resolve(q.result);
          q.onerror = () => reject(q.error);
        });
      const me = { account: "fixture-a", device: crypto.randomUUID() },
        room = crypto.randomUUID();
      await write("meta", (s) => s.put(me, "identity"));
      let reads = 0,
        renders = 0,
        calls = [],
        rooms = [];
      const orig = IDBObjectStore.prototype.getAll;
      IDBObjectStore.prototype.getAll = function (...args) {
        if (this.name === "messages") reads++;
        return orig.apply(this, args);
      };
      window.fetch = async (path, options) => {
        calls.push(path);
        let result = {};
        if (path === "/api/rooms/list") result = { rooms };
        if (path === "/api/rooms/page") result = { rows: [], more: false };
        return Response.json(result);
      };
      const open = () =>
        mailbox(
          me,
          () => renders++,
          () => {},
        );
      const first = await open();
      await first.pump();
      first.stop();

      const vault = await get("meta", "vault");
      const enc = new TextEncoder();
      const text = enc.encode(
        JSON.stringify({ kind: "text", text: "Test text ".repeat(8) }),
      );
      let count = 0;
      for (const target of [1000, 10000, 25001]) {
        while (count < target) {
          const batch = await Promise.all(
            Array.from({ length: Math.min(100, target - count) }, async () => {
              const id = crypto.randomUUID(),
                n = count++,
                iv = crypto.getRandomValues(new Uint8Array(12));
              const data = await crypto.subtle.encrypt(
                {
                  name: "AES-GCM",
                  iv,
                  additionalData: enc.encode(room + "/" + id),
                },
                vault.wrap,
                text,
              );
              return {
                room,
                id,
                created: new Date(1700000000000 + n * 1000).toISOString(),
                sender: me.account,
                status: "delivered",
                local: { iv, data },
              };
            }),
          );
          await write("messages", (s) => batch.forEach((m) => s.put(m)));
        }
        const pre = performance.now();
        const box = await open();
        const initMs = Math.round(performance.now() - pre);
        if (target < 25001) {
          await box.pump();
          reads = renders = 0;
          calls = [];
          const t = performance.now();
          for (let i = 0; i < 5; i++) await box.pump(false);
          const elapsed = performance.now() - t;
          if (
            reads ||
            renders ||
            calls.some((path) => path !== "/api/rooms/page")
          )
            throw Error("idle sync did redundant work");
          const rows = box.timeline(room).messages;
          if (
            rows.length !== target ||
            (await box.page(rows.slice(-45).map((row) => row.id))).size !== 45
          )
            throw Error("history mismatch");
          console.log(
            JSON.stringify({
              history: target,
              openMs: initMs,
              fiveSyncsMs: elapsed,
              fullReads: reads,
              paints: renders,
            }),
          );
          box.stop();
          continue;
        }
        const password = crypto.randomUUID();
        const armored = await box.backup(password);
        const file = new File([armored], "backup.asc");
        await write("messages", (s) => s.clear());
        console.log("restoring", target, "messages", file.size, "bytes");
        await box.restore(file, password);
      }
    })
    .catch((error) => {
      if (!/Execution context was destroyed/.test(error.message)) throw error;
    });
  await navigation;
  const count = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open("ichat-preview-v1", 2);
        r.onsuccess = () => {
          const n = r.result
            .transaction("messages")
            .objectStore("messages")
            .count();
          n.onsuccess = () => resolve(n.result);
          n.onerror = () => reject(n.error);
        };
      }),
  );
  assert.equal(count, 25001);
  console.log("PASS restoring 25001 encrypted messages");
  const legacyPassword = randomUUID();
  const pair = await pgp.generateKey({
    type: "ecc",
    curve: "nistP256",
    userIDs: [{ name: "test legacy" }],
  });
  const legacyId = randomUUID();
  const legacy = await pgp.encrypt({
    message: await pgp.createMessage({
      text: JSON.stringify({
        version: 1,
        account: "fixture-a",
        secret: pair.privateKey,
        items: [
          {
            id: legacyId,
            room: randomUUID(),
            sender: "fixture-a",
            created: new Date().toISOString(),
            status: "delivered",
            body: { kind: "text", text: "legacy message" },
          },
        ],
      }),
    }),
    passwords: [legacyPassword],
  });
  const reload = page.waitForEvent("framenavigated");
  await page
    .evaluate(
      async ({ legacy, password }) => {
        const { mailbox } = await import("/mailbox.js");
        const current = await new Promise((resolve) => {
          const req = indexedDB.open("ichat-preview-v1", 2);
          req.onsuccess = () => {
            const id = req.result
              .transaction("meta")
              .objectStore("meta")
              .get("identity");
            id.onsuccess = () => resolve(id.result);
          };
        });
        window.fetch = async () => Response.json({});
        const box = await mailbox(
          current,
          () => {},
          () => {},
        );
        await box.restore(new File([legacy], "legacy.asc"), password);
      },
      { legacy, password: legacyPassword },
    )
    .catch((error) => {
      if (!/Execution context was destroyed/.test(error.message)) throw error;
    });
  await reload;
  assert.ok(
    await page.evaluate(
      (id) =>
        new Promise((resolve) => {
          const req = indexedDB.open("ichat-preview-v1", 2);
          req.onsuccess = () => {
            const read = req.result
              .transaction("messages")
              .objectStore("messages")
              .get(id);
            read.onsuccess = () => resolve(!!read.result.local);
          };
        }),
      legacyId,
    ),
  );
  console.log("PASS V1 backup import");
} finally {
  await browser.close();
}
