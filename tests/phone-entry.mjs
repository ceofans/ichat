import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, devices } from "playwright-core";
import { emulateStandalone } from "./demo-session.mjs";

const base = process.env.TEST_ORIGIN || "http://127.0.0.1:18762";
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || "msedge" });
try {
  for (const [layout, options] of [
    ["desktop", { viewport: { width: 1280, height: 800 } }],
    ["iphone", devices["iPhone 13"]],
    ["iphone-chrome", { ...devices["iPhone 13"], userAgent: devices["iPhone 13"].userAgent
      .replace(/OS \d+(?:_\d+)*/, "OS 18_6").replace(/Version\/[^ ]+/, "CriOS/148.0.0.0") }],
    ["android", devices["Pixel 7"]],
  ]) {
    const context = await browser.newContext(options);
    // Test the per-browser fallback when the browser offers no installation prompt.
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "install", { configurable: true, value: undefined });
      window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); e.stopImmediatePropagation(); }, true);
    });
    const page = await context.newPage();
    const install = page.getByRole("button", { name: "一秒安装 iChat", exact: true });
    const challenges = [];
    page.on("response", (r) => {
      if (r.headers()["www-authenticate"]) challenges.push(r.status());
    });
    for (const path of ["/", "/access#retired-example"]) {
      await page.goto(base + path);
      await page.getByRole("heading", { name: "iChat", exact: true }).waitFor();
      await install.waitFor();
      const film = page.locator(".launch-film video");
      await page.waitForFunction(() => document.querySelector("video")?.currentTime > 0);
      assert.deepEqual(await film.evaluate(v => [v.loop, v.muted, v.playsInline, v.duration]), [true, true, true, 10]);
      if (path === "/") {
        await film.evaluate(v => { v.currentTime = v.duration - .3; });
        await page.waitForFunction(() => {
          const video = document.querySelector("video");
          return video && !video.seeking && !video.paused && video.currentTime < 1;
        });
      }
      await page.getByRole("button", { name: "开启声音" }).click();
      assert.equal(await film.evaluate(v => v.muted), false);
      await page.getByRole("button", { name: "关闭声音" }).click();
      await page.getByRole("button", { name: "暂停背景视频" }).click();
      assert.equal(await film.evaluate(v => v.paused), true);
      assert.equal(await page.locator("#phone-form, .workspace").count(), 0);
      assert.equal(await page.getByRole("link", { name: /继续|返回消息|推送检测/ }).count(), 0);
      const url = new URL(page.url());
      assert.equal(url.pathname, "/");
      assert.equal(url.hash, "");
      assert.equal(await page.locator('input[type="password"]').count(), 0);
      assert.equal(await page.getByText(/内测口令|选择测试账号/).count(), 0);
    }
    await install.click();
    const instructions = { desktop: /浏览器地址栏的安装/, iphone: /Safari 工具栏的共享/, "iphone-chrome": /Chrome 地址栏右侧的分享/, android: /打开浏览器菜单/ };
    const sheet = page.getByRole("dialog", { name: "安装 iChat" });
    await sheet.getByRole("listitem").filter({ hasText: instructions[layout] }).waitFor();
    if (layout.startsWith("iphone")) assert.equal(await sheet.getByText(/复制网址/).count(), 0);
    if (layout === "iphone-chrome") assert.doesNotMatch(await sheet.innerText(), /Safari/);
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    if (process.env.TEST_EXPECT_BUILD)
      assert.equal(await page.locator('meta[name="ichat-build"]').getAttribute("content"), process.env.TEST_EXPECT_BUILD);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(challenges, []);
    assert.ok(!(await context.cookies()).some((c) => /ichat-gate/.test(c.name)));
    if (process.env.SCREENSHOT_DIR) {
      await mkdir(process.env.SCREENSHOT_DIR, { recursive: true });
      const name = "install-" + layout;
      await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, name + ".png") });
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await page.getByRole("button", { name: "播放背景视频" }).waitFor();
    assert.equal(await page.locator("video").getAttribute("src"), null);
    await page.getByRole("button", { name: "播放背景视频" }).click();
    await page.waitForFunction(() => document.querySelector("video")?.currentTime > 0);
    await page.goto(base + "/push");
    await page.getByRole("heading", { name: "推送检测", exact: true }).waitFor();
    await page.getByRole("button", { name: "手机号登录" }).click();
    await install.waitFor();
    assert.equal(await page.locator("#phone-form").count(), 0);
    if (layout === "iphone") {
      await emulateStandalone(page);
      await page.goto(base);
      await page.getByLabel("中国大陆手机号").waitFor();
      assert.equal(await page.evaluate(() => matchMedia("(display-mode: standalone)").matches), false);
    }
    await context.close();
    console.log("PASS home and retired invite on", layout);
  }
} finally {
  await browser.close();
}
