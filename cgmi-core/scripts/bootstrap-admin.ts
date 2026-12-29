// Creates the HQ unit and the first HQ admin. Refuses to run once an HQ admin exists.
import pg from "pg";
import { required } from "../src/config.ts";
import { audit, transaction } from "../src/db.ts";

const [churchappsUserId, displayName] = process.argv.slice(2);
if (!churchappsUserId || !displayName) throw new Error('Usage: npm run bootstrap-admin -- <ChurchApps user id> "<display name>"');
const pool = new pg.Pool({ connectionString: required("MIGRATION_DATABASE_URL") });
try {
  await transaction(pool, async (db) => {
    await db.query("LOCK TABLE role_assignments IN SHARE ROW EXCLUSIVE MODE");
    if ((await db.query("SELECT 1 FROM role_assignments WHERE role = 'HQ_ADMIN' AND revoked_at IS NULL")).rowCount) throw new Error("An HQ admin already exists. Use the app to add more.");
    await db.query("INSERT INTO units (level, name) SELECT 'HQ', 'CGMI Headquarters' WHERE NOT EXISTS (SELECT 1 FROM units WHERE level = 'HQ')");
    await db.query("INSERT INTO users (churchapps_user_id, display_name) VALUES ($1,$2) ON CONFLICT (churchapps_user_id) DO NOTHING", [churchappsUserId, displayName]);
    const row = (await db.query("INSERT INTO role_assignments (user_id, unit_id, role) SELECT u.id, h.id, 'HQ_ADMIN' FROM users u, units h WHERE u.churchapps_user_id = $1 AND h.level = 'HQ' RETURNING id, user_id, unit_id, role", [churchappsUserId])).rows[0];
    await audit(db, { actorId: null, action: "role.bootstrapped", entity: "role_assignment", entityId: row.id, after: row });
  });
  console.log("First HQ admin created.");
} finally {
  await pool.end();
}
