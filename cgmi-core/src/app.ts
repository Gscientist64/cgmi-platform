import express, { type NextFunction, type Request, type Response } from "express";
import type pg from "pg";
import { z } from "zod";
import { abilities, authenticate, CAN, HttpError, requireRole, ROLES } from "./access.ts";
import { audit, transaction } from "./db.ts";
import { gate } from "./gate.ts";
import { status } from "./status.ts";
import { headcountRoutes } from "./attendance/routes.ts";
import { firstTimerRoutes } from "./first-timers/routes.ts";
import type { SmsSetup } from "./messages/provider.ts";
import { messageRoutes } from "./messages/routes.ts";
import { memberRoutes } from "./members/routes.ts";
import { reportRoutes } from "./reports/routes.ts";
import { chatRoutes } from "./chat/routes.ts";
import { careRoutes } from "./care/routes.ts";
import { publicNoteRoutes, visitorNoteRoutes } from "./care/visitors.ts";
import { feedRoutes, publicSermonRoutes } from "./feed/routes.ts";
import { SermonFiles } from "./feed/sermon-files.ts";
import { moneyRoutes } from "./money/routes.ts";
import type { NoticeSetup } from "./notices/provider.ts";
import { appMessageRoutes } from "./notices/app-messages.ts";
import { noticeRoutes } from "./notices/routes.ts";
import { phonebookRoutes } from "./phonebooks/routes.ts";
import { placeRoutes } from "./places/routes.ts";
import { pinRoutes, signInRoutes } from "./signin/routes.ts";
import { joinRoutes, publicRoutes } from "./joining/routes.ts";
import { teamRoutes } from "./team/routes.ts";

const UNIT = `id, parent_id AS "parentId", level, name, churchapps_church_id AS "churchappsChurchId", active`;
const ASSIGNMENT = `id, user_id AS "userId", unit_id AS "unitId", role, granted_at AS "grantedAt", revoked_at AS "revokedAt"`;
const uuid = z.uuid();
const name = z.string().trim().min(1).max(120);
const churchId = z.string().trim().min(1).max(64).nullable();
const newUnit = z.strictObject({ parentId: uuid.nullable(), level: z.enum(["HQ", "NATIONAL", "REGION", "BRANCH"]), name, churchappsChurchId: churchId.optional() });
const unitChange = z.strictObject({ name: name.optional(), active: z.boolean().optional(), churchappsChurchId: churchId.optional() });
const newAssignment = z.strictObject({ churchappsUserId: z.string().trim().min(1).max(64), displayName: name, unitId: uuid, role: z.enum(ROLES) });
const auditQuery = z.object({ branchId: uuid.optional(), before: z.coerce.number().int().positive().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });

export function createApp(options: { pool: pg.Pool; jwtSecret: string; churchAppsUrl: string; sms: SmsSetup; notices: NoticeSetup; /** ChurchApps can send invitations. */ mailReady?: boolean; allowedOrigins: string[]; /** Holds the time of the last good backup. */ backupFile?: string; /** Where uploaded sermons are kept. */ mediaFolder: string }) {
  const { pool } = options, files = new SermonFiles(pool, options.mediaFolder, options.jwtSecret);
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    res.set({ "Cache-Control": "no-store", Vary: "Origin", "X-Content-Type-Options": "nosniff" });
    if (origin && options.allowedOrigins.includes(origin)) res.set({ "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Allow-Methods": "GET, POST, PATCH" });
    if (req.method === "OPTIONS") { res.sendStatus(204); return; }
    next();
  });
  app.get("/health", async (_req, res) => { await pool.query("SELECT 1"); res.json({ ok: true }); });
  app.get("/status", status(pool, options.churchAppsUrl, options.backupFile));
  app.get("/gate", gate(pool, options.jwtSecret)); // for the web server only, which does not pass this address on from outside
  app.use(signInRoutes(pool, options.jwtSecret));
  app.use(publicRoutes(pool, options.jwtSecret));
  app.use(publicSermonRoutes(pool, files));
  app.use(publicNoteRoutes(pool));

  app.use(authenticate(pool, options.jwtSecret));
  app.use(/^\/branches\/[^/]+\/member-imports/, express.json({ limit: "1mb" })); // files of up to 1,000 members
  app.use(express.json({ limit: "100kb" }));

  app.get("/me", (req, res) => { res.json({ ...req.user, can: abilities(req.user) }); });

  app.get("/units", async (req, res) => {
    const { rows } = await pool.query(`SELECT ${UNIT} FROM units WHERE id IN (SELECT allowed_units($1, $2)) ORDER BY unit_rank(level), name`, [req.user.id, CAN.readUnits]);
    res.json(rows);
  });

  // 404, not 403, so nobody can find out which branches exist by trying ids.
  app.get("/units/:id", async (req, res) => {
    const { rows } = await pool.query(`SELECT ${UNIT} FROM units WHERE id = $3 AND id IN (SELECT allowed_units($1, $2))`, [req.user.id, CAN.readUnits, uuid.parse(req.params.id)]);
    if (!rows[0]) throw new HttpError(404, "Not found.");
    res.json(rows[0]);
  });

  app.post("/units", async (req, res) => {
    requireRole(req.user, CAN.manageUnits);
    const b = newUnit.parse(req.body);
    const unit = await transaction(pool, async (db) => {
      const { rows } = await db.query(`INSERT INTO units (parent_id, level, name, churchapps_church_id) VALUES ($1,$2,$3,$4) RETURNING ${UNIT}`, [b.parentId, b.level, b.name, b.churchappsChurchId ?? null]);
      await audit(db, { actorId: req.user.id, action: "unit.created", entity: "unit", entityId: rows[0].id, branchId: b.level === "BRANCH" ? rows[0].id : null, after: rows[0] });
      return rows[0];
    });
    res.status(201).json(unit);
  });

  app.patch("/units/:id", async (req, res) => {
    requireRole(req.user, CAN.manageUnits);
    const id = uuid.parse(req.params.id), b = unitChange.parse(req.body);
    res.json(await transaction(pool, async (db) => {
      const before = (await db.query(`SELECT ${UNIT} FROM units WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!before) throw new HttpError(404, "Not found.");
      const next = { ...before, ...b };
      const after = (await db.query(`UPDATE units SET name = $2, active = $3, churchapps_church_id = $4 WHERE id = $1 RETURNING ${UNIT}`, [id, next.name, next.active, next.churchappsChurchId])).rows[0];
      await audit(db, { actorId: req.user.id, action: "unit.changed", entity: "unit", entityId: id, branchId: before.level === "BRANCH" ? id : null, before, after });
      return after;
    }));
  });

  app.get("/role-assignments", async (req, res) => {
    requireRole(req.user, CAN.manageRoles);
    const { rows } = await pool.query(
      `SELECT ra.id, ra.user_id AS "userId", u.display_name AS "displayName", ra.unit_id AS "unitId", un.name AS "unitName", ra.role, ra.granted_at AS "grantedAt"
       FROM role_assignments ra JOIN users u ON u.id = ra.user_id JOIN units un ON un.id = ra.unit_id
       WHERE ra.revoked_at IS NULL AND ra.unit_id IN (SELECT allowed_units($1, $2)) ORDER BY un.name, u.display_name`, [req.user.id, CAN.manageRoles]);
    res.json(rows);
  });

  app.post("/role-assignments", async (req, res) => {
    requireRole(req.user, CAN.manageRoles);
    const b = newAssignment.parse(req.body);
    const created = await transaction(pool, async (db) => {
      await db.query("INSERT INTO users (churchapps_user_id, display_name) VALUES ($1,$2) ON CONFLICT (churchapps_user_id) DO NOTHING", [b.churchappsUserId, b.displayName]);
      const user = (await db.query("SELECT id FROM users WHERE churchapps_user_id = $1", [b.churchappsUserId])).rows[0];
      const unit = (await db.query("SELECT level FROM units WHERE id = $1", [b.unitId])).rows[0];
      if (!unit) throw new HttpError(404, "Not found.");
      const row = (await db.query(`INSERT INTO role_assignments (user_id, unit_id, role, granted_by) VALUES ($1,$2,$3,$4) RETURNING ${ASSIGNMENT}`, [user.id, b.unitId, b.role, req.user.id])).rows[0];
      await audit(db, { actorId: req.user.id, action: "role.granted", entity: "role_assignment", entityId: row.id, branchId: unit.level === "BRANCH" ? b.unitId : null, after: row });
      return row;
    });
    res.status(201).json(created);
  });

  app.post("/role-assignments/:id/revoke", async (req, res) => {
    requireRole(req.user, CAN.manageRoles);
    const id = uuid.parse(req.params.id);
    res.json(await transaction(pool, async (db) => {
      // Locking every HQ admin row stops two admins removing each other at the same moment.
      const admins = (await db.query("SELECT ra.id FROM role_assignments ra JOIN users u ON u.id = ra.user_id WHERE ra.role = 'HQ_ADMIN' AND ra.revoked_at IS NULL AND NOT u.disabled ORDER BY ra.id FOR UPDATE OF ra")).rows;
      const before = (await db.query(`SELECT ${ASSIGNMENT} FROM role_assignments WHERE id = $1 AND revoked_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!before) throw new HttpError(404, "Not found.");
      if (before.role === "HQ_ADMIN" && admins.length <= 1) throw new HttpError(409, "This is the last HQ admin. Add another one first.");
      const after = (await db.query(`UPDATE role_assignments SET revoked_at = now(), revoked_by = $2 WHERE id = $1 RETURNING ${ASSIGNMENT}`, [id, req.user.id])).rows[0];
      const unit = (await db.query("SELECT level FROM units WHERE id = $1", [before.unitId])).rows[0];
      await audit(db, { actorId: req.user.id, action: "role.revoked", entity: "role_assignment", entityId: id, branchId: unit.level === "BRANCH" ? before.unitId : null, before, after });
      return after;
    }));
  });

  // Entries without a branch (HQ, national, regional changes) are for HQ only.
  app.get("/audit-log", async (req, res) => {
    requireRole(req.user, CAN.readAudit);
    const q = auditQuery.parse(req.query);
    const isHq = req.user.roles.some((r) => r.role === "HQ_ADMIN");
    const { rows } = await pool.query(
      `SELECT a.id, a.at, u.display_name AS actor, a.action, a.entity, a.entity_id AS "entityId", a.branch_id AS "branchId", a.before, a.after
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id
       WHERE (a.branch_id IN (SELECT allowed_units($1, $2)) OR ($3 AND a.branch_id IS NULL))
         AND ($4::uuid IS NULL OR a.branch_id = $4) AND ($5::bigint IS NULL OR a.id < $5)
       ORDER BY a.id DESC LIMIT $6`, [req.user.id, CAN.readAudit, isHq, q.branchId ?? null, q.before ?? null, q.limit]);
    res.json(rows);
  });

  app.use(memberRoutes(pool, options.churchAppsUrl));
  app.use(headcountRoutes(pool));
  app.use(firstTimerRoutes(pool));
  app.use(reportRoutes(pool));
  app.use(messageRoutes(pool, options.churchAppsUrl, options.sms));
  app.use(phonebookRoutes(pool, options.churchAppsUrl));
  app.use(appMessageRoutes(pool, options.notices));
  app.use(feedRoutes(pool, files));
  app.use(files.routes());
  app.use(careRoutes(pool));
  app.use(visitorNoteRoutes(pool));
  app.use(chatRoutes(pool, options.churchAppsUrl));
  app.use(placeRoutes(pool));
  app.use(moneyRoutes(pool));
  app.use(noticeRoutes(pool, options.notices));
  app.use(teamRoutes(pool, options.churchAppsUrl, !!options.mailReady));
  app.use(joinRoutes(pool, options.churchAppsUrl));
  app.use(pinRoutes(pool, options.jwtSecret));

  app.use(() => { throw new HttpError(404, "Not found."); });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const code = (err as { code?: string }).code;
    if (err instanceof HttpError) res.status(err.status).json({ error: err.message });
    else if (err instanceof z.ZodError) res.status(400).json({ error: "Please check the form.", fields: err.issues.map((i) => ({ field: i.path.join("."), message: i.message })) });
    else if (code === "23505") res.status(409).json({ error: "This already exists." });
    else if (code === "23514" || code === "23503") res.status(400).json({ error: "This does not fit. Check it and try again." });
    else if ((err as { type?: string }).type?.startsWith("entity.")) res.status(400).json({ error: "The request could not be read." });
    else { console.error("Unexpected error", err instanceof Error ? err.stack : "unknown"); res.status(500).json({ error: "Something went wrong. Please try again." }); }
  });
  return app;
}
