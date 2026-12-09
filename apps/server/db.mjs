import pg from "pg";
export const pool = new pg.Pool(
  process.env.DATABASE_URL
    ? {
        connectionString: process.env.DATABASE_URL,
        max: 6,
        connectionTimeoutMillis: 3000,
      }
    : {
        host: process.env.PGHOST || "/run/ichat-db",
        port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
        database: process.env.PGDATABASE || "ichat",
        user: process.env.PGUSER || "ichat",
        password: process.env.PGPASSWORD || undefined,
        max: 6,
        connectionTimeoutMillis: 3000,
      },
);
pool.on("error", () =>
  console.error(JSON.stringify({ event: "database_connection_error" })),
);
export async function locked(work, scope = "global") {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(16423, hashtext($1))", [
      String(scope),
    ]);
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
