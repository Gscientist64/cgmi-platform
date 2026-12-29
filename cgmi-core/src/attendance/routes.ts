import express, { type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, mayIn, requireBranch, requireOpenBranch } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { today } from "../members/check.ts";

const HEADCOUNT = `id, held_on::text AS "heldOn", service, special_name AS "specialName", men, women, children, total, version`;
const count = z.number().int().min(0).max(100_000);
const numbers = { men: count, women: count, children: count };
const newHeadcount = z.strictObject({ id: z.uuid(), heldOn: z.iso.date(), service: z.enum(["SUNDAY_1", "SUNDAY_2", "SUNDAY_3", "MIDWEEK", "SPECIAL"]), specialName: z.string().trim().min(1).max(80).optional(), ...numbers });
const correction = z.strictObject({ version: z.number().int().positive(), ...numbers });

export function headcountRoutes(pool: pg.Pool): Router {
  const router = express.Router();

  router.get("/branches/:branchId/headcounts", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    const unit = await requireBranch(pool, req.user, branchId, CAN.readHeadcount);
    const { rows } = await pool.query(`SELECT ${HEADCOUNT}, (SELECT display_name FROM users WHERE id = recorded_by) AS "recordedBy" FROM headcounts WHERE branch_id = $1 AND branch_id IN (SELECT allowed_units($2, $3)) ORDER BY held_on DESC, service, special_name LIMIT 50`, [branchId, req.user.id, CAN.readHeadcount]);
    res.json({ canRecord: unit.active && (await mayIn(pool, req.user, branchId, CAN.recordHeadcount)), items: rows });
  });

  router.post("/branches/:branchId/headcounts", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireOpenBranch(pool, req.user, branchId, CAN.recordHeadcount);
    const b = newHeadcount.parse(req.body);
    if (b.heldOn > today()) throw new HttpError(400, "The service date is in the future.");
    if ((b.service === "SPECIAL") !== !!b.specialName) throw new HttpError(400, "A special service needs a name.");
    const result = await transaction(pool, async (db) => {
      const row = (await db.query(`INSERT INTO headcounts (id, branch_id, held_on, service, special_name, men, women, children, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING ${HEADCOUNT}`,
        [b.id, branchId, b.heldOn, b.service, b.specialName ?? null, b.men, b.women, b.children, req.user.id])).rows[0];
      if (row) {
        await audit(db, { actorId: req.user.id, action: "headcount.recorded", entity: "headcount", entityId: b.id, branchId, after: row });
        return { status: 201, row };
      }
      const sent = (await db.query(`SELECT ${HEADCOUNT} FROM headcounts WHERE id = $1 AND branch_id = $2 AND recorded_by = $3`, [b.id, branchId, req.user.id])).rows[0];
      if (sent) return { status: 200, row: sent }; // the same entry sent again
      throw new HttpError(409, "This service already has a headcount. Correct that one instead.");
    });
    res.status(result.status).json(result.row);
  });

  router.patch("/branches/:branchId/headcounts/:id", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId), id = z.uuid().parse(req.params.id);
    await requireOpenBranch(pool, req.user, branchId, CAN.recordHeadcount);
    const b = correction.parse(req.body);
    res.json(await transaction(pool, async (db) => {
      const before = (await db.query(`SELECT ${HEADCOUNT} FROM headcounts WHERE id = $1 AND branch_id = $2 FOR UPDATE`, [id, branchId])).rows[0];
      if (!before) throw new HttpError(404, "Not found.");
      if (before.version !== b.version) throw new HttpError(409, "Someone else has just corrected this headcount. Check the new numbers, then try again.");
      const after = (await db.query(`UPDATE headcounts SET men = $2, women = $3, children = $4, version = version + 1 WHERE id = $1 RETURNING ${HEADCOUNT}`, [id, b.men, b.women, b.children])).rows[0];
      await audit(db, { actorId: req.user.id, action: "headcount.corrected", entity: "headcount", entityId: id, branchId, before, after });
      return after;
    }));
  });
  return router;
}
