// Run against a disposable local hub. Email fixtures never use an external provider.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { emulateStandalone, isLoopback } from "./demo-session.mjs";
const base = process.env.QA_ORIGIN || "http://127.0.0.1:18762";
assert.ok(isLoopback(base));
const browser = await chromium.launch({channel:"chrome",args:["--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream","--autoplay-policy=no-user-gesture-required"]});
const errors = [];
async function user() {
  const ctx = await browser.newContext({permissions:["microphone"], viewport:{width:1280,height:900}});
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", e => errors.push(e.message));
  await page.exposeFunction("qaViolation", directive => errors.push(directive));
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation", e => window.qaViolation(e.effectiveDirective)));
  await emulateStandalone(page);
  await page.goto(base);
  await page.locator('[data-mode="register"]').click();
  await page.locator("#reg-email").fill(randomUUID()+"@example.invalid");
  const pass = randomUUID();
  await page.locator("#reg-pass").fill(pass);
  await page.locator("#reg-pass2").fill(pass);
  await page.locator("#auth-reg-submit").click();
  await page.locator(".workspace").waitFor();
  const identity = await (await ctx.request.get(base+"/api/session")).json();
  return {page,identity};
}
async function fileFrom(a,b,file,selector) {
  await a.locator("#attach").click();
  const chooser = a.waitForEvent("filechooser");
  await a.locator("#attach-file").click();
  await (await chooser).setFiles(file);
  const card = b.locator(".message.in button.file-card").filter({hasText:file.name});
  if (file.mimeType.startsWith("image/")) await b.getByAltText(file.name).click();
  else await card.click();
  await b.locator(selector).waitFor({state:"attached"});
  await b.locator("dialog[open]").getByRole("button",{name:"关闭",exact:true}).click();
}
try {
  const a = await user(), b = await user();
  await a.page.locator("#more").click();
  await a.page.locator("#menu [data-action=friend]").click();
  await a.page.locator("#friend-query").fill(String(b.identity.uid));
  await a.page.locator("#direct-add-form button").click();
  await a.page.getByText("已发送好友申请",{exact:true}).waitFor();
  assert.equal((await (await b.page.request.get(base+"/api/rooms/list")).json()).rooms.length,0);
  await b.page.locator("#contacts").click();
  await b.page.locator("[data-action=requests]").click();
  await b.page.getByRole("button",{name:"接受",exact:true}).click();
  await a.page.locator(".person[data-room]").first().click();
  await a.page.locator("#draft").fill("安全修复测试");
  await a.page.locator("#send").click();
  await b.page.locator(".message.in .text").filter({hasText:"安全修复测试"}).waitFor();
  console.log("PASS registration, contact approval and encrypted text");
  await a.page.locator("#voice").click();
  const hold = a.page.locator("#hold-voice"); await hold.hover();
  await a.page.mouse.down(); await a.page.locator(".voice-timer").waitFor();
  await a.page.waitForTimeout(1500); await a.page.mouse.up();
  await b.page.locator(".message.in .voice-btn").last().click();
  await a.page.locator("#voice").click();
  console.log("PASS virtual microphone and voice delivery");
  await fileFrom(a.page,b.page,{name:"fixture.txt",mimeType:"text/plain",buffer:Buffer.from("synthetic text")},".preview-text");
  if (process.env.QA_PREVIEW_DIR) {
    for (const [name,mimeType,selector] of [
      ["fixture.pdf","application/pdf",".preview-pdf"],["fixture.docx","application/vnd.openxmlformats-officedocument.wordprocessingml.document",".preview-doc p"],
      ["fixture.xlsx","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","dialog table td"],
      ["fixture.png","image/png",".preview-img"],["fixture.wav","audio/wav","dialog audio"],["fixture.mp4","video/mp4","dialog video"]
    ]) await fileFrom(a.page,b.page,{name,mimeType,buffer:await readFile(join(process.env.QA_PREVIEW_DIR,name))},selector);
  }
  const group = await a.page.request.post(base+"/api/rooms/group",{headers:{Origin:base},data:{title:"测试群",members:[a.identity.account,b.identity.account]}});
  assert.equal(group.status(),200);
  await b.page.goto(base+"/admin"); await b.page.locator("#admin-root").waitFor();
  assert.deepEqual(errors,[]);
  console.log("PASS small-file transfer, previews, group and admin page");
} finally { await browser.close(); }
