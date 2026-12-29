import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

const dir = new URL("../migrations/", import.meta.url);

/** The limited role the running service uses. It belongs to the whole server, so this runs once per server, not per database. */
export async function ensureAppRole(ownerUrl: string, password: string) {
  const db = new pg.Client({ connectionString: ownerUrl });
  await db.connect();
  try {
    const exists = await db.query("SELECT 1 FROM pg_roles WHERE rolname = 'cgmi_app'");
    await db.query(`${exists.rowCount ? "ALTER" : "CREATE"} ROLE cgmi_app LOGIN PASSWORD ${pg.escapeLiteral(password)}`);
  } finally {
    await db.end();
  }
}

/** Applies new migration files in order. Connect as the owner, not as cgmi_app. */
export async function migrate(ownerUrl: string): Promise<string[]> {
  const db = new pg.Client({ connectionString: ownerUrl });
  await db.connect();
  const applied: string[] = [];
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(420042)"); // one migrator at a time
    await db.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Set((await db.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
    for (const name of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
      if (done.has(name)) continue;
      await db.query(await readFile(new URL(name, dir), "utf8"));
      await db.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
      applied.push(name);
    }
    await db.query("COMMIT");
  } finally {
    await db.end(); // an unfinished transaction is rolled back
  }
  return applied;
}
