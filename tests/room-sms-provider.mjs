// Preload only in the disposable QA process. The signed production unit never loads this module.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import sdk from "tencentcloud-sdk-nodejs-sms";
import { pool } from "../apps/server/db.mjs";
assert.equal(process.env.APP_ORIGIN, "http://127.0.0.1:18762");
const { rows } = await pool.query("SELECT current_schema() s");
assert.match(rows[0].s, /^roomqa_[a-z0-9]+$/);
assert.ok(process.env.QA_SMS_INBOX);
sdk.sms.v20210111.Client.prototype.SendSms = async function (message) {
  assert.equal(message.SmsSdkAppId, "1400000000");
  const number = message.PhoneNumberSet[0];
  assert.match(number, /^\+861990000000[123]$/);
  await writeFile(
    join(process.env.QA_SMS_INBOX, number.slice(-1) + ".txt"),
    message.TemplateParamSet[0],
    { mode: 0o600 },
  );
  return { SendStatusSet: [{ Code: "Ok", SerialNo: randomUUID() }] };
};
