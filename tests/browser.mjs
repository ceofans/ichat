import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { loginFixture, emulateStandalone } from "./demo-session.mjs";
import { chromium } from "playwright-core";
const base = process.env.TEST_ORIGIN || "http://127.0.0.1:18762";
const browser = await chromium.launch({
  channel: process.env.CHROME_CHANNEL || "chrome",
  headless: true,
});
const a = await browser.newContext({
  viewport: { width: 1280, height: 840 },
});
const b = await browser.newContext({
  viewport: { width: 393, height: 850 },
  isMobile: true,
  hasTouch: true,
});
const pa = await a.newPage(),
  pb = await b.newPage();
for (const p of [pa, pb]) {
  await p.addInitScript(() => {
    window.sentTones = [];
    const start = OscillatorNode.prototype.start;
    const stop = OscillatorNode.prototype.stop;
    const started = new WeakMap();
    OscillatorNode.prototype.start = function (at) {
      started.set(this, at);
      return start.call(this, at);
    };
    OscillatorNode.prototype.stop = function (at) {
      const result = stop.call(this, at);
      if (started.has(this))
        window.sentTones.push({
          duration: at - started.get(this),
          state: this.context.state,
        });
      return result;
    };
  });
}
const toneCount = (p) => p.evaluate(() => window.sentTones.length);
const problems = [];
for (const p of [pa, pb])
  p.on("pageerror", (e) => problems.push(e.name + ": " + e.message));
const waitText = (p, selector, text) =>
  p.waitForFunction(
    ([s, t]) => document.querySelector(s)?.textContent.includes(t),
    [selector, text],
    { timeout: 18000 },
  );
const hasMsg = (p, phrase, status) =>
  p.waitForFunction(
    ([phrase, status]) =>
      Array.from(document.querySelectorAll(".message")).some(
        (el) =>
          el.querySelector(".text")?.textContent === phrase &&
          (!status || el.textContent.includes(status)),
      ),
    [phrase, status],
    { timeout: 25000 },
  );
const check = (msg) => console.log("PASS", msg);
async function enter(p, person) {
  await emulateStandalone(p);
  await loginFixture(p.context(), base, person);
  await p.goto(base + "/?legacy=1");
  await waitText(p, "#conn", "已连接");
}
const shot = async (p, name) => {
  if (process.env.SCREENSHOT_DIR) {
    await mkdir(process.env.SCREENSHOT_DIR, { recursive: true });
    await p.screenshot({
      path: process.env.SCREENSHOT_DIR + "/" + name + ".png",
    });
  }
};
try {
  await pa.goto(base);
  await pa.getByRole("button", { name: "一秒安装 iChat", exact: true }).waitFor();
  await shot(pa, "install-desktop");
  const sw = await pa.evaluate(
    async () =>
      !!(
        await Promise.race([
          navigator.serviceWorker.ready,
          new Promise((_, reject) =>
            setTimeout(
              () => reject(Error("Service worker activation timeout")),
              12000,
            ),
          ),
        ])
      ).active,
  );
  assert.equal(sw, true);
  assert.equal(
    await pa.evaluate(async () =>
      (await caches.keys()).some((k) => k.startsWith("ichat-shell-")),
    ),
    false,
  );
  check("browser entry and service worker, no standalone precache in tab");
  await enter(pa, "lin");
  await enter(pb, "yu");
  await pb.locator("#peer").click();
  check("independent logins and WSS connections on desktop and mobile layouts");
  await pa.getByRole("button", { name: "发送", exact: true }).click();
  await hasMsg(pb, "你好，我已进入测试会话。");
  await hasMsg(pa, "你好，我已进入测试会话。", "已送达");
  check("WebSocket message persisted by receiver, ACK returned to sender");
  const tone = await pa.evaluate(() => window.sentTones);
  assert.equal(tone.length, 1);
  assert.equal(tone[0].state, "running");
  assert.ok(Math.abs(tone[0].duration - 0.12) < 0.001);
  assert.equal(await toneCount(pb), 0);
  await b.setOffline(true);
  await pb.locator("#phrase").selectOption("3");
  await pb.getByRole("button", { name: "发送", exact: true }).click();
  await hasMsg(pb, "网络已恢复，消息送达。", "待发送");
  assert.equal(await toneCount(pb), 0);
  await b.setOffline(false);
  await hasMsg(pa, "网络已恢复，消息送达。");
  await hasMsg(pb, "网络已恢复，消息送达。", "已送达");
  assert.equal(await toneCount(pb), 1);
  assert.equal(await toneCount(pa), 1);
  check(
    "120 ms sender tone after server confirmation, silent while queued or receiving",
  );
  await shot(pb, "chat-mobile");
  await shot(pa, "chat-desktop");
  check("offline queue, automatic reconnect, delivery receipt");
  const replay = [
    ["2", "我们来试试离线消息。"],
    ["4", "稍后再聊。"],
    ["5", "今天的测试完成了。"],
  ];
  for (const [code, phrase] of replay) {
    await b.setOffline(true);
    await waitText(pb, "#conn", "离线");
    await pb.locator("#phrase").selectOption(code);
    await pb.getByRole("button", { name: "发送", exact: true }).click();
    await hasMsg(pb, phrase, "待发送");
    await b.setOffline(false);
    await b.setOffline(true);
    await b.setOffline(false);
    await hasMsg(pa, phrase);
    await hasMsg(pb, phrase, "已送达");
    assert.equal(
      await pa.locator(".message.in").filter({ hasText: phrase }).count(),
      1,
    );
  }
  check("three rapid disconnect/reconnect cycles, each delivered exactly once");
  assert.equal(await toneCount(pb), 4);
  await pb.reload();
  await waitText(pb, "#conn", "已连接");
  await pb.locator("#peer").click();
  await hasMsg(pb, "网络已恢复，消息送达。", "已送达");
  assert.equal(
    await pb
      .locator(".message")
      .filter({ hasText: "网络已恢复，消息送达。" })
      .count(),
    1,
  );
  check("reload restores IndexedDB history without duplicates");
  assert.equal(await toneCount(pb), 0);
  await pa.locator("#profile").click();
  await pa.getByRole("checkbox", { name: "发送提示音" }).uncheck();
  await pa.reload();
  await waitText(pa, "#conn", "已连接");
  await pa.locator("#profile").click();
  assert.equal(
    await pa.getByRole("checkbox", { name: "发送提示音" }).isChecked(),
    false,
  );
  await pa.locator("#messages").click();
  await pa.locator("#phrase").selectOption("1");
  await pa.getByRole("button", { name: "发送", exact: true }).click();
  await hasMsg(pa, "收到，连接正常。", "已送达");
  assert.equal(await toneCount(pa), 0);
  check("history replay stays quiet and muting survives reload");
  await pa.goto(base + "/push");
  await pa.getByRole("heading", { name: "设备实测" }).waitFor();
  assert.equal(await pa.locator("#caps>div").count(), 4);
  await shot(pa, "push-desktop");
  check("separate push capability view and device audit controls");
  await pb.goto(base + "/?legacy=1");
  await waitText(pb, "#conn", "已连接");
  const cacheReady = await pb.evaluate(async () => {
    for (const k of await caches.keys()) {
      if (
        k.startsWith("ichat-shell-") &&
        (await (await caches.open(k)).match("/.shell-ready"))
      )
        return true;
    }
    return false;
  });
  assert.equal(cacheReady, true);
  await b.setOffline(true);
  await pb.reload();
  await pb.locator("#peer").click();
  await hasMsg(pb, "网络已恢复，消息送达。");
  await b.setOffline(false);
  await waitText(pb, "#conn", "已连接");
  check("standalone-mode precache, offline cold navigation and cached history");
  await pb.locator("#goBack").click();
  await pb.locator("#profile").click();
  await pb.locator("#logout").click();
  await pb.locator("#phone-title").waitFor();
  assert.equal(
    await pb.evaluate(async () => {
      const db = await new Promise((r) => {
        const o = indexedDB.open("ichat-preview-v1");
        o.onsuccess = () => r(o.result);
      });
      return new Promise((r) => {
        const req = db.transaction("messages").objectStore("messages").count();
        req.onsuccess = () => r(req.result);
      });
    }),
    0,
  );
  check("logout revokes session and clears local messages");
  await pa.evaluate(() =>
    fetch("/api/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
  );
  assert.deepEqual(problems, []);
  check("no uncaught page errors");
} catch (error) {
  for (const p of [pa, pb]) {
    if (!p.isClosed())
      console.error(
        "chat state",
        await p.locator("#conn,.message").allTextContents(),
      );
  }
  throw error;
} finally {
  await browser.close();
}
