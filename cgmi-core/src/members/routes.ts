import express, { type Request, type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { checkFile, COLUMNS, FileProblem, isUnder18, today } from "./check.ts";
import { ChurchApps, isoDay } from "./churchapps.ts";
import { asExisting, IMPORT, runImport, undoImport } from "./import.ts";
import { WORDING, WORDING_VERSION } from "./wording.ts";

const uuid = z.uuid();
const csv = z.string().min(1).max(500_000);
const importBody = z.strictObject({ csv, skipProblems: z.boolean().default(false) });
const consentBody = z.strictObject({ personId: z.string().min(1).max(64), obtainedOn: z.iso.date(), storage: z.boolean(), sms: z.boolean(), whatsapp: z.boolean(), guardianName: z.string().trim().min(1).max(120).optional() });

export function memberRoutes(pool: pg.Pool, churchAppsUrl: string): Router {
  const router = express.Router();

  /** The branch must be open, within the user's reach for this job, and the one they are signed in to in ChurchApps. */
  async function open(req: Request): Promise<{ branchId: string; ca: ChurchApps }> {
    const branchId = uuid.parse(req.params.branchId);
    const { rows } = await pool.query(
      `SELECT level, active, churchapps_church_id AS church, id IN (SELECT allowed_units($2, $4)) AS may FROM units WHERE id = $1 AND id IN (SELECT allowed_units($2, $3))`,
      [branchId, req.user.id, CAN.readUnits, CAN.manageMembers]);
    const unit = rows[0];
    if (!unit || unit.level !== "BRANCH") throw new HttpError(404, "Not found.");
    if (!unit.may) throw new HttpError(403, "You are not allowed to do this.");
    if (!unit.active) throw new HttpError(409, "This branch is closed.");
    if (!unit.church) throw new HttpError(409, "This branch is not linked to ChurchApps yet. Ask your HQ admin.");
    if (req.churchApps.churchId !== unit.church) throw new HttpError(409, "Switch to this branch first, then try again.");
    return { branchId, ca: new ChurchApps(churchAppsUrl, req.churchApps.token) };
  }
  const readable = <T>(work: () => T): T => { try { return work(); } catch (e) { if (e instanceof FileProblem) throw new HttpError(400, e.message); throw e; } };

  router.get("/member-import-template", (_req, res) => { res.type("text/csv").attachment("cgmi-members.csv").send("\uFEFF" + COLUMNS.join(",") + "\r\n"); });
  router.get("/consent-wording", (_req, res) => { res.json({ version: WORDING_VERSION, ...WORDING }); });

  router.post("/branches/:branchId/member-imports/check", async (req, res) => {
    const { ca } = await open(req), b = importBody.parse(req.body);
    readable(() => checkFile(b.csv)); // report an unreadable file before asking ChurchApps
    const existing = (await ca.people()).map(asExisting), r = readable(() => checkFile(b.csv, existing));
    res.json({ total: r.total, ready: r.ready.length, problems: r.problems, remainingCsv: r.remainingCsv });
  });
  router.post("/branches/:branchId/member-imports", async (req, res) => {
    const { branchId, ca } = await open(req), b = importBody.parse(req.body);
    readable(() => checkFile(b.csv));
    res.status(201).json(await runImport({ pool, ca, branchId, actorId: req.user.id, csv: b.csv, skipProblems: b.skipProblems }));
  });
  router.get("/branches/:branchId/member-imports", async (req, res) => {
    const { branchId } = await open(req);
    res.json((await pool.query(`SELECT ${IMPORT}, (SELECT display_name FROM users WHERE id = started_by) AS "startedBy", status IN ('RUNNING','DONE') AND started_at > now() - interval '24 hours' AS "canUndo" FROM member_imports WHERE branch_id = $1 ORDER BY started_at DESC LIMIT 20`, [branchId])).rows);
  });
  router.post("/branches/:branchId/member-imports/:id/undo", async (req, res) => {
    const { branchId, ca } = await open(req);
    res.json(await undoImport({ pool, ca, branchId, actorId: req.user.id, importId: uuid.parse(req.params.id) }));
  });

  // Members whose newest storage consent is missing or refused. Catches people added by hand in ChurchApps.
  router.get("/branches/:branchId/consents/missing", async (req, res) => {
    const { branchId, ca } = await open(req);
    const { rows } = await pool.query("SELECT DISTINCT ON (churchapps_person_id) churchapps_person_id AS id, granted FROM consents WHERE branch_id = $1 AND kind = 'STORAGE' ORDER BY churchapps_person_id, id DESC", [branchId]);
    const latest = new Map(rows.map((r) => [r.id, r.granted]));
    res.json((await ca.people()).filter((p) => latest.get(p.id) !== true).map((p) => ({
      personId: p.id, name: p.name?.display ?? "", refused: latest.get(p.id) === false, needsGuardian: p.householdRole === "Child" || (!!isoDay(p.birthDate) && isUnder18(isoDay(p.birthDate)!))
    })).sort((a, b) => a.name.localeCompare(b.name)));
  });
  router.get("/branches/:branchId/consents", async (req, res) => {
    const { branchId } = await open(req), personId = z.string().min(1).max(64).parse(req.query.personId);
    res.json((await pool.query(`SELECT kind, granted, wording_version AS "wordingVersion", obtained_on::text AS "obtainedOn", guardian_name AS "guardianName", recorded_at AS "recordedAt" FROM consents WHERE branch_id = $1 AND churchapps_person_id = $2 ORDER BY id DESC`, [branchId, personId])).rows);
  });
  router.post("/branches/:branchId/consents", async (req, res) => {
    const { branchId, ca } = await open(req), b = consentBody.parse(req.body);
    if (b.obtainedOn > today()) throw new HttpError(400, "The consent date is in the future.");
    if (!b.storage && (b.sms || b.whatsapp)) throw new HttpError(400, "Messages need consent to keep the person's details first.");
    const person = await ca.person(b.personId);
    if (!person) throw new HttpError(404, "Not found.");
    const birth = isoDay(person.birthDate);
    if (b.storage && (person.householdRole === "Child" || (birth && isUnder18(birth))) && !b.guardianName) throw new HttpError(400, "A child needs a parent or guardian's name.");
    await transaction(pool, async (db) => {
      for (const [kind, granted] of [["STORAGE", b.storage], ["SMS", b.sms], ["WHATSAPP", b.whatsapp]] as const)
        await db.query("INSERT INTO consents (branch_id, churchapps_person_id, kind, granted, wording_version, obtained_on, guardian_name, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [branchId, b.personId, kind, granted, WORDING_VERSION, b.obtainedOn, b.guardianName ?? null, req.user.id]);
      await audit(db, { actorId: req.user.id, action: "consent.recorded", entity: "branch", entityId: branchId, branchId, after: { churchappsPersonId: b.personId, storage: b.storage, sms: b.sms, whatsapp: b.whatsapp } });
    });
    res.status(201).json({ ok: true });
  });
  return router;
}
