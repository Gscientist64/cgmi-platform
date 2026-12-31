import express, { type Request, type Response, type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, mayIn, requireBranch, requireOpenBranch } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { normalPhone } from "../members/check.ts";
import { unlisted } from "./directory.ts";

const PLACE = `listed, address, city, state, phone, services, latitude::float8 AS latitude, longitude::float8 AS longitude`;
const details = z.strictObject({
  listed: z.boolean(), address: z.string().trim().min(1).max(200), city: z.string().trim().min(1).max(80), state: z.string().trim().min(1).max(80),
  phone: z.string().trim().max(30).nullable(), services: z.string().trim().max(500), latitude: z.number().min(-90).max(90).nullable(), longitude: z.number().min(-180).max(180).nullable()
});

export const finder = (pool: pg.Pool) => async (_req: Request, res: Response) => {
  const { rows } = await pool.query(`SELECT u.name, ${PLACE.replace("listed, ", "")} FROM branch_places p JOIN units u ON u.id = p.branch_id WHERE p.listed AND u.active ORDER BY p.state, p.city, u.name`);
  res.json([...rows.map((b) => ({ ...b, confirmed: true, position: b.latitude === null ? null : "good" })), ...unlisted(rows).map((c) => ({ ...c, phone: null, services: "", confirmed: false }))]);
};

export function placeRoutes(pool: pg.Pool): Router {
  const router = express.Router();
  /** For anyone signed in: branches that chose to be listed, only these details, and no ids. Then churches from public maps, marked as not confirmed. */
  router.get("/branch-finder", finder(pool));
  router.get("/branches/:branchId/place", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireBranch(pool, req.user, branchId, CAN.manageBranchDetails);
    res.json({ canEdit: await mayIn(pool, req.user, branchId, CAN.manageBranchDetails), place: (await pool.query(`SELECT ${PLACE} FROM branch_places WHERE branch_id = $1`, [branchId])).rows[0] ?? null });
  });
  router.post("/branches/:branchId/place", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireOpenBranch(pool, req.user, branchId, CAN.manageBranchDetails);
    const b = details.parse(req.body), phone = b.phone ? normalPhone(b.phone) : null;
    if (b.phone && !phone) throw new HttpError(400, "The phone number is not valid.");
    if ((b.latitude === null) !== (b.longitude === null)) throw new HttpError(400, "The position is not complete.");
    res.json(await transaction(pool, async (db) => {
      const before = (await db.query(`SELECT ${PLACE} FROM branch_places WHERE branch_id = $1 FOR UPDATE`, [branchId])).rows[0];
      const after = (await db.query(`INSERT INTO branch_places (branch_id, listed, address, city, state, phone, services, latitude, longitude, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (branch_id) DO UPDATE SET listed = $2, address = $3, city = $4, state = $5, phone = $6, services = $7, latitude = $8, longitude = $9, updated_by = $10, updated_at = now() RETURNING ${PLACE}`, [branchId, b.listed, b.address, b.city, b.state, phone, b.services, b.latitude, b.longitude, req.user.id])).rows[0];
      await audit(db, { actorId: req.user.id, action: "place.changed", entity: "branch_place", entityId: branchId, branchId, before, after });
      return after;
    }));
  });
  return router;
}
