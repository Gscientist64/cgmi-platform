import express, { type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, requireBranch, requireOpenBranch, type Role } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { audience, notify } from "./notify.ts";
import type { NoticeSetup } from "./provider.ts";

const TO: Record<"EVERYONE" | "WORKERS" | "PASTORS", readonly Role[] | undefined> = { EVERYONE: undefined, WORKERS: ["BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER", "FOLLOW_UP_WORKER"], PASTORS: ["BRANCH_PASTOR"] };
const to = z.enum(["EVERYONE", "WORKERS", "PASTORS"]);
const message = z.strictObject({ id: z.uuid(), to, title: z.string().trim().min(1).max(80), body: z.string().trim().min(1).max(600), /** As shown before sending. */ people: z.number().int().min(1) });

/** A leader's own words to people of one branch who use the app: in the app at once, and as a pop-up on phones that turned them on. */
export function appMessageRoutes(pool: pg.Pool, setup: NoticeSetup): Router {
  const router = express.Router();
  router.get("/branches/:branchId/app-messages", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireBranch(pool, req.user, branchId, CAN.sendMessages);
    const { rows } = await pool.query(`SELECT n.id, n.title, n.body, n.created_at AS "sentAt", (SELECT display_name FROM users WHERE id = n.created_by) AS "sentBy", a.after ->> 'to' AS "to",
      (SELECT count(*)::int FROM notice_readers r WHERE r.notice_id = n.id) AS people, (SELECT count(*)::int FROM notice_readers r WHERE r.notice_id = n.id AND r.read_at IS NOT NULL) AS read,
      (SELECT count(DISTINCT user_id)::int FROM notice_sends s WHERE s.notice_id = n.id AND s.channel = 'PUSH' AND s.status = 'SENT') AS popups, (SELECT count(*)::int FROM notice_sends s WHERE s.notice_id = n.id AND s.status IN ('QUEUED','SENDING')) AS waiting
      FROM notices n JOIN audit_log a ON a.branch_id = $1 AND a.entity_id = n.id AND a.action = 'app_message.sent' WHERE n.unit_id = $1 ORDER BY n.created_at DESC LIMIT 30`, [branchId]);
    res.json({ live: setup.push.live, items: rows });
  });
  router.get("/branches/:branchId/app-messages/audience", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireOpenBranch(pool, req.user, branchId, CAN.sendMessages);
    const { people, push, email } = await audience(pool, branchId, req.user.id, TO[to.parse(req.query.to)]);
    res.json({ people, push, email, costKobo: 0, live: setup.push.live });
  });
  router.post("/branches/:branchId/app-messages", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireOpenBranch(pool, req.user, branchId, CAN.sendMessages);
    const b = message.parse(req.body);
    await transaction(pool, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('app-message-' || $1, 5))", [b.id]);
      const old = (await db.query("SELECT unit_id FROM notices WHERE id = $1", [b.id])).rows[0];
      if (old && old.unit_id !== branchId) throw new HttpError(404, "Not found.");
      if (old) return; // pressed twice
      const now = (await audience(db, branchId, req.user.id, TO[b.to])).people;
      if (now !== b.people) throw new HttpError(409, "The number of people has changed. Check the message again.");
      await notify(db, { id: b.id, unitId: branchId, roles: TO[b.to], title: b.title, body: b.body, link: "cgmi/notices", by: req.user.id });
      await audit(db, { actorId: req.user.id, action: "app_message.sent", entity: "notice", entityId: b.id, branchId, after: { to: b.to, people: now } });
    });
    res.status(201).json({ ok: true });
  });
  return router;
}
