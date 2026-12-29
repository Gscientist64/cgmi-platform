import type pg from "pg";

export async function transaction<T>(pool: pg.Pool, work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  let broken: Error | undefined;
  try {
    await db.query("BEGIN");
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK").catch((r: Error) => { broken = r; });
    throw e;
  } finally {
    db.release(broken);
  }
}

export interface AuditEntry { actorId: string | null; action: string; entity: string; entityId: string; branchId?: string | null; before?: unknown; after?: unknown }

/** Call inside the same transaction as the change, so neither can exist without the other. */
export async function audit(db: pg.ClientBase, e: AuditEntry) {
  await db.query("INSERT INTO audit_log (actor_user_id, action, entity, entity_id, branch_id, before, after) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [e.actorId, e.action, e.entity, e.entityId, e.branchId ?? null, e.before ? JSON.stringify(e.before) : null, e.after ? JSON.stringify(e.after) : null]);
}
