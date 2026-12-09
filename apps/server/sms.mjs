import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import sdk from "tencentcloud-sdk-nodejs-sms";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { locked, pool } from "./db.mjs";
import { uuid } from "../../packages/shared/demo.js";

const minutes = 5;
const problem = (status, message) => Object.assign(new Error(message), { status });
const invalid = () => problem(400, "验证码有误或已失效，请核对或重新获取");

export function mainlandMobile(value) {
  if (typeof value !== "string" || value.length > 32) throw problem(400, "请输入中国大陆手机号");
  const mobile = value.replace(/[ ()-]/g, "").replace(/^(?:\+86|0086)/, "");
  if (!/^1[3-9]\d{9}$/.test(mobile)) throw problem(400, "请输入 11 位中国大陆手机号");
  return mobile;
}

export function tencentSender(config, client = new sdk.sms.v20210111.Client({
  credential: { secretId: config.secretId, secretKey: config.secretKey },
  region: "ap-guangzhou", profile: { httpProfile: { reqTimeout: 8 } },
})) {
  return async (mobile, code) => {
    let status;
    try {
      const response = await client.SendSms({
        PhoneNumberSet: ["+86" + mobile], SmsSdkAppId: config.appId,
        SignName: config.signName, TemplateId: String(config.templateId),
        TemplateParamSet: [code, String(minutes)],
      });
      status = response.SendStatusSet?.[0];
      if (status?.Code === "Ok" && status.SerialNo) return;
      throw Object.assign(Error(), { code: status?.Code });
    } catch (error) {
      const code = /^[A-Za-z][A-Za-z.]{1,100}$/.test(error.code) ? error.code : "Unknown";
      console.error(JSON.stringify({ event: "sms_provider_unconfirmed", code }));
      throw Error("SMS provider did not confirm acceptance");
    }
  };
}

export async function loadSms() {
  const file = process.env.SMS_FILE || (process.env.CREDENTIALS_DIRECTORY &&
    join(process.env.CREDENTIALS_DIRECTORY, "sms.json"));
  if (!file) return null;
  const config = JSON.parse(await readFile(file, "utf8"));
  if (!/^\d{10}$/.test(config.appId) || !/^AKID[\w]+$/.test(config.secretId) || typeof config.secretKey !== "string" || config.secretKey.length < 16 ||
      !/^[a-f0-9]{64}$/i.test(config.tagKey) || !Number.isSafeInteger(config.templateId) ||
      config.templateId < 1 || typeof config.signName !== "string" || !config.signName.trim())
    throw Error("Invalid SMS configuration");
  return smsVerification(Buffer.from(config.tagKey, "hex"), tencentSender(config));
}

export function smsVerification(key, send) {
  const tag = (kind, value) => createHmac("sha256", key).update(kind + ":" + value).digest("hex");
  async function issue(body, address) {
    const mobile = mainlandMobile(body.phone);
    const phone = tag("phone", mobile), ip = tag("ip", address);
    const id = randomUUID(), code = String(randomInt(1000000)).padStart(6, "0");
    await locked(async (db) => {
      const { rows: [usage] } = await db.query(`
        SELECT count(*)::int AS total, count(*) FILTER (WHERE phone_tag=$1)::int AS phone,
          count(*) FILTER (WHERE ip_tag=$2)::int AS ip,
          count(*) FILTER (WHERE phone_tag=$1 AND created>now()-interval '60 seconds') AS recent
        FROM sms_challenges WHERE created>now()-interval '24 hours'`, [phone, ip]);
      if (Number(usage.recent)) throw problem(429, "请在上次发送 60 秒后重试");
      if (usage.phone >= 5 || usage.ip >= 20 || usage.total >= 100)
        throw problem(429, "已达到内测短信限额，请稍后再试");
      await db.query("INSERT INTO sms_challenges(id,phone_tag,ip_tag,code_tag) VALUES($1,$2,$3,$4)",
        [id, phone, ip, tag("code", id + ":" + code)]);
    });
    try {
      await send(mobile, code);
    } catch {
      await pool.query("UPDATE sms_challenges SET code_tag=NULL WHERE id=$1", [id]);
      throw problem(502, "短信服务暂未确认发送成功，请稍后再试");
    }
    await locked(async (db) => {
      await db.query("UPDATE sms_challenges SET accepted=true WHERE id=$1", [id]);
      await db.query(`UPDATE sms_challenges SET code_tag=NULL WHERE phone_tag=$1 AND
        created < (SELECT created FROM sms_challenges WHERE id=$2)`, [phone, id]);
    });
    return { challenge: id, retryAfter: 60 };
  }
  async function verify(body, startSession) {
    const mobile = mainlandMobile(body.phone);
    const phone = tag("phone", mobile);
    if (typeof body.challenge !== "string" || !uuid.test(body.challenge) ||
        typeof body.code !== "string" || !/^\d{6}$/.test(body.code)) throw invalid();
    const result = await locked(async (db) => {
      const { rows: [row] } = await db.query(`
        SELECT code_tag FROM sms_challenges WHERE id=$1 AND phone_tag=$2 AND accepted
          AND code_tag IS NOT NULL AND attempts<5 AND created>now()-$3*interval '1 minute'
          FOR UPDATE`, [body.challenge, phone, minutes]);
      if (!row) return null;
      if (!timingSafeEqual(Buffer.from(row.code_tag, "hex"),
          Buffer.from(tag("code", body.challenge + ":" + body.code), "hex"))) {
        await db.query(`UPDATE sms_challenges SET attempts=attempts+1,
          code_tag=CASE WHEN attempts>=4 THEN NULL ELSE code_tag END WHERE id=$1`, [body.challenge]);
        return null;
      }
      await db.query("UPDATE sms_challenges SET code_tag=NULL WHERE id=$1", [body.challenge]);
      const existing = await db.query("SELECT account FROM auth_accounts WHERE phone_tag=$1", [phone]);
      const account = existing.rows[0]?.account || randomUUID();
      if (!existing.rowCount) {
        await db.query(
          "INSERT INTO auth_accounts(account,phone_tag,phone_masked,last_login,uid) VALUES($1,$2,$3,now(),nextval('auth_account_uid_seq'))",
          [account, phone, mobile],
        );
      } else {
        await db.query(
          "UPDATE auth_accounts SET phone_masked=$2, last_login=now() WHERE account=$1",
          [account, mobile],
        );
      }
      return startSession(db, account);
    });
    if (!result) throw invalid();
    return result;
  }
  const phoneTag = (value) => tag("phone", mainlandMobile(value));
  return { issue, verify, phoneTag };
}
