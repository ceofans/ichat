import { fail } from "./push.mjs";

function limit(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1) throw Error("Invalid " + name);
  return value;
}
const count = limit("BLOB_HOURLY_COUNT", 30);
const hourly = limit("BLOB_HOURLY_BYTES", 100 * 1024 * 1024);
const pending = limit("BLOB_TOTAL_BYTES", 500 * 1024 * 1024);

export async function checkBlobQuota(db, account, bytes) {
  const {rows} = await db.query(`SELECT count(*) AS n, coalesce(sum(bytes),0) AS uploaded,
    (SELECT coalesce(sum(octet_length(data)),0) FROM chat_blobs
     WHERE sender=$1 AND expires>now() AND cardinality(pending)>0) AS outstanding
    FROM blob_upload_usage WHERE sender=$1 AND created>now()-interval '1 hour'`, [account]);
  const usage = rows[0];
  if (Number(usage.n) >= count || Number(usage.uploaded) + bytes > hourly ||
      Number(usage.outstanding) + bytes > pending) throw fail(429, "上传过于频繁或待签收文件过多，请稍后再试");
}
