import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, devices } from "playwright-core";

// Run with the loopback application and its disposable SMS inbox.
const base = "http://127.0.0.1:18762";
const manifestId = base + "/";
const inbox = process.env.QA_SMS_INBOX;
assert.ok(inbox, "Set QA_SMS_INBOX to the local room-sms-provider inbox");
const desktop = process.argv.includes("--desktop");
const layout = desktop ? "desktop" : "mobile";
const numberSuffix = desktop ? "2" : "3";
const options = desktop ? { viewport: { width: 1280, height: 800 } } : devices["Pixel 7"];
const context = await chromium.launchPersistentContext("", { channel: "chrome", ...options });
const tab = context.pages()[0];
const controller = await context.newCDPSession(tab);
let installed = false;

async function launch() {
  const [page] = await Promise.all([
    context.waitForEvent("page"),
    controller.send("PWA.launch", { manifestId }),
  ]);
  await page.waitForURL(manifestId);
  await page.locator("main:not([aria-busy])").waitFor({ state: "attached" });
  assert.ok(await page.evaluate(() => matchMedia("(display-mode: standalone)").matches));
  return page;
}

async function screenshot(page, name) {
  if (!process.env.SCREENSHOT_DIR) return;
  await mkdir(process.env.SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, name + ".png") });
}

try {
  const calls = [];
  tab.on("request", (r) => { if (r.url().startsWith(base + "/api/")) calls.push(r.url()); });
  await tab.goto(manifestId);
  await tab.getByRole("button", { name: "一秒安装 iChat", exact: true }).waitFor();
  await tab.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  assert.equal(await tab.locator("#phone-form, .workspace").count(), 0);
  assert.ok(!(await tab.evaluate(() => caches.keys())).some((k) => k.startsWith("ichat-shell-")));
  assert.deepEqual(calls, []);
  await controller.send("PWA.install", { manifestId });
  installed = true;
  await controller.send("PWA.changeAppUserSettings", { manifestId, displayMode: "standalone" });
  assert.equal(await tab.locator("#phone-form").count(), 0);

  const first = await launch();
  await first.getByLabel("中国大陆手机号").waitFor();
  assert.equal(await first.locator('input[type=password]').count(), 0);
  assert.ok(await first.evaluate(async () => !!(await caches.match("/.shell-ready"))));
  assert.equal(await first.locator(".launch-film").count(), 0);
  assert.equal(await first.evaluate(async () => {
    for (const name of await caches.keys()) {
      const requests = await (await caches.open(name)).keys();
      if (requests.some(request => new URL(request.url).pathname.startsWith("/landing/"))) return true;
    }
    return false;
  }), false);
  await screenshot(first, layout + "-standalone-login");
  await first.getByLabel("中国大陆手机号").fill("1990000000" + numberSuffix);
  await first.getByRole("button", { name: "获取验证码" }).click();
  await first.getByLabel("6 位短信验证码").waitFor();
  await first.getByLabel("6 位短信验证码").fill((await readFile(join(inbox, numberSuffix + ".txt"), "utf8")).trim());
  await first.getByRole("button", { name: "验证并登录" }).click();
  await first.getByRole("heading", { level: 1, name: "消息", exact: true }).waitFor();
  const original = await (await first.request.get(base + "/api/session")).json();
  assert.ok(original.account && original.device);
  await first.close();

  await tab.reload();
  await tab.getByRole("button", { name: "一秒安装 iChat", exact: true }).waitFor();
  assert.equal(await tab.locator("#phone-form, .workspace").count(), 0);
  assert.deepEqual(calls, []);
  const next = await launch();
  await next.getByRole("heading", { level: 1, name: "消息", exact: true }).waitFor();
  assert.equal(await next.locator("#phone-form").count(), 0);
  const session = await (await next.request.get(base + "/api/session")).json();
  assert.equal(session.account, original.account);
  assert.equal(session.device, original.device);
  await screenshot(next, layout + "-standalone-messages");
  await next.close();
  console.log("PASS", layout, "download page before and after signup, standalone SMS registration and authenticated relaunch");
} finally {
  try {
    if (installed) await controller.send("PWA.uninstall", { manifestId });
  } finally {
    await context.close();
  }
}
