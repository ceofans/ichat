// Run only in a disposable, empty schema. The Tencent SDK is replaced before the HTTP app starts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import sdk from "tencentcloud-sdk-nodejs-sms";
import { WebSocket } from "ws";
import { pool } from "../apps/server/db.mjs";
const base = "http://127.0.0.1:18762";
const schema = (await pool.query("select current_schema() as name")).rows[0].name;
assert.match(schema, /^sms_qa_[a-f0-9]+$/);
assert.equal(process.env.APP_ORIGIN, base);
assert.equal(process.env.PORT, "18762");
assert.equal((await pool.query("SELECT count(*)::int AS n FROM sms_challenges")).rows[0].n, 0);
const captured = new Map();
let rejected = false;
sdk.sms.v20210111.Client.prototype.SendSms = async (request) => {
  assert.equal(request.SmsSdkAppId, "1400000000");
  assert.equal(request.TemplateId, "2795986");
  assert.equal(request.SignName, "内测签名");
  assert.match(request.TemplateParamSet[0], /^\d{6}$/);
  assert.equal(request.TemplateParamSet[1], "5");
  captured.set(request.PhoneNumberSet[0], request.TemplateParamSet[0]);
  return { SendStatusSet: [{ Code: rejected ? "FailedOperation.Test" : "Ok", SerialNo: randomUUID() }] };
};
await import("../apps/server/main.mjs");
const api = (path, body, cookie = "", origin = base, displayMode = "standalone") => fetch(base + "/api/" + path, {
  method: body ? "POST" : "GET", headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json", ...(displayMode && { "X-iChat-Display-Mode": displayMode }) },
  body: body && JSON.stringify(body),
});
const phone = "19900000001";
const issue = async (number = phone) => {
  const r = await api("sms/send", { phone: number });
  assert.equal(r.status, 200);
  const { challenge } = await r.json();
  return { phone: number, challenge, code: captured.get("+86" + number) };
};
const age = (seconds) => pool.query("UPDATE sms_challenges SET created=created-$1*interval '1 second'", [seconds]);
const getCookie = (r) => r.headers.get("set-cookie").split(";")[0];
try {
  assert.equal((await api("sms/send", { phone }, "", base, "")).status, 403);
  assert.equal(captured.size, 0);
  assert.equal((await api("sms/send", { phone }, "", "https://other.invalid")).status, 403);
  assert.equal((await api("sms/send", { phone: "invalid" })).status, 400);
  const v = await issue();
  assert.equal((await api("sms/verify", v, "", base, "browser")).status, 403);
  assert.equal((await api("sms/send", { phone: "+86" + phone })).status, 429);
  assert.equal((await api("sms/verify", { ...v, phone: "19900000002" })).status, 400);
  const concurrent = await Promise.all([api("sms/verify", v), api("sms/verify", v)]);
  assert.deepEqual(concurrent.map(r => r.status).sort(), [200,400]);
  const ok = concurrent.find(r => r.ok), first = await ok.json(), cookie1 = getCookie(ok);
  assert.ok(first.account !== "lin" && first.account !== "yu");
  assert.equal((await api("session", undefined, cookie1)).status, 200);
  assert.equal((await api("login", { account: first.account })).status, 400);
  const ws = new WebSocket(base.replace("http:","ws:") + "/ws", {headers: {Origin:base, Cookie:cookie1}});
  await new Promise((resolve,reject) => { ws.once("unexpected-response", (_req,res) => {
    res.resume(); assert.equal(res.statusCode,403); resolve();
  }); ws.once("error",reject); });
  await age(65);
  const second = await api("sms/verify", await issue());
  assert.equal((await second.json()).account, first.account);
  const cookie2 = getCookie(second);
  assert.equal((await api("session", undefined, cookie1)).status, 401);
  assert.equal((await api("push/status", undefined, cookie2)).status, 200);
  assert.equal((await api("logout", {}, cookie2)).status, 200);
  assert.equal((await api("session", undefined, cookie2)).status, 401);
  await age(65);
  const locked = await issue();
  const wrong = locked.code === "000000" ? "000001" : "000000";
  for(let i=0;i<5;i++) assert.equal((await api("sms/verify", {...locked, code:wrong})).status,400);
  assert.equal((await api("sms/verify",locked)).status,400);
  await age(65);
  const expired = await issue();
  await age(301);
  assert.equal((await api("sms/verify",expired)).status,400);
  const old = await issue("19900000002");
  await age(65);
  const latest = await issue("19900000002");
  assert.equal((await api("sms/verify",old)).status,400);
  assert.equal((await api("sms/verify",latest)).status,200);
  rejected=true;
  assert.equal((await api("sms/send",{phone:"19900000003"})).status,502);
  const pending=await pool.query("SELECT count(*)::int AS n FROM sms_challenges WHERE NOT accepted AND code_tag IS NULL");
  assert.equal(pending.rows[0].n,1);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM auth_accounts WHERE phone_tag IS NOT NULL")).rows[0].n,2);
  console.log("PASS SMS registration, returning login, session rotation/logout, isolation, replay, attempts, expiry, resend and provider failure");
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
