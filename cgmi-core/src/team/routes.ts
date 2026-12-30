import express, { type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, type CurrentUser, HttpError, mayIn, requireBranch, type Role } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { openInChurchApps } from "../members/churchapps.ts";

/** Pastors and church admins fill the working roles. Only HQ appoints pastors and church admins. */
const LEADERS = ["BRANCH_PASTOR", "BRANCH_ADMIN"] as const, WORKERS = ["FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"] as const;
const newMember = z.strictObject({ firstName: z.string().trim().min(1).max(60), lastName: z.string().trim().min(1).max(60), email: z.email().max(254).transform((e) => e.toLowerCase()), role: z.enum([...LEADERS, ...WORKERS]) });
const isLeader = (role: string) => (LEADERS as readonly string[]).includes(role);
const FULL = "Domain Admins", PLAIN = "All Members"; // ChurchApps' own names

export function teamRoutes(pool: pg.Pool, churchAppsUrl: string, mailReady: boolean): Router {
  const router = express.Router();
  const mayGive = async (user: CurrentUser, branchId: string): Promise<Role[]> => ((await mayIn(pool, user, branchId, ["HQ_ADMIN"])) ? [...LEADERS, ...WORKERS] : [...WORKERS]);
  const allowed = async (user: CurrentUser, branchId: string, role: string) => { if (!(await mayGive(user, branchId)).includes(role as Role)) throw new HttpError(403, "Only HQ can appoint or remove a pastor or church admin."); };

  router.get("/branches/:branchId/team", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId), unit = await requireBranch(pool, req.user, branchId, CAN.manageTeam);
    const { rows } = await pool.query(`SELECT ra.id, u.display_name AS name, ra.role, ra.granted_at AS "since", ra.user_id = $2 AS me FROM role_assignments ra JOIN users u ON u.id = ra.user_id WHERE ra.unit_id = $1 AND ra.revoked_at IS NULL AND NOT u.disabled ORDER BY array_position($3::text[], ra.role), u.display_name`, [branchId, req.user.id, [...LEADERS, ...WORKERS]]);
    res.json({ mayGive: unit.active ? await mayGive(req.user, branchId) : [], mailReady, people: rows });
  });

  /** Finds or makes their sign-in, then gives the role in ChurchApps and here. Each step can safely be repeated. */
  router.post("/branches/:branchId/team", async (req, res) => {
    const { branchId, ca } = await openInChurchApps(pool, req, churchAppsUrl, CAN.manageTeam), b = newMember.parse(req.body);
    await allowed(req.user, branchId, b.role);
    const name = b.firstName + " " + b.lastName;
    if (!(await ca.people()).some((p) => p.contactInfo?.email?.toLowerCase() === b.email)) await ca.addPerson({ name: { first: b.firstName, last: b.lastName }, contactInfo: { email: b.email }, membershipStatus: "Member" });
    const account = await ca.account(b.email, b.firstName, b.lastName);
    if ((await pool.query("SELECT 1 FROM users WHERE churchapps_user_id = $1 AND id = $2", [account.id, req.user.id])).rowCount) throw new HttpError(403, "You cannot change your own role.");
    const role = (await ca.roles(req.churchApps.churchId)).find((r) => r.name === (isLeader(b.role) ? FULL : PLAIN));
    if (!role) throw new HttpError(502, "ChurchApps could not finish this. Please try again.");
    if (!(await ca.roleMembers(role.id)).some((m) => m.userId === account.id)) await ca.addToRole(role.id, account.id);
    const given = await transaction(pool, async (db) => {
      await db.query("INSERT INTO users (churchapps_user_id, display_name) VALUES ($1,$2) ON CONFLICT (churchapps_user_id) DO NOTHING", [account.id, name]);
      const user = (await db.query("SELECT id, disabled FROM users WHERE churchapps_user_id = $1", [account.id])).rows[0];
      if (user.disabled) throw new HttpError(409, "HQ has switched this account off.");
      const row = (await db.query(`INSERT INTO role_assignments (user_id, unit_id, role, granted_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id, user_id AS "userId", unit_id AS "unitId", role`, [user.id, branchId, b.role, req.user.id])).rows[0];
      if (!row) return false;
      await audit(db, { actorId: req.user.id, action: "role.granted", entity: "role_assignment", entityId: row.id, branchId, after: row });
      return true;
    });
    const invited = account.isNewUser && mailReady ? await ca.invite(b.email, name).then(() => true, () => false) : false;
    res.status(given ? 201 : 200).json({ newAccount: !!account.isNewUser, invited });
  });

  router.post("/branches/:branchId/team/:id/remove", async (req, res) => {
    const { branchId, ca } = await openInChurchApps(pool, req, churchAppsUrl, CAN.manageTeam), assignment = z.uuid().parse(req.params.id);
    const row = (await pool.query(`SELECT ra.id, ra.user_id AS "userId", ra.unit_id AS "unitId", ra.role, u.churchapps_user_id AS account FROM role_assignments ra JOIN users u ON u.id = ra.user_id WHERE ra.id = $1 AND ra.unit_id = $2 AND ra.revoked_at IS NULL`, [assignment, branchId])).rows[0];
    if (!row) throw new HttpError(404, "Not found.");
    if (row.userId === req.user.id) throw new HttpError(403, "You cannot change your own role.");
    await allowed(req.user, branchId, row.role);
    const { account, ...before } = row;
    await transaction(pool, async (db) => {
      const done = await db.query("UPDATE role_assignments SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL", [assignment, req.user.id]);
      if (!done.rowCount) throw new HttpError(404, "Not found.");
      await audit(db, { actorId: req.user.id, action: "role.revoked", entity: "role_assignment", entityId: assignment, branchId, before });
      // Full rights in ChurchApps go with the last leading role. If ChurchApps refuses, nothing changes here either.
      const others = (await db.query("SELECT 1 FROM role_assignments WHERE user_id = $1 AND unit_id = $2 AND revoked_at IS NULL AND role = ANY($3)", [row.userId, branchId, LEADERS])).rowCount;
      if (isLeader(row.role) && !others) {
        const full = (await ca.roles(req.churchApps.churchId)).find((r) => r.name === FULL);
        for (const m of full ? await ca.roleMembers(full.id) : []) if (m.userId === account) await ca.removeFromRole(m.id);
      }
    });
    res.json({ ok: true });
  });
  return router;
}
