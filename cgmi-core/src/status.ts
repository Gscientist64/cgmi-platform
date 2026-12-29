import { readFile } from "node:fs/promises";
import type { Request, Response } from "express";
import type pg from "pg";

const MAX_AGE_MS = 26 * 60 * 60 * 1000;

/** For an outside monitor, which emails the owner when this stops answering 200. Open to anyone, so it says no more than ok or not. */
export function status(pool: pg.Pool, churchAppsUrl: string, backupFile?: string) {
  const good = (work: Promise<boolean>) => work.catch(() => false);
  return async (_req: Request, res: Response) => {
    const [database, churchApps, backup] = await Promise.all([
      good(pool.query("SELECT 1").then(() => true)),
      good(fetch(churchAppsUrl + "/health", { signal: AbortSignal.timeout(5000) }).then((r) => r.ok)),
      good(backupFile ? readFile(backupFile, "utf8").then((t) => { const age = Date.now() - Date.parse(t.trim()); return age > -60_000 && age < MAX_AGE_MS; }) : Promise.resolve(false))
    ]);
    const ok = database && churchApps && backup;
    res.status(ok ? 200 : 503).json({ ok, database, churchApps, backup });
  };
}
