// Run against a disposable local hub. Email fixtures never use an external provider.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { emulateStandalone, isLoopback } from "./demo-session.mjs";
const base = process.env.QA_ORIGIN || "http://127.0.0.1:18762";
assert.ok(isLoopback(base));
const browser = await chromium.launch({
  channel: "chrome",
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
  ],
});
const errors = [];
async function user() {
  const ctx = await browser.newContext({
    permissions: ["microphone"],
    viewport: { width: 1280, height: 900 },
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.exposeFunction("qaViolation", (directive) =>
    errors.push(directive),
  );
  await page.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (e) =>
      window.qaViolation(e.effectiveDirective),
    ),
  );
  await emulateStandalone(page);
  await page.goto(base);
  await page.locator('[data-mode="register"]').click();
  await page.locator("#reg-email").fill(randomUUID() + "@example.invalid");
  const pass = randomUUID();
  await page.locator("#reg-pass").fill(pass);
  await page.locator("#reg-pass2").fill(pass);
  await page.locator("#auth-reg-submit").click();
  await page.locator(".workspace").waitFor();
  const identity = await (await ctx.request.get(base + "/api/session")).json();
  return { page, identity, pass };
}
async function fileFrom(a, b, file, selector) {
  await a.locator("#attach").click();
  const chooser = a.waitForEvent("filechooser");
  await a.locator("#attach-file").click();
  await (await chooser).setFiles(file);
  const card = b
    .locator(".message.in button.file-card")
    .filter({ hasText: file.name });
  if (file.mimeType.startsWith("image/"))
    await b.getByAltText(file.name).click();
  else await card.click();
  await b.locator(selector).waitFor({ state: "attached" });
  await b
    .locator("dialog[open]")
    .getByRole("button", { name: "关闭", exact: true })
    .click();
}
try {
  const a = await user(),
    b = await user();
  await a.page.locator("#more").click();
  await a.page.locator("#menu [data-action=friend]").click();
  await a.page.locator("#friend-query").fill(String(b.identity.uid));
  await a.page.locator("#direct-add-form button").click();
  await a.page.getByText("已发送好友申请", { exact: true }).waitFor();
  assert.equal(
    (await (await b.page.request.get(base + "/api/rooms/list")).json()).rooms
      .length,
    0,
  );
  await b.page.locator("#contacts").click();
  await b.page.locator("[data-action=requests]").click();
  await b.page.getByRole("button", { name: "接受", exact: true }).click();
  await a.page.locator(".person[data-room]").first().click();
  await b.page.evaluate(() => {
    const realFetch = window.fetch;
    window.attempts = { ack: 0, file: 0 };
    window.fetch = async (path, options) => {
      const key =
        path === "/api/rooms/ack"
          ? "ack"
          : /^\/api\/rooms\/blob\/.+\/ack$/.test(path)
            ? "file"
            : "";
      if (key && ++window.attempts[key] === 1)
        throw new TypeError("test offline");
      return realFetch(path, options);
    };
  });
  await a.page.locator("#draft").fill("安全修复测试");
  await a.page.locator("#send").click();
  await b.page
    .locator(".message.in .text")
    .filter({ hasText: "安全修复测试" })
    .waitFor();
  await a.page.locator(".message.out").filter({ hasText: "已送达" }).waitFor();
  assert.equal(await b.page.locator(".message.in").count(), 1);
  assert.equal(await b.page.evaluate(() => window.attempts.ack), 2);
  console.log(
    "PASS registration, approval, failed message ACK, replay without duplicates",
  );
  await a.page.locator("#voice").click();
  const hold = a.page.locator("#hold-voice");
  await hold.hover();
  await a.page.mouse.down();
  await a.page.locator(".voice-timer").waitFor();
  await a.page.waitForTimeout(1500);
  await a.page.mouse.up();
  await b.page.locator(".message.in .voice-btn").last().click();
  await a.page.locator("#voice").click();
  console.log("PASS virtual microphone and voice delivery");
  await fileFrom(
    a.page,
    b.page,
    {
      name: "fixture.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("synthetic text"),
    },
    ".preview-text",
  );
  await b.page.waitForFunction(() => window.attempts.file >= 2);
  console.log("PASS retry after failed file ACK");
  if (process.env.QA_PREVIEW_DIR) {
    for (const [name, mimeType, selector] of [
      ["fixture.pdf", "application/pdf", ".preview-pdf"],
      [
        "fixture.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".preview-doc p",
      ],
      [
        "fixture.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "dialog table td",
      ],
      ["fixture.png", "image/png", ".preview-img"],
      ["fixture.wav", "audio/wav", "dialog audio"],
      ["fixture.mp4", "video/mp4", "dialog video"],
    ])
      await fileFrom(
        a.page,
        b.page,
        {
          name,
          mimeType,
          buffer: await readFile(join(process.env.QA_PREVIEW_DIR, name)),
        },
        selector,
      );
  }
  await a.page.locator("#attach").click();
  const chooser = a.page.waitForEvent("filechooser");
  await a.page.locator("#attach-file").click();
  const size = 11 * 1024 * 1024 + 17;
  await (
    await chooser
  ).setFiles({
    name: "synthetic.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.alloc(size, 31),
  });
  await b.page.locator("#accept-direct").click();
  await b.page
    .getByText("接收完成 · SHA-256 校验一致")
    .waitFor({ timeout: 30000 });
  const dl = b.page.waitForEvent("download");
  await b.page.locator("#save-direct").click();
  const bytes = await readFile(await (await dl).path());
  assert.deepEqual(bytes, Buffer.alloc(size, 31));
  for (const p of [a.page, b.page])
    await p.locator("dialog[open] .close-panel").click();
  console.log("PASS direct transfer with 11 MiB and partial final chunk");

  const passphrase = randomUUID();
  await b.page.locator("#profile").click();
  await b.page.locator('[data-action="backup"]').click();
  await b.page.locator("#backup-pass").fill(passphrase);
  const download = b.page.waitForEvent("download");
  await b.page.locator("#export-backup").click();
  const archive = await readFile(await (await download).path());
  await b.page.locator("dialog[open] .close-panel").click();
  await b.page.close();
  const fresh = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  fresh.on("pageerror", (e) => errors.push(e.message));
  fresh.setDefaultTimeout(12000);
  await emulateStandalone(fresh);
  await fresh.goto(base);
  await fresh.locator("#auth-id").fill(String(b.identity.uid));
  await fresh.locator("#auth-pass").fill(b.pass);
  await fresh.locator("#auth-login-submit").click();
  await fresh.locator(".person[data-room]").first().click();
  await a.page.locator("#conn").filter({ hasText: "设备已变更" }).waitFor();
  await fresh.locator("#draft").fill("换机暂存消息");
  await fresh.locator("#send").click();
  await fresh.locator(".message.out").filter({ hasText: "已发送" }).waitFor();
  await a.page.reload();
  await a.page.locator("#conn").filter({ hasText: "设备已变更" }).waitFor();
  assert.equal(
    await a.page.getByText("换机暂存消息", { exact: true }).count(),
    0,
  );
  const firstRoom = await a.page
    .locator(".person.current")
    .getAttribute("data-room");
  const c = await user();
  const invite = await a.page.request.post(base + "/api/rooms/invite", {
    headers: { Origin: base },
    data: {},
  });
  const joined = await c.page.request.post(base + "/api/rooms/join", {
    headers: { Origin: base },
    data: await invite.json(),
  });
  const secondRoom = (await joined.json()).id;
  await c.page.locator(".person[data-room]").click();
  await c.page.locator("#draft").fill("独立会话消息");
  await c.page.locator("#send").click();
  await c.page.locator(".message.out").filter({ hasText: "已送达" }).waitFor();
  await a.page.locator('[data-room="' + secondRoom + '"]').click();
  await a.page
    .locator("#history")
    .getByText("独立会话消息", { exact: true })
    .waitFor();
  await a.page.locator('[data-room="' + firstRoom + '"]').click();
  await a.page.locator("#conn").filter({ hasText: "设备已变更" }).waitFor();
  console.log("PASS unaffected conversation during key change");
  await a.page.locator("#room-details").click();
  await a.page.locator("#trust").click();
  await a.page
    .locator("#history")
    .getByText("换机暂存消息", { exact: true })
    .waitFor();
  await fresh.locator(".message.out").filter({ hasText: "已送达" }).waitFor();
  console.log(
    "PASS changed key remains untrusted across reload, confirmation replays pending message",
  );
  await fresh.locator("#goBack").click();
  await fresh.locator("#profile").click();
  await fresh.locator('[data-action="backup"]').click();
  await fresh.locator("#backup-pass").fill(passphrase);
  await fresh
    .locator("#backup-file")
    .setInputFiles({
      name: "backup.asc",
      mimeType: "application/octet-stream",
      buffer: archive,
    });
  await Promise.all([
    fresh.waitForEvent("framenavigated"),
    fresh.locator("#restore-backup").click(),
  ]);
  await fresh.locator(".person[data-room]").first().click();
  await fresh
    .locator("#history")
    .getByText("安全修复测试", { exact: true })
    .waitFor();
  await fresh
    .locator("button.file-card")
    .filter({ hasText: "fixture.txt" })
    .click();
  assert.equal(
    await fresh.locator(".preview-text").innerText(),
    "synthetic text",
  );
  console.log(
    "PASS cross-device encrypted backup, text and attachment preview",
  );
  const group = await a.page.request.post(base + "/api/rooms/group", {
    headers: { Origin: base },
    data: {
      title: "测试群",
      members: [a.identity.account, b.identity.account],
    },
  });
  assert.equal(group.status(), 200);
  await fresh.goto(base + "/admin");
  await fresh.locator("#admin-root").waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS small-file transfer, previews, group and admin page");
} finally {
  await browser.close();
}
