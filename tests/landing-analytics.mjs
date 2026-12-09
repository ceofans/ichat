import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { preview } from "vite";
import { emulateStandalone } from "./demo-session.mjs";

const origin = "https://ichat.cool";
const framePath = "/landing/visits-v1.html";
const tag = "https://hm.baidu.com/hm.js?cac5b299bccf57465de324918ba61bba";
const live = process.argv.includes("--live");
const config = await readFile("deploy/hk/nginx-https.conf", "utf8");
const defaultPolicy = config.match(/^    default "(default-src [^"]+)";/m)[1];
const framePolicy = config.match(/^    \/landing\/visits-v1\.html "([^"]+)";/m)[1];
const local = live ? null : await preview({
  root: "apps/web", build: { outDir: resolve("dist") }, preview: { host: "127.0.0.1", port: 0 },
});
const browser = await chromium.launch({ channel: "chrome", args: ["--no-proxy-server"] });
try {
  for (const [name, path, selector] of [
    ["home", "/?source=test#example", ".launch-cta"],
    ["install", "/install", ".launch-cta"],
    ["push", "/push", "h1"],
    ["login", "/", "#phone-form"],
    ["messages", "/", ".workspace"],
    ["direct frame", framePath, "body"],
  ]) {
    const page = await browser.newPage({ reducedMotion: "reduce", serviceWorkers: "block" });
    const calls = [];
    await page.addInitScript(() => { delete Navigator.prototype.serviceWorker; });
    if (name === "login" || name === "messages") await emulateStandalone(page);
    await page.routeWebSocket("**/*", () => {});
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        calls.push(url.href);
        // Exercise browser loading and CSP without generating visits in Baidu reports.
        if (url.href === tag) return route.fulfill({ contentType: "text/javascript", body: "" });
        return route.abort();
      }
      if (url.pathname.startsWith("/api/")) {
        if (name === "messages") {
          const fixtures = {
            "/api/session": { account: "lin", device: "00000000-0000-4000-8000-000000000001" },
            "/api/rooms/profile": { ok: true },
            "/api/rooms/list": { rooms: [] },
            "/api/rooms/page": { rows: [], more: false },
          };
          if (Object.hasOwn(fixtures, url.pathname)) return route.fulfill({ json: fixtures[url.pathname] });
        }
        return route.fulfill({ status: 401, json: { error: "请登录" } });
      }
      if (live) return route.continue();
      const response = await route.fetch({ url: new URL(url.pathname, local.resolvedUrls.local[0]).href });
      return route.fulfill({ response, headers: {
        ...response.headers(),
        "content-security-policy": url.pathname === framePath ? framePolicy : defaultPolicy,
      } });
    });
    await page.goto(origin + path);
    await page.locator(selector).first().waitFor({ state: "attached", timeout: live ? 90000 : 30000 });
    if (name === "home") {
      const frame = page.frame({ url: origin + framePath });
      assert.ok(frame);
      await frame.waitForLoadState();
      assert.equal(await frame.evaluate(() => window.origin), "null");
      assert.equal(await frame.evaluate(() => document.referrer), "");
      assert.deepEqual(await frame.evaluate(() => window._hmt), [["_setAutoPageview", false], ["_trackPageview", "/"]]);
      assert.equal(await page.evaluate(() => "_hmt" in window), false);
    }
    assert.deepEqual(calls, name === "home" ? [tag] : []);
    await page.context().close();
    console.log("PASS analytics scope:", name);
  }
} finally {
  await browser.close();
  await local?.close();
}
