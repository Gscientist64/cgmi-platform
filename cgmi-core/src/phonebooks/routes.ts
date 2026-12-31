import express, { type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, requireBranch, requireOpenBranch } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { isUnder18, normalPhone } from "../members/check.ts";
import { isoDay, openInChurchApps } from "../members/churchapps.ts";

const MAX_BOOKS = 100;
const name = z.string().trim().min(1).max(60), kind = z.enum(["DEPARTMENT", "WORKERS", "PASTORS", "OTHER"]);
const ids = z.array(z.string().min(1).max(64)).max(2000);
const BOOK = `b.id, b.name, b.kind, (SELECT count(*)::int FROM phonebook_people p WHERE p.phonebook_id = b.id) AS people`;

/** The people on a phonebook, or 404 when it is not this branch's. */
export async function phonebookPeople(pool: pg.Pool, branchId: string, id: string): Promise<{ name: string; people: Set<string> }> {
  const book = (await pool.query("SELECT name FROM phonebooks WHERE id = $1 AND branch_id = $2 AND removed_at IS NULL", [id, branchId])).rows[0];
  if (!book) throw new HttpError(404, "Not found.");
  return { name: book.name, people: new Set((await pool.query("SELECT churchapps_person_id AS id FROM phonebook_people WHERE phonebook_id = $1 AND branch_id = $2", [id, branchId])).rows.map((r) => r.id as string)) };
}
const nameTaken = (e: unknown) => { if ((e as { code?: string; constraint?: string }).constraint === "one_phonebook_per_name") throw new HttpError(409, "There is already a phonebook with this name."); throw e; };

/** Audit entries hold counts, never who is on a list. */
export function phonebookRoutes(pool: pg.Pool, churchAppsUrl: string): Router {
  const router = express.Router();
  router.get("/branches/:branchId/phonebooks", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireBranch(pool, req.user, branchId, CAN.sendMessages);
    res.json((await pool.query(`SELECT ${BOOK} FROM phonebooks b WHERE b.branch_id = $1 AND b.removed_at IS NULL ORDER BY array_position(ARRAY['PASTORS','WORKERS','DEPARTMENT','OTHER'], b.kind), lower(b.name)`, [branchId])).rows);
  });
  router.post("/branches/:branchId/phonebooks", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireOpenBranch(pool, req.user, branchId, CAN.sendMessages);
    const b = z.strictObject({ id: z.uuid(), name, kind }).parse(req.body);
    await transaction(pool, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('phonebooks-' || $1, 5))", [branchId]);
      if ((await db.query("SELECT 1 FROM phonebooks WHERE id = $1 AND branch_id = $2", [b.id, branchId])).rowCount) return; // pressed twice
      if (Number((await db.query("SELECT count(*) AS n FROM phonebooks WHERE branch_id = $1 AND removed_at IS NULL", [branchId])).rows[0].n) >= MAX_BOOKS) throw new HttpError(409, "This branch has too many phonebooks. Remove one first.");
      await db.query("INSERT INTO phonebooks (id, branch_id, name, kind, created_by) VALUES ($1,$2,$3,$4,$5)", [b.id, branchId, b.name, b.kind, req.user.id]).catch(nameTaken);
      await audit(db, { actorId: req.user.id, action: "phonebook.created", entity: "phonebook", entityId: b.id, branchId, after: { name: b.name, kind: b.kind } });
    });
    res.status(201).json((await pool.query(`SELECT ${BOOK} FROM phonebooks b WHERE b.id = $1 AND b.branch_id = $2`, [b.id, branchId])).rows[0]);
  });
  /** Every member who could be on it, for ticking. The number is shown so that two people with one name can be told apart. */
  router.get("/branches/:branchId/phonebooks/:id/people", async (req, res) => {
    const { branchId, ca } = await openInChurchApps(pool, req, churchAppsUrl, CAN.sendMessages);
    const book = await phonebookPeople(pool, branchId, z.uuid().parse(req.params.id));
    const agreed = Map.groupBy((await pool.query("SELECT DISTINCT ON (churchapps_person_id, kind) churchapps_person_id AS id, kind, granted FROM consents WHERE branch_id = $1 AND kind IN ('SMS','WHATSAPP') AND churchapps_person_id IS NOT NULL ORDER BY churchapps_person_id, kind, consents.id DESC", [branchId])).rows as { id: string; kind: string; granted: boolean }[], (r) => r.id);
    const may = (id: string, k: string) => !!agreed.get(id)?.some((r) => r.kind === k && r.granted);
    const people = (await ca.people()).filter((p) => { const birth = isoDay(p.birthDate); return p.membershipStatus !== "Deceased" && p.householdRole !== "Child" && !(birth && isUnder18(birth)); });
    res.json({ name: book.name, people: people.map((p) => ({ id: p.id, name: p.name?.display ?? "", phone: normalPhone(p.contactInfo?.mobilePhone ?? ""), sms: may(p.id, "SMS"), whatsapp: may(p.id, "WHATSAPP"), on: book.people.has(p.id) })).sort((x, y) => x.name.localeCompare(y.name)) });
  });
  router.post("/branches/:branchId/phonebooks/:id/people", async (req, res) => {
    const { branchId, ca } = await openInChurchApps(pool, req, churchAppsUrl, CAN.sendMessages), id = z.uuid().parse(req.params.id);
    const b = z.strictObject({ add: ids, remove: ids }).parse(req.body);
    await phonebookPeople(pool, branchId, id);
    const here = b.add.length ? new Set((await ca.people()).map((p) => p.id)) : new Set<string>();
    if (b.add.some((p) => !here.has(p))) throw new HttpError(400, "Someone chosen is not a member of this branch. Open the phonebook again.");
    await transaction(pool, async (db) => {
      const added = (await db.query("INSERT INTO phonebook_people (phonebook_id, branch_id, churchapps_person_id, added_by) SELECT $1, $2, x, $4 FROM unnest($3::text[]) x ON CONFLICT DO NOTHING", [id, branchId, b.add, req.user.id])).rowCount;
      const removed = (await db.query("DELETE FROM phonebook_people WHERE phonebook_id = $1 AND branch_id = $2 AND churchapps_person_id = ANY($3)", [id, branchId, b.remove])).rowCount;
      await audit(db, { actorId: req.user.id, action: "phonebook.people_changed", entity: "phonebook", entityId: id, branchId, after: { added, removed } });
    });
    res.json({ people: (await phonebookPeople(pool, branchId, id)).people.size });
  });
  router.post("/branches/:branchId/phonebooks/:id/remove", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId), id = z.uuid().parse(req.params.id);
    await requireOpenBranch(pool, req.user, branchId, CAN.sendMessages);
    await transaction(pool, async (db) => {
      const book = (await db.query("UPDATE phonebooks SET removed_at = now() WHERE id = $1 AND branch_id = $2 AND removed_at IS NULL RETURNING name", [id, branchId])).rows[0];
      if (!book) throw new HttpError(404, "Not found.");
      await db.query("DELETE FROM phonebook_people WHERE phonebook_id = $1", [id]);
      await audit(db, { actorId: req.user.id, action: "phonebook.removed", entity: "phonebook", entityId: id, branchId, before: { name: book.name } });
    });
    res.json({ ok: true });
  });
  return router;
}
