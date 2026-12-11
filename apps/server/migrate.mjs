import { readFile } from "node:fs/promises";
import { pool, locked } from "./db.mjs";
try {
  for (const name of [
    "001-preview.sql",
    "002-sms.sql",
    "003-rooms.sql",
    "004-avatar.sql",
    "005-blobs.sql",
    "006-admin.sql",
    "007-uid.sql",
    "008-email-auth.sql",
    "009-nodes.sql",
    "010-friend-requests.sql",
    "011-blob-usage.sql",
    "012-relay-tickets.sql",
  ]) {
    const sql = await readFile(new URL(name, import.meta.url), "utf8");
    await locked((db) => db.query(sql));
  }
} finally {
  await pool.end();
}
