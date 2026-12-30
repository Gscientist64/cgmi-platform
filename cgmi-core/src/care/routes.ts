import express, { type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, mayIn, requireBranch, requireOpenBranch } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { TESTIMONY_WORDING } from "../members/wording.ts";
import { notify } from "../notices/notify.ts";

const id = z.uuid();
/** Who may read a prayer request, as the person asking chooses it. The pastor is always one of them. */
export const CIRCLES = {
  PASTOR: ["BRANCH_PASTOR"],
  LEADERS: ["BRANCH_PASTOR", "BRANCH_ADMIN"],
  TEAM: ["BRANCH_PASTOR", "BRANCH_ADMIN", "FOLLOW_UP_WORKER"],
  BRANCH: ["BRANCH_PASTOR", "BRANCH_ADMIN", "FOLLOW_UP_WORKER", "FINANCE_OFFICER", "MEMBER"]
} as const;
const newPrayer = z.strictObject({ id, body: z.string().trim().min(1).max(2000), circle: z.enum(["PASTOR", "LEADERS", "TEAM", "BRANCH"]) });
const newTestimony = z.strictObject({ id, title: z.string().trim().min(1).max(120), body: z.string().trim().min(1).max(4000), showName: z.boolean(), agree: z.literal(true) });
/** $1 the user. Their role must be held at this very branch, not above it, and be named on the request. */
const MAY_READ = `(p.user_id = $1 OR EXISTS (SELECT 1 FROM role_assignments ra JOIN users u ON u.id = ra.user_id WHERE ra.user_id = $1 AND ra.unit_id = p.branch_id AND ra.revoked_at IS NULL AND NOT u.disabled AND ra.role = ANY (p.visible_to)))`;

export function careRoutes(pool: pg.Pool): Router {
  const router = express.Router();

  router.get("/branches/:branchId/prayers", async (req, res) => {
    const branchId = id.parse(req.params.branchId);
    await requireBranch(pool, req.user, branchId, CAN.usePrayer);
    const { rows } = await pool.query(`SELECT p.id, p.body, p.visible_to AS "visibleTo", p.answered_at IS NOT NULL AS answered, p.created_at AS "createdAt", w.display_name AS "from", p.user_id = $1 AS mine,
        (SELECT count(*)::int FROM prayer_support s WHERE s.request_id = p.id) AS praying, EXISTS (SELECT 1 FROM prayer_support s WHERE s.request_id = p.id AND s.user_id = $1) AS "iPrayed"
      FROM prayer_requests p JOIN users w ON w.id = p.user_id WHERE p.branch_id = $2 AND p.withdrawn_at IS NULL AND ${MAY_READ} ORDER BY p.answered_at IS NOT NULL, p.created_at DESC LIMIT 100`, [req.user.id, branchId]);
    res.json(rows.map(({ visibleTo, ...r }) => ({ ...r, circle: Object.entries(CIRCLES).find(([, roles]) => roles.length === visibleTo.length)?.[0] })));
  });
  // The words stay out of the audit log and out of notices: those reach people who were not named.
  router.post("/branches/:branchId/prayers", async (req, res) => {
    const branchId = id.parse(req.params.branchId);
    await requireOpenBranch(pool, req.user, branchId, CAN.usePrayer);
    const b = newPrayer.parse(req.body), roles = CIRCLES[b.circle];
    const status = await transaction(pool, async (db) => {
      const row = (await db.query("INSERT INTO prayer_requests (id, branch_id, user_id, body, visible_to) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id", [b.id, branchId, req.user.id, b.body, roles])).rows[0];
      if (!row) {
        if ((await db.query("SELECT 1 FROM prayer_requests WHERE id = $1 AND branch_id = $2 AND user_id = $3", [b.id, branchId, req.user.id])).rowCount) return 200;
        throw new HttpError(409, "This already exists.");
      }
      await notify(db, { unitId: branchId, roles: roles.filter((r) => r !== "MEMBER" && r !== "FINANCE_OFFICER"), title: "New prayer request", body: "Someone in your branch has asked for prayer. Open the app to read it.", link: "cgmi/prayer", by: req.user.id });
      return 201;
    });
    res.status(status).json({ id: b.id });
  });
  const readable = async (db: Pick<pg.ClientBase, "query">, userId: string, prayerId: string) => {
    const row = (await db.query(`SELECT p.id, p.branch_id, p.user_id, p.answered_at FROM prayer_requests p WHERE p.id = $2 AND p.withdrawn_at IS NULL AND ${MAY_READ}`, [userId, prayerId])).rows[0];
    if (!row) throw new HttpError(404, "Not found.");
    return row;
  };
  router.post("/prayers/:id/prayed", async (req, res) => {
    const p = await readable(pool, req.user.id, id.parse(req.params.id));
    if (p.user_id === req.user.id) throw new HttpError(400, "This is your own request.");
    await transaction(pool, async (db) => {
      const first = (await db.query("INSERT INTO prayer_support (request_id, branch_id, user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1", [p.id, p.branch_id, req.user.id])).rowCount;
      if (first) await notify(db, { unitId: p.branch_id, userIds: [p.user_id], title: "Someone prayed for you", body: "A person who can see your prayer request has prayed.", link: "cgmi/prayer", by: req.user.id });
    });
    res.json({ ok: true });
  });
  router.post("/prayers/:id/answered", async (req, res) => {
    const p = await readable(pool, req.user.id, id.parse(req.params.id)), { answered } = z.strictObject({ answered: z.boolean() }).parse(req.body);
    if (p.user_id !== req.user.id) throw new HttpError(403, "Only the person who asked can do this.");
    await pool.query("UPDATE prayer_requests SET answered_at = CASE WHEN $2 THEN now() END WHERE id = $1", [p.id, answered]);
    res.json({ answered });
  });
  router.post("/prayers/:id/withdraw", async (req, res) => {
    const p = await readable(pool, req.user.id, id.parse(req.params.id));
    if (p.user_id !== req.user.id) throw new HttpError(403, "Only the person who asked can do this.");
    await pool.query("UPDATE prayer_requests SET body = NULL, withdrawn_at = now() WHERE id = $1 AND withdrawn_at IS NULL", [p.id]);
    res.json({ ok: true });
  });

  router.get("/branches/:branchId/testimonies", async (req, res) => {
    const branchId = id.parse(req.params.branchId);
    await requireBranch(pool, req.user, branchId, CAN.usePrayer);
    const canApprove = await mayIn(pool, req.user, branchId, CAN.approveTestimonies);
    const { rows } = await pool.query(`SELECT t.id, t.title, t.body, t.status, t.show_name AS "showName", t.created_at AS "createdAt", t.user_id = $1 AS mine, CASE WHEN t.show_name OR $3 OR t.user_id = $1 THEN u.display_name END AS "from"
      FROM testimonies t JOIN users u ON u.id = t.user_id WHERE t.branch_id = $2 AND t.status <> 'WITHDRAWN' AND (t.status = 'PUBLISHED' OR t.user_id = $1 OR ($3 AND t.status = 'WAITING')) ORDER BY t.status <> 'WAITING', t.created_at DESC LIMIT 100`, [req.user.id, branchId, canApprove]);
    res.json({ canApprove, wording: TESTIMONY_WORDING, items: rows });
  });
  router.post("/branches/:branchId/testimonies", async (req, res) => {
    const branchId = id.parse(req.params.branchId);
    await requireOpenBranch(pool, req.user, branchId, CAN.usePrayer);
    const b = newTestimony.parse(req.body);
    const status = await transaction(pool, async (db) => {
      const row = (await db.query("INSERT INTO testimonies (id, branch_id, user_id, title, body, show_name, consent_wording) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id", [b.id, branchId, req.user.id, b.title, b.body, b.showName, TESTIMONY_WORDING])).rows[0];
      if (!row) {
        if ((await db.query("SELECT 1 FROM testimonies WHERE id = $1 AND branch_id = $2 AND user_id = $3", [b.id, branchId, req.user.id])).rowCount) return 200;
        throw new HttpError(409, "This already exists.");
      }
      await notify(db, { unitId: branchId, roles: CAN.approveTestimonies, title: "A testimony is waiting", body: "Someone has shared a testimony. Read it and decide whether to show it.", link: "cgmi/testimonies", by: req.user.id });
      return 201;
    });
    res.status(status).json({ id: b.id });
  });
  router.post("/branches/:branchId/testimonies/:id/decide", async (req, res) => {
    const branchId = id.parse(req.params.branchId), testimonyId = id.parse(req.params.id), { publish } = z.strictObject({ publish: z.boolean() }).parse(req.body);
    await requireOpenBranch(pool, req.user, branchId, CAN.approveTestimonies);
    await transaction(pool, async (db) => {
      const t = (await db.query("SELECT user_id, status FROM testimonies WHERE id = $1 AND branch_id = $2 AND status <> 'WITHDRAWN' FOR UPDATE", [testimonyId, branchId])).rows[0];
      if (!t) throw new HttpError(404, "Not found.");
      const next = publish ? "PUBLISHED" : "DECLINED";
      if (t.status === next || t.status === "DECLINED") throw new HttpError(409, "Someone has already decided this one.");
      await db.query("UPDATE testimonies SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1", [testimonyId, next, req.user.id]);
      await audit(db, { actorId: req.user.id, action: "testimony.decided", entity: "testimony", entityId: testimonyId, branchId, before: { status: t.status }, after: { status: next } });
      if (publish) await notify(db, { unitId: branchId, userIds: [t.user_id], title: "Your testimony is showing", body: "Thank you for sharing. Your branch can read it now.", link: "cgmi/testimonies", by: req.user.id });
    });
    res.json({ ok: true });
  });
  router.post("/testimonies/:id/withdraw", async (req, res) => {
    const done = await pool.query("UPDATE testimonies SET status = 'WITHDRAWN', title = NULL, body = NULL WHERE id = $1 AND user_id = $2 AND status <> 'WITHDRAWN'", [id.parse(req.params.id), req.user.id]);
    if (!done.rowCount) throw new HttpError(404, "Not found.");
    res.json({ ok: true });
  });
  return router;
}
