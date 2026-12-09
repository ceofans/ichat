import { chromium } from "playwright-core";
import { isLoopback, loginFixture } from "./demo-session.mjs";
const base = process.env.TEST_ORIGIN || "http://127.0.0.1:18762";
// An empty userDataDir gives each run a fresh regular profile, including its push service.
const context = await chromium.launchPersistentContext("", {
  channel: process.env.CHROME_CHANNEL || "chrome",
  headless: process.env.HEADED !== "1",
  ignoreDefaultArgs: ["--disable-background-networking"],
});
try {
  if (isLoopback(base)) await loginFixture(context, base, process.env.TEST_ACCOUNT || "lin");
  else if (process.env.HEADED !== "1") throw Error("Use HEADED=1 to sign in with your phone for a live push test");
  await context.grantPermissions(["notifications"], { origin: base });
  const page = await context.newPage();
  const details = await (
    await context.newCDPSession(page)
  ).send("Browser.getVersion");
  console.log("Browser", details.product);
  await page.goto(base + "/push");
  if (!isLoopback(base)) {
    await page.locator("#choose").click();
    console.log("Sign in from the installed iChat in this test profile.");
    await page.waitForFunction(async () => (await fetch("/api/session", { cache: "no-store" })).ok, null,
      { polling: 2000, timeout: 180000 });
    await page.goto(base + "/push");
  }
  await page.waitForFunction(() =>
    document.querySelector("#sub")?.textContent.includes("已授权"),
  );
  await page.locator("#subscribe").click();
  try {
    await page.waitForFunction(
      () =>
        !document.querySelector("#test").disabled ||
        document.querySelector("#notice.visible"),
      {},
      { timeout: 40000 },
    );
  } catch {}
  if (await page.locator("#test").isDisabled()) {
    // Capture only the error class; subscription endpoints and keys are never recorded.
    const msg = await page.locator("#notice").textContent();
    console.log(
      "INCONCLUSIVE subscription",
      /denied|权限|授权/i.test(msg)
        ? "permission denied"
        : /service|服务/i.test(msg)
          ? "push service unavailable"
          : "not obtained",
    );
  } else {
    console.log("Subscribed:", await page.locator("#sub").innerText());
    await page.evaluate(() => {
      window.observedTestPush = false;
      navigator.serviceWorker.addEventListener("message", (event) => {
        if (event.data === "qa-observed-push") window.observedTestPush = true;
      });
    });
    const worker = context
      .serviceWorkers()
      .find((w) => w.url() === base + "/sw.js");
    if (worker)
      await worker.evaluate(() => {
        self.addEventListener("push", (event) => {
          if (event.isTrusted)
            event.waitUntil(
              self.clients
                .matchAll({ includeUncontrolled: true })
                .then((tabs) => {
                  for (const tab of tabs) tab.postMessage("qa-observed-push");
                }),
            );
        });
      });
    await page.locator("#test").click();
    await page.waitForFunction(
      () =>
        /已受理|失败|已取消/.test(
          document.querySelector(".trial strong")?.textContent || "",
        ),
      {},
      { timeout: 30000 },
    );
    console.log(
      "Transport:",
      await page.locator(".trial strong").first().textContent(),
    );
    const shown = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      for (let i = 0; i < 60; i++) {
        if ((await reg.getNotifications({ tag: "ichat-push-test" })).length)
          return true;
        await new Promise((r) => setTimeout(r, 1000));
      }
      return false;
    });
    console.log(
      "Worker push event observed:",
      await page.evaluate(() => window.observedTestPush),
    );
    console.log("Foreground browser notification object:", shown);
    await page.locator("#revoke").click();
    await page.waitForFunction(() => document.querySelector("#test").disabled);
  }
  await page.evaluate(() =>
    fetch("/api/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
  );
} finally {
  await context.close();
}
