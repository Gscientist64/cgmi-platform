import express, { type Request, type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, mayIn, requireBranch, requireOpenBranch, type Role } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { normalPhone, today } from "../members/check.ts";
import { FIRST_TIMER_VERSIONS } from "../members/wording.ts";

const latest = (kind: string) => `coalesce((SELECT granted FROM consents c WHERE c.first_timer_id = f.id AND c.kind = '${kind}' ORDER BY c.id DESC LIMIT 1), false)`;
const FIRST_TIMER = `f.id, f.name, f.phone, f.visited_on::text AS "visitedOn", f.invited_by AS "invitedBy", f.is_child AS "isChild", f.guardian_name AS "guardianName", f.guardian_phone AS "guardianPhone", f.status,
  f.assigned_to AS "assignedTo", (SELECT display_name FROM users WHERE id = f.assigned_to) AS "assigneeName", ${latest("SMS")} AS sms, ${latest("WHATSAPP")} AS whatsapp`;
const WORKERS: Role[] = ["BRANCH_PASTOR", "BRANCH_ADMIN", "FOLLOW_UP_WORKER"];
const ASSIGNABLE = `SELECT DISTINCT u.id, u.display_name AS name FROM users u JOIN role_assignments ra ON ra.user_id = u.id WHERE ra.unit_id = $1 AND ra.role = ANY($2) AND ra.revoked_at IS NULL AND NOT u.disabled`;
/** Managers reach everyone in the branch. Follow-up workers reach only those they added or were given. Uses $1 branch, $2 user, $3 manager roles, $4 worker roles. */
const REACH = `f.branch_id = $1 AND f.removed_at IS NULL AND (f.branch_id IN (SELECT allowed_units($2, $3)) OR (f.branch_id IN (SELECT allowed_units($2, $4)) AND $2::uuid IN (f.assigned_to, f.recorded_by)))`;

const text = z.string().trim().min(1).max(120);
const phone = z.string().trim().min(1).max(30);
const newFirstTimer = z.strictObject({
  id: z.uuid(), name: text, phone: phone.optional(), visitedOn: z.iso.date(), invitedBy: text.optional(), isChild: z.boolean(), guardianName: text.optional(), guardianPhone: phone.optional(),
  storage: z.boolean(), sms: z.boolean(), whatsapp: z.boolean(), wordingVersion: z.string().max(40)
});

/** Audit entries never hold names or phones, because they can never be erased. */
export function firstTimerRoutes(pool: pg.Pool): Router {
  const router = express.Router();
  const reach = (req: Request, branchId: string) => [branchId, req.user.id, CAN.manageFirstTimers, CAN.workFirstTimers];
  const readPhone = (value: string | undefined) => {
    if (!value) return null;
    const p = normalPhone(value);
    if (!p) throw new HttpError(400, "Please check the phone number.");
    return p;
  };
  async function lock(db: pg.ClientBase, req: Request, branchId: string, id: string) {
    const row = (await db.query(`SELECT f.id, f.status, f.assigned_to AS "assignedTo" FROM first_timers f WHERE ${REACH} AND f.id = $5 FOR UPDATE`, [...reach(req, branchId), id])).rows[0];
    if (!row) throw new HttpError(404, "Not found.");
    return row as { id: string; status: string; assignedTo: string | null };
  }

  router.get("/branches/:branchId/first-timers", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    const unit = await requireBranch(pool, req.user, branchId, CAN.workFirstTimers);
    const canManage = await mayIn(pool, req.user, branchId, CAN.manageFirstTimers);
    const { rows } = await pool.query(`SELECT ${FIRST_TIMER} FROM first_timers f WHERE ${REACH} ORDER BY f.visited_on DESC, f.recorded_at DESC LIMIT 200`, reach(req, branchId));
    res.json({ canAdd: unit.active, canManage, workers: canManage ? (await pool.query(ASSIGNABLE + " ORDER BY 2", [branchId, WORKERS])).rows : [], items: rows });
  });

  router.get("/branches/:branchId/first-timers/:id/history", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireBranch(pool, req.user, branchId, CAN.workFirstTimers);
    const found = (await pool.query(`SELECT 1 FROM first_timers f WHERE ${REACH} AND f.id = $5`, [...reach(req, branchId), z.uuid().parse(req.params.id)])).rowCount;
    if (!found) throw new HttpError(404, "Not found.");
    res.json((await pool.query(`SELECT h.status, h.changed_at AS "changedAt", u.display_name AS "changedBy" FROM first_timer_history h JOIN users u ON u.id = h.changed_by WHERE h.branch_id = $1 AND h.first_timer_id = $2 ORDER BY h.id DESC`, [branchId, req.params.id])).rows);
  });

  router.post("/branches/:branchId/first-timers", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireOpenBranch(pool, req.user, branchId, CAN.workFirstTimers);
    const b = newFirstTimer.parse(req.body);
    if (!b.storage) throw new HttpError(400, "Without their agreement we cannot keep their details. Count them in the headcount only.");
    if (!FIRST_TIMER_VERSIONS.includes(b.wordingVersion)) throw new HttpError(400, "The consent wording has changed. Ask them again with the new wording.");
    if (b.visitedOn > today()) throw new HttpError(400, "The visit date is in the future.");
    if (b.isChild && (!b.guardianName || !b.guardianPhone)) throw new HttpError(400, "A child needs a parent or guardian's name and phone.");
    if (b.isChild && b.phone) throw new HttpError(400, "Record the parent or guardian's phone, not the child's.");
    if (!b.isChild && (b.guardianName || b.guardianPhone)) throw new HttpError(400, "Only a child needs a parent or guardian.");
    const own = readPhone(b.phone), guardian = readPhone(b.guardianPhone);
    if ((b.sms || b.whatsapp) && !own && !guardian) throw new HttpError(400, "Messages need a phone number.");
    const result = await transaction(pool, async (db) => {
      const added = (await db.query(`INSERT INTO first_timers (id, branch_id, name, phone, visited_on, invited_by, is_child, guardian_name, guardian_phone, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (id) DO NOTHING`,
        [b.id, branchId, b.name, own, b.visitedOn, b.invitedBy ?? null, b.isChild, b.guardianName ?? null, guardian, req.user.id])).rowCount;
      if (!added) {
        const mine = (await db.query("SELECT 1 FROM first_timers WHERE id = $1 AND branch_id = $2 AND recorded_by = $3", [b.id, branchId, req.user.id])).rowCount;
        if (!mine) throw new HttpError(409, "This entry could not be saved. Please enter it again.");
        return { status: 200, samePhone: false }; // the same entry sent again
      }
      await db.query("INSERT INTO first_timer_history (first_timer_id, branch_id, status, changed_by) VALUES ($1,$2,'NEW',$3)", [b.id, branchId, req.user.id]);
      for (const [kind, granted] of [["STORAGE", true], ["SMS", b.sms], ["WHATSAPP", b.whatsapp]] as const)
        await db.query("INSERT INTO consents (branch_id, first_timer_id, kind, granted, wording_version, obtained_on, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)", [branchId, b.id, kind, granted, b.wordingVersion, b.visitedOn, req.user.id]);
      await audit(db, { actorId: req.user.id, action: "first_timer.added", entity: "first_timer", entityId: b.id, branchId, after: { visitedOn: b.visitedOn, isChild: b.isChild, sms: b.sms, whatsapp: b.whatsapp } });
      const same = (await db.query("SELECT 1 FROM first_timers WHERE branch_id = $1 AND id <> $2 AND $3::text IN (phone, guardian_phone) LIMIT 1", [branchId, b.id, own ?? guardian])).rowCount;
      return { status: 201, samePhone: !!same };
    });
    res.status(result.status).json({ id: b.id, samePhone: result.samePhone });
  });

  router.post("/branches/:branchId/first-timers/:id/status", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId), id = z.uuid().parse(req.params.id);
    await requireOpenBranch(pool, req.user, branchId, CAN.workFirstTimers);
    const { status } = z.strictObject({ status: z.enum(["NEW", "CONTACTED", "NO_ANSWER", "VISITED", "JOINED", "NOT_INTERESTED"]) }).parse(req.body);
    await transaction(pool, async (db) => {
      const before = await lock(db, req, branchId, id);
      await db.query("UPDATE first_timers SET status = $2 WHERE id = $1", [id, status]);
      await db.query("INSERT INTO first_timer_history (first_timer_id, branch_id, status, changed_by) VALUES ($1,$2,$3,$4)", [id, branchId, status, req.user.id]);
      await audit(db, { actorId: req.user.id, action: "first_timer.status", entity: "first_timer", entityId: id, branchId, before: { status: before.status }, after: { status } });
    });
    res.json({ ok: true });
  });

  router.post("/branches/:branchId/first-timers/:id/assign", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId), id = z.uuid().parse(req.params.id);
    await requireOpenBranch(pool, req.user, branchId, CAN.manageFirstTimers);
    const { userId } = z.strictObject({ userId: z.uuid().nullable() }).parse(req.body);
    await transaction(pool, async (db) => {
      const before = await lock(db, req, branchId, id);
      if (userId && !(await db.query(ASSIGNABLE + " AND u.id = $3", [branchId, WORKERS, userId])).rowCount) throw new HttpError(400, "Choose someone who works in this branch.");
      await db.query("UPDATE first_timers SET assigned_to = $2 WHERE id = $1", [id, userId]);
      await audit(db, { actorId: req.user.id, action: "first_timer.assigned", entity: "first_timer", entityId: id, branchId, before: { assignedTo: before.assignedTo }, after: { assignedTo: userId } });
    });
    res.json({ ok: true });
  });

  // Withdrawn consent. The visit stays as a number for reports; everything that names a person goes.
  router.post("/branches/:branchId/first-timers/:id/remove-details", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId), id = z.uuid().parse(req.params.id);
    await requireOpenBranch(pool, req.user, branchId, CAN.manageFirstTimers);
    await transaction(pool, async (db) => {
      await lock(db, req, branchId, id);
      await db.query("UPDATE first_timers SET name = NULL, phone = NULL, invited_by = NULL, guardian_name = NULL, guardian_phone = NULL, assigned_to = NULL, removed_by = $2, removed_at = now() WHERE id = $1", [id, req.user.id]);
      await db.query("UPDATE message_recipients SET phone = NULL, first_name = NULL, status = CASE WHEN status = 'QUEUED' THEN 'SKIPPED' ELSE status END WHERE first_timer_id = $1", [id]);
      await db.query(`INSERT INTO consents (branch_id, first_timer_id, kind, granted, wording_version, obtained_on, recorded_by)
        SELECT branch_id, first_timer_id, kind, false, wording_version, $2, $3 FROM consents WHERE first_timer_id = $1 AND granted`, [id, today(), req.user.id]);
      await audit(db, { actorId: req.user.id, action: "first_timer.details_removed", entity: "first_timer", entityId: id, branchId });
    });
    res.json({ ok: true });
  });
  return router;
}
