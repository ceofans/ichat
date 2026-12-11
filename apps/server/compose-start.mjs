import { link, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { generateVAPIDKeys } from "web-push";

if (process.env.VAPID_FILE === "/var/lib/ichat/vapid.json") {
  const temp = process.env.VAPID_FILE + "." + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(generateVAPIDKeys()), { mode:0o600, flag:"wx" });
    try { await link(temp, process.env.VAPID_FILE); }
    catch (e) { if (e.code !== "EEXIST") throw e; }
  } finally { await unlink(temp).catch(() => {}); }
}
