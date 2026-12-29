import express, { type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, requireBranch, requireRole } from "../access.ts";
import { today } from "../members/check.ts";

const STAGES = ["NEW", "CONTACTED", "NO_ANSWER", "VISITED", "JOINED", "NOT_INTERESTED"] as const;
const FIGURES = ["services", "men", "women", "children", "attendance", "attendanceBefore", "firstTimers", ...STAGES, "detailsRemoved", "unassigned", "sms", "smsKobo"] as const;
type Figures = Record<(typeof FIGURES)[number], number>;
interface BranchFigures { id: string; name: string; parentName: string; active: boolean; servicesBefore: number; figures: Figures }

const addDays = (iso: string, n: number) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** The Monday on or before a day. */
export const mondayOf = (iso: string) => addDays(iso, -((new Date(iso + "T00:00:00Z").getUTCDay() + 6) % 7));
/** Without a date: the week that ends with the latest Sunday, today included, because that is the service people want to see. */
export const weekFor = (asked: string | undefined, on = today()) => (asked ? mondayOf(asked) : addDays(mondayOf(addDays(on, 1)), -7));

/** One source for the branch report and the dashboard, so they cannot disagree. Numbers only: no names, phones or message text. */
async function weekFigures(pool: pg.Pool, userId: string, roles: string[], start: string, branchId: string | null): Promise<BranchFigures[]> {
  const stage = STAGES.map((s) => `count(*) FILTER (WHERE status = '${s}' AND removed_at IS NULL) AS "${s}"`).join(", ");
  const { rows } = await pool.query(
    `SELECT u.id, u.name, p.name AS "parentName", u.active, h.*, f.*, s.*
     FROM units u JOIN units p ON p.id = u.parent_id
     CROSS JOIN LATERAL (
       SELECT count(*) FILTER (WHERE held_on >= $3) AS services, count(*) FILTER (WHERE held_on < $3) AS "servicesBefore",
         sum(men) FILTER (WHERE held_on >= $3) AS men, sum(women) FILTER (WHERE held_on >= $3) AS women, sum(children) FILTER (WHERE held_on >= $3) AS children,
         sum(total) FILTER (WHERE held_on >= $3) AS attendance, sum(total) FILTER (WHERE held_on < $3) AS "attendanceBefore"
       FROM headcounts WHERE branch_id = u.id AND held_on >= $3::date - 7 AND held_on < $3::date + 7) h
     CROSS JOIN LATERAL (
       SELECT count(*) AS "firstTimers", ${stage}, count(*) FILTER (WHERE removed_at IS NOT NULL) AS "detailsRemoved",
         count(*) FILTER (WHERE removed_at IS NULL AND assigned_to IS NULL AND status NOT IN ('JOINED','NOT_INTERESTED')) AS unassigned
       FROM first_timers WHERE branch_id = u.id AND visited_on >= $3 AND visited_on < $3::date + 7) f
     CROSS JOIN LATERAL (
       SELECT count(*) AS sms, sum(coalesce(r.cost_kobo, r.parts * m.price_kobo)) AS "smsKobo"
       FROM messages m JOIN message_recipients r ON r.message_id = m.id
       WHERE m.branch_id = u.id AND m.provider <> 'console' AND r.sent_at IS NOT NULL AND (m.confirmed_at AT TIME ZONE 'Africa/Lagos')::date >= $3 AND (m.confirmed_at AT TIME ZONE 'Africa/Lagos')::date < $3::date + 7) s
     WHERE u.level = 'BRANCH' AND u.id IN (SELECT allowed_units($1, $2)) AND ($4::uuid IS NULL OR u.id = $4)
       AND ($4 IS NOT NULL OR u.active OR h.services > 0 OR f."firstTimers" > 0 OR s.sms > 0)
     ORDER BY p.name, u.name`, [userId, roles, start, branchId]);
  return rows.map((r) => ({ id: r.id, name: r.name, parentName: r.parentName, active: r.active, servicesBefore: Number(r.servicesBefore), figures: Object.fromEntries(FIGURES.map((k) => [k, Number(r[k] ?? 0)])) as Figures }));
}

export function reportRoutes(pool: pg.Pool): Router {
  const router = express.Router();
  const week = (q: unknown) => { const start = weekFor(z.object({ week: z.iso.date().optional() }).parse(q).week); return { start, end: addDays(start, 6), thisWeek: mondayOf(today()) }; };

  router.get("/reports/week", async (req, res) => {
    requireRole(req.user, CAN.readDashboard);
    const w = week(req.query), branches = await weekFigures(pool, req.user.id, CAN.readDashboard, w.start, null);
    const total = Object.fromEntries(FIGURES.map((k) => [k, branches.reduce((n, b) => n + b.figures[k], 0)])) as Figures;
    res.json({ ...w, total, branches });
  });

  router.get("/branches/:branchId/report", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireBranch(pool, req.user, branchId, CAN.readReports);
    const w = week(req.query), [branch] = await weekFigures(pool, req.user.id, CAN.readReports, w.start, branchId);
    const { rows: services } = await pool.query(`SELECT held_on::text AS "heldOn", service, special_name AS "specialName", men, women, children, total FROM headcounts
      WHERE branch_id = $1 AND branch_id IN (SELECT allowed_units($2, $3)) AND held_on >= $4 AND held_on < $4::date + 7 ORDER BY held_on, service, special_name`, [branchId, req.user.id, CAN.readReports, w.start]);
    res.json({ ...w, ...branch, services });
  });
  return router;
}
