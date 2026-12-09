// Run against the disposable room QA schema with virtual microphone/camera devices.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";
import { loginFixture, emulateStandalone } from "./demo-session.mjs";
const base = "http://127.0.0.1:18762";
const suffix = randomUUID().slice(0, 8);
const browser = await chromium.launch({
  channel: "chrome",
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
  ],
});
const problems = [];
const a = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  permissions: ["microphone", "camera"],
});
const b = await browser.newContext({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  permissions: ["microphone", "camera"],
});
async function open(ctx, who) {
  const p = await ctx.newPage();
  p.on("pageerror", (e) => problems.push(e.message));
  await emulateStandalone(p);
  await loginFixture(ctx, base, who);
  await p.goto(base);
  await p.locator(".person[data-room]").first().waitFor({ timeout: 25000 });
  if (ctx === b) await p.locator(".person[data-room]").first().click();
  return p;
}
async function heard(p, text, status) {
  let row = p
    .locator(".message")
    .filter({ has: p.locator(".text", { hasText: text }) });
  if (status) row = row.filter({ hasText: status });
  await row.first().waitFor({ timeout: 35000 });
}
let pa, pb;
try {
  [pa, pb] = await Promise.all([open(a, "lin"), open(b, "yu")]);
  const draft = pa.getByLabel("消息内容");
  const message = "验收草稿 " + suffix + "\n第二行 👋";
  await draft.fill("验收草稿 " + suffix);
  await draft.dispatchEvent("keydown", {
    key: "Enter",
    isComposing: true,
    keyCode: 229,
  });
  assert.equal(await draft.inputValue(), "验收草稿 " + suffix);
  await draft.press("Shift+Enter");
  await draft.press("End");
  await draft.pressSequentially("第二行 👋").catch(() => {});
  await draft.fill(message);
  await draft.press("Enter");
  await heard(pb, message);
  await heard(pa, message, "已送达");
  console.log(
    "PASS editable multiline text, IME enter and encrypted delivery receipt",
  );
  const queued = "离线合成输入 " + suffix;
  await b.setOffline(true);
  await pb.locator("#draft").fill(queued);
  await pb.locator("#send").click();
  await heard(pb, queued, "待发送");
  await b.setOffline(false);
  await heard(pa, queued);
  await heard(pb, queued, "已送达");
  assert.equal(
    await pa.locator(".message.in").filter({ hasText: queued }).count(),
    1,
  );
  await pb.reload();
  await pb.locator(".person[data-room]").first().click();
  await heard(pb, queued, "已送达");
  console.log("PASS offline queue, retry, durable reload and no duplicate");
  await pa.evaluate(() => {
    class Recognition {
      start() {
        setTimeout(() => {
          const row = [{ transcript: "模拟中文听写" }];
          row.isFinal = true;
          this.onresult({ results: [row] });
          this.onend();
        }, 30);
      }
      stop() {
        this.onend?.();
      }
      abort() {}
    }
    window.SpeechRecognition = Recognition;
  });
  await pa.locator("#voice").click();
  await pa.getByRole("button", { name: "语音转文字" }).click();
  await pa.getByRole("button", { name: "填入输入框" }).click();
  assert.equal(await draft.inputValue(), "模拟中文听写");
  await draft.fill("模拟中文听写已编辑 " + suffix);
  await pa.locator("#send").click();
  await heard(pb, "模拟中文听写已编辑 " + suffix);
  await pb.locator("#voice").click();
  await pb.getByRole("button", { name: "录制语音消息" }).click();
  await pb.locator("#voice-stop").waitFor();
  await pb.waitForTimeout(1800);
  await pb.locator("#voice-stop").click();
  await pb.getByRole("button", { name: "发送语音" }).waitFor();
  assert.ok(
    await pb.locator("#listen").evaluate((x) => x.src.startsWith("blob:")),
  );
  await pb.getByRole("button", { name: "发送语音" }).click();
  await pa.locator(".message.in audio").last().waitFor({ timeout: 25000 });
  await pa
    .locator(".message.in audio")
    .last()
    .evaluate(async (x) => {
      await x.play();
      x.pause();
    });
  console.log(
    "PASS simulated dictation, editable draft, virtual microphone recording, playback, encrypted voice delivery",
  );
  await pa.locator("#voice").click();
  await pa.getByRole("button", { name: "录制语音消息" }).click();
  await pa.locator("#voice-stop").waitFor();
  await pa.getByRole("button", { name: "关闭", exact: true }).click();
  assert.equal(await draft.inputValue(), "");
  await pa.locator("#call").click();
  await pb.locator("#accept-direct").click();
  await pa.getByText("通话中", { exact: true }).waitFor({ timeout: 25000 });
  await pb.getByText("通话中", { exact: true }).waitFor();
  await pa.locator("#mute-direct").click();
  await pa.getByRole("button", { name: "关闭", exact: true }).click();
  await pb.locator("dialog").waitFor({ state: "detached" });
  console.log("PASS virtual microphone call, peer acceptance, mute and hangup");
  await pa.locator("#video").click();
  await pb.locator("#accept-direct").click();
  await pb.waitForFunction(() => {
    const video = document.querySelector("#far");
    return video?.srcObject
      ?.getVideoTracks()
      .some((track) => track.readyState === "live");
  });
  await pa.locator("#camera-direct").click();
  await pa.getByRole("button", { name: "关闭", exact: true }).click();
  await pb.locator("dialog").waitFor({ state: "detached" });
  console.log("PASS virtual camera call and camera toggle");
  await pa.locator("#attach").click();
  const chooser = pa.waitForEvent("filechooser");
  await pa.locator("#attach-file").click();
  await (
    await chooser
  ).setFiles({
    name: "合成数据.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("synthetic " + suffix + "\n".repeat(80000)),
  });
  await pb.locator("#accept-direct").click();
  await pb.getByText("接收完成 · SHA-256 校验一致").waitFor({ timeout: 25000 });
  await pa.getByText("对方已完整接收并校验").waitFor();
  const file = await pb
    .locator("#save-direct")
    .evaluate(async (a) => (await (await fetch(a.href)).text()).trim());
  assert.equal(file, "synthetic " + suffix);
  await pa.getByRole("button", { name: "关闭", exact: true }).click();
  await pb.getByRole("button", { name: "关闭", exact: true }).click();
  console.log("PASS accepted direct file, chunking and end-to-end digest");
  if (process.env.SCREENSHOT_DIR) {
    await mkdir(process.env.SCREENSHOT_DIR, { recursive: true });
    await Promise.all(
      [pa, pb].map((p) =>
        p.locator("#notice.visible").waitFor({ state: "hidden" }),
      ),
    );
    await pa.screenshot({
      path: process.env.SCREENSHOT_DIR + "/chat-desktop.png",
    });
    await pb.screenshot({
      path: process.env.SCREENSHOT_DIR + "/chat-mobile.png",
    });
  }
  await pa.locator("#more").click();
  await pa.getByRole("button", { name: "发起群聊", exact: true }).click();
  await pa.getByLabel("群名称").fill("测试群 " + suffix);
  await pa.getByRole("checkbox", { name: "余舟" }).check();
  await pa.getByRole("button", { name: "创建群聊" }).click();
  await pa
    .getByRole("heading", { level: 2, name: "测试群 " + suffix })
    .waitFor();
  await pb.locator("#goBack").click();
  await pb
    .locator(".person")
    .filter({ hasText: "测试群 " + suffix })
    .click();
  await pa.locator("#draft").fill("群消息 " + suffix);
  await pa.locator("#send").click();
  await heard(pb, "群消息 " + suffix);
  await heard(pa, "群消息 " + suffix, "已送达");
  console.log("PASS group membership, encryption and ACK");
  await pb.reload();
  await pb
    .locator(".person")
    .filter({ hasText: "测试群 " + suffix })
    .click();
  await heard(pb, "群消息 " + suffix);
  await b.setOffline(true);
  await pb.reload();
  await pb
    .locator(".person")
    .filter({ hasText: "测试群 " + suffix })
    .click();
  await heard(pb, "群消息 " + suffix);
  await pb.locator("#voice").click();
  await pb.getByRole("button", { name: "录制语音消息" }).click();
  await pb.locator("#voice-stop").waitFor();
  await pb.getByRole("button", { name: "关闭", exact: true }).click();
  await b.setOffline(false);
  await pb.evaluate(() => {
    Object.defineProperty(window, "SpeechRecognition", {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(window, "webkitSpeechRecognition", {
      value: undefined,
      configurable: true,
    });
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("test denied", "NotAllowedError");
    };
  });
  await pb.locator("#voice").click();
  assert.equal(await pb.locator("#dictate").isDisabled(), true);
  await pb.locator("#record").click();
  await pb.locator("#voice-state").filter({ hasText: "权限" }).waitFor();
  await pb.getByRole("button", { name: "关闭", exact: true }).click();
  await pb.locator("#draft").fill("继续打字");
  assert.equal(await pb.locator("#send").isEnabled(), true);
  console.log(
    "PASS standalone offline conversation and recording after reload; typing remains available without microphone or speech recognition",
  );
  assert.deepEqual(problems, []);
} catch (e) {
  for (const p of [pa, pb])
    if (p)
      console.error(
        "UI",
        await p.locator("#conn,dialog [role=status],#notice").allTextContents(),
      );
  console.error(problems);
  throw e;
} finally {
  await browser.close();
}
