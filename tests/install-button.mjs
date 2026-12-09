import assert from "node:assert/strict";
import { chromium, devices } from "playwright-core";

const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:18762";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const context = await browser.newContext({ ...devices["Pixel 7"], reducedMotion: "reduce" });
  await context.addInitScript(() => {
    window.installCalls = [];
    window.addEventListener("beforeinstallprompt", event => {
      if (event.isTrusted) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true);
    Object.defineProperty(navigator, "install", { configurable: true, value: undefined });
    window.offerInstall = outcome => {
      const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
        prompt() {
          window.installCalls.push(navigator.userActivation.isActive);
          return Promise.resolve();
        },
        userChoice: Promise.resolve({ outcome }),
      });
      window.dispatchEvent(event);
    };
  });
  const page = await context.newPage();
  await page.goto(origin);
  const button = page.getByRole("button", { name: "一秒安装 iChat", exact: true });
  const guide = page.getByRole("dialog");
  for (const outcome of ["dismissed", "accepted"]) {
    await page.evaluate(outcome => window.offerInstall(outcome), outcome);
    await button.click();
    assert.equal(await guide.count(), 0);
    assert.equal(await page.locator("#notice").textContent(), "");
  }
  assert.deepEqual(await page.evaluate(() => window.installCalls), [true, true]);
  await button.click();
  await guide.waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await guide.waitFor({ state: "detached" });
  assert.match(await page.locator("#notice").textContent(), /iChat 图标/);
  assert.equal(await page.locator("#phone-form").count(), 0);
  console.log("PASS native prompt invoked under user activation, dismiss, retry and installation event (simulated browser events)");
} finally {
  await browser.close();
}
