import express, { type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, mayIn, requireBranch, requireOpenBranch, type Role } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { normalPhone } from "../members/check.ts";
import { VISITOR_PRAYER_WORDING, VISITOR_TESTIMONY_WORDING, VISITOR_VERSION } from "../members/wording.ts";
import { notify } from "../notices/notify.ts";
import { limitPerMinute } from "../signin/routes.ts";

const id = z.uuid(), MOST_WAITING = 300, PASTOR: Role[] = ["BRANCH_PASTOR"];
const text = (max: number) => z.string().trim().min(1).max(max);
const newNote = z.strictObject({ id, branchId: id, kind: z.enum(["PRAYER", "TESTIMONY"]), name: text(120).nullable(), phone: text(30).nullable(), title: text(120).nullable(), body: text(4000), showName: z.boolean(), agree: z.literal(true), wordingVersion: z.literal(VISITOR_VERSION) });
const ERASED = "status = 'CLOSED', name = NULL, phone = NULL, title = NULL, body = NULL";

/** For people without an account. They can write and take back, but read nothing. */
export function publicNoteRoutes(pool: pg.Pool): Router {
  const router = express.Router();
  router.get("/public/note-wording", (_req, res) => { res.json({ version: VISITOR_VERSION, prayer: VISITOR_PRAYER_WORDING, testimony: VISITOR_TESTIMONY_WORDING }); });
  router.post("/public/notes", limitPerMinute(10), async (req, res) => {
    const b = newNote.parse(req.body), prayer = b.kind === "PRAYER", phone = b.phone ? normalPhone(b.phone) : null;
    if (b.phone && !phone) throw new HttpError(400, "Please check the phone number.");
    if (prayer !== (b.title === null) || (prayer && b.showName) || (!prayer && b.phone)) throw new HttpError(400, "Please check the form.");
    if (b.showName && !b.name) throw new HttpError(400, "Enter your name, or choose not to show it.");
    const branch = (await pool.query(`SELECT (SELECT count(*)::int FROM visitor_notes WHERE branch_id = u.id AND status = 'WAITING' AND kind = $2) AS waiting, EXISTS (SELECT 1 FROM role_assignments ra JOIN users p ON p.id = ra.user_id WHERE ra.unit_id = u.id AND ra.role = 'BRANCH_PASTOR' AND ra.revoked_at IS NULL AND NOT p.disabled) AS pastor
      FROM units u WHERE u.id = $1 AND u.level = 'BRANCH' AND u.active AND u.churchapps_church_id IS NOT NULL`, [b.branchId, b.kind])).rows[0];
    if (!branch) throw new HttpError(404, "This branch cannot receive messages yet.");
    if (prayer && !branch.pastor) throw new HttpError(409, "This branch has no pastor in the app yet. Please choose another branch.");
    if (branch.waiting >= MOST_WAITING) throw new HttpError(503, "This branch has too many messages waiting. Please try again in a few days.");
    await transaction(pool, async (db) => {
      const added = await db.query("INSERT INTO visitor_notes (id, branch_id, kind, name, phone, title, body, show_name, wording) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING", [b.id, b.branchId, b.kind, b.name, phone, b.title, b.body, b.showName, b.wordingVersion + ": " + (prayer ? VISITOR_PRAYER_WORDING : VISITOR_TESTIMONY_WORDING)]);
      if (added.rowCount) await notify(db, prayer ? { unitId: b.branchId, roles: PASTOR, title: "A visitor asks for prayer", body: "Open the app to read it. Only you can.", link: "cgmi/prayer", by: null } : { unitId: b.branchId, roles: CAN.approveTestimonies, title: "A visitor sent a testimony", body: "Read it and decide whether to show it.", link: "cgmi/testimonies", by: null });
    });
    res.status(202).json({ ok: true });
  });
  /** The same answer whatever became of it. */
  router.post("/public/notes/:id/withdraw", async (req, res) => {
    await pool.query(`UPDATE visitor_notes SET ${ERASED} WHERE id = $1 AND status <> 'CLOSED'`, [id.parse(req.params.id)]);
    res.json({ ok: true });
  });
  return router;
}

export function visitorNoteRoutes(pool: pg.Pool): Router {
  const router = express.Router();
  // The pastor of this very branch, and nobody above or beside.
  router.get("/branches/:branchId/visitor-prayers", async (req, res) => {
    const branchId = id.parse(req.params.branchId);
    await requireBranch(pool, req.user, branchId, PASTOR);
    res.json((await pool.query(`SELECT id, name, phone, body, sent_at AS "sentAt" FROM visitor_notes WHERE branch_id = $1 AND kind = 'PRAYER' AND status = 'WAITING' ORDER BY sent_at LIMIT 100`, [branchId])).rows);
  });
  router.post("/branches/:branchId/visitor-prayers/:id/done", async (req, res) => {
    const branchId = id.parse(req.params.branchId), noteId = id.parse(req.params.id);
    await requireOpenBranch(pool, req.user, branchId, PASTOR);
    if (!(await pool.query(`UPDATE visitor_notes SET ${ERASED}, decided_by = $3, decided_at = now() WHERE id = $1 AND branch_id = $2 AND kind = 'PRAYER' AND status = 'WAITING'`, [noteId, branchId, req.user.id])).rowCount) throw new HttpError(404, "Not found.");
    res.json({ ok: true });
  });

  router.get("/branches/:branchId/visitor-testimonies", async (req, res) => {
    const branchId = id.parse(req.params.branchId);
    await requireBranch(pool, req.user, branchId, CAN.usePrayer);
    const canApprove = await mayIn(pool, req.user, branchId, CAN.approveTestimonies);
    res.json({ canApprove, items: (await pool.query(`SELECT id, title, body, status, show_name AS "showName", CASE WHEN show_name OR $2 THEN name END AS "from", sent_at AS "createdAt" FROM visitor_notes WHERE branch_id = $1 AND kind = 'TESTIMONY' AND (status = 'PUBLISHED' OR ($2 AND status = 'WAITING')) ORDER BY status <> 'WAITING', sent_at DESC LIMIT 100`, [branchId, canApprove])).rows });
  });
  /** Declining, or taking down one that shows, erases it. */
  router.post("/branches/:branchId/visitor-testimonies/:id/decide", async (req, res) => {
    const branchId = id.parse(req.params.branchId), noteId = id.parse(req.params.id), { publish } = z.strictObject({ publish: z.boolean() }).parse(req.body);
    await requireOpenBranch(pool, req.user, branchId, CAN.approveTestimonies);
    await transaction(pool, async (db) => {
      const before = (await db.query("SELECT status FROM visitor_notes WHERE id = $1 AND branch_id = $2 AND kind = 'TESTIMONY' FOR UPDATE", [noteId, branchId])).rows[0]?.status;
      if (!before) throw new HttpError(404, "Not found.");
      if (before === "CLOSED" || (publish && before === "PUBLISHED")) throw new HttpError(409, "Someone has already decided this one.");
      await db.query(`UPDATE visitor_notes SET ${publish ? "status = 'PUBLISHED'" : ERASED}, decided_by = $2, decided_at = now() WHERE id = $1`, [noteId, req.user.id]);
      await audit(db, { actorId: req.user.id, action: "testimony.decided", entity: "visitor_note", entityId: noteId, branchId, before: { status: before }, after: { status: publish ? "PUBLISHED" : "CLOSED" } });
    });
    res.json({ ok: true });
  });
  return router;
}
