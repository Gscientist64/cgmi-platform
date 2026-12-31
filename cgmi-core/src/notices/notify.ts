import type pg from "pg";
import { ROLES, type Role } from "../access.ts";

type Db = Pick<pg.ClientBase, "query">;
export interface Notice { /** Only when the sender chose one, so that pressing twice sends once. */ id?: string; unitId: string; /** Only people with one of these roles. Without it, everyone. */ roles?: readonly string[]; /** Or exactly these people. */ userIds?: string[]; title: string; body: string; link: string; /** Nobody, when a visitor did it. */ by: string | null }

/** People with a role in the unit or anywhere below it. $1 unit, $2 roles, $3 someone to leave out. */
const PEOPLE = `WITH RECURSIVE under(id) AS (SELECT $1::uuid UNION SELECT u.id FROM units u JOIN under b ON u.parent_id = b.id)
  SELECT DISTINCT u.id FROM role_assignments ra JOIN users u ON u.id = ra.user_id
  WHERE ra.unit_id IN (SELECT id FROM under) AND ra.revoked_at IS NULL AND NOT u.disabled AND ra.role = ANY($2) AND u.id IS DISTINCT FROM $3`;

export async function audience(db: Db, unitId: string, exceptUser: string | null, roles: readonly string[] = ROLES as readonly Role[]) {
  const people = (await db.query(PEOPLE, [unitId, roles, exceptUser])).rows.map((r) => r.id as string);
  const { rows } = await db.query("SELECT (SELECT count(*) FROM email_settings WHERE wanted AND user_id = ANY($1)) AS email, (SELECT count(DISTINCT user_id) FROM push_devices WHERE removed_at IS NULL AND user_id = ANY($1)) AS push", [people]);
  return { ids: people, people: people.length, email: Number(rows[0].email), push: Number(rows[0].push) };
}

/** Call inside the transaction of what happened. Shows in the app at once; email and pop-ups go out within seconds, to those who asked for them. */
export async function notify(db: Db, n: Notice): Promise<number> {
  const ids = n.userIds ? n.userIds.filter((id) => id !== n.by) : (await audience(db, n.unitId, n.by, n.roles)).ids;
  if (!ids.length) return 0;
  const { id } = (await db.query("INSERT INTO notices (id, unit_id, title, body, link, created_by) VALUES (coalesce($6, gen_random_uuid()),$1,$2,$3,$4,$5) RETURNING id", [n.unitId, n.title, n.body, n.link, n.by, n.id ?? null])).rows[0];
  await db.query("INSERT INTO notice_readers (notice_id, user_id) SELECT $1, unnest($2::uuid[])", [id, ids]);
  await db.query("INSERT INTO notice_sends (notice_id, user_id, channel) SELECT $1, user_id, 'EMAIL' FROM email_settings WHERE wanted AND user_id = ANY($2)", [id, ids]);
  await db.query("INSERT INTO notice_sends (notice_id, user_id, channel, device_id) SELECT $1, user_id, 'PUSH', id FROM push_devices WHERE removed_at IS NULL AND user_id = ANY($2)", [id, ids]);
  return ids.length;
}
