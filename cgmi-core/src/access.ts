import { jwtVerify } from "jose";
import type { NextFunction, Request, Response } from "express";
import type pg from "pg";

export const ROLES = ["HQ_ADMIN", "REGIONAL_OVERSEER", "BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"] as const;
export type Role = (typeof ROLES)[number];

/** Which roles allow what. A role applies to the unit where it is held and everything below it. */
export const CAN = {
  readUnits: [...ROLES],
  manageUnits: ["HQ_ADMIN"],
  manageRoles: ["HQ_ADMIN"],
  manageMembers: ["HQ_ADMIN", "BRANCH_PASTOR", "BRANCH_ADMIN"],
  recordHeadcount: ["HQ_ADMIN", "BRANCH_PASTOR", "BRANCH_ADMIN", "FOLLOW_UP_WORKER"],
  readHeadcount: ["HQ_ADMIN", "REGIONAL_OVERSEER", "BRANCH_PASTOR", "BRANCH_ADMIN", "FOLLOW_UP_WORKER"],
  /** See everyone, assign, and remove details. */
  manageFirstTimers: ["HQ_ADMIN", "BRANCH_PASTOR", "BRANCH_ADMIN"],
  /** Add, and work with those they added or were given. */
  workFirstTimers: ["HQ_ADMIN", "BRANCH_PASTOR", "BRANCH_ADMIN", "FOLLOW_UP_WORKER"],
  sendMessages: ["HQ_ADMIN", "BRANCH_PASTOR", "BRANCH_ADMIN"],
  readReports: ["HQ_ADMIN", "REGIONAL_OVERSEER", "BRANCH_PASTOR", "BRANCH_ADMIN"],
  /** All branches the user oversees, side by side. */
  readDashboard: ["HQ_ADMIN", "REGIONAL_OVERSEER"],
  readAudit: ["HQ_ADMIN", "BRANCH_PASTOR"],
  /** Announcements, events and sermons. Everyone reads; these write. */
  publish: ["HQ_ADMIN", "REGIONAL_OVERSEER", "BRANCH_PASTOR", "BRANCH_ADMIN"],
  /** The prayer requests they may read are decided by each request, not here. */
  usePrayer: ["BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"],
  /** Who may write to whom is in src/chat/routes.ts. HQ and overseers take no part. */
  useChat: ["BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"],
  approveTestimonies: ["BRANCH_PASTOR", "BRANCH_ADMIN"],
  manageBranchDetails: ["HQ_ADMIN", "BRANCH_PASTOR", "BRANCH_ADMIN"],
  readMoney: ["HQ_ADMIN", "REGIONAL_OVERSEER", "BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER"],
  askExpense: ["BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER"],
  /** Never their own. Also needed to take back an entry and to close the books. */
  approveMoney: ["BRANCH_PASTOR", "BRANCH_ADMIN"],
  recordMoney: ["BRANCH_ADMIN", "FINANCE_OFFICER"],
  setBudget: ["BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER"],
  /** Which roles each may give is in src/team/routes.ts. */
  manageTeam: ["HQ_ADMIN", "BRANCH_PASTOR", "BRANCH_ADMIN"]
} satisfies Record<string, Role[]>;

export interface CurrentUser { id: string; displayName: string; roles: { role: Role; unitId: string; unitName: string }[] }
declare module "express-serve-static-core" { interface Request { user: CurrentUser; /** Only for passing the user's own login on to ChurchApps. */ churchApps: { token: string; churchId: string; email: string } } }

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/**
 * Checks a ChurchApps login: signed with our key, not expired, and a real sign-in rather than an OAuth, public-site or other token.
 * Our own data needs a branch token, which lasts an hour. "main" also accepts the 2-day main sign-in, which ChurchApps uses for choosing a branch.
 * That one has no type and no permissions. The token given halfway through two-step sign-in looks like it, but names a purpose.
 */
export async function readLogin(authorization: string | undefined, jwtSecret: string, accept: "branch" | "main" = "branch"): Promise<{ token: string; id: string; churchId: string; email: string }> {
  const token = /^Bearer (\S+)$/.exec(authorization ?? "")?.[1];
  if (!token) throw new HttpError(401, "Please sign in.");
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(jwtSecret), { algorithms: ["HS256"], requiredClaims: ["exp"] });
    const main = accept === "main" && ["tokenType", "churchId", "permissions", "purpose"].every((c) => payload[c] === undefined) && typeof payload.email === "string";
    if ((payload.tokenType === "session" || main) && typeof payload.id === "string" && payload.id) return { token, id: payload.id, churchId: typeof payload.churchId === "string" ? payload.churchId : "", email: typeof payload.email === "string" ? payload.email : "" };
  } catch { /* handled below */ }
  throw new HttpError(401, "Please sign in again.");
}

/** The login only says who the person is; what they may see comes from our own tables, read on every request. */
export function authenticate(pool: pg.Pool, jwtSecret: string) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const login = await readLogin(req.headers.authorization, jwtSecret);
    const { rows } = await pool.query(
      `SELECT u.id, u.display_name, ra.role, ra.unit_id, un.name AS unit_name
       FROM users u JOIN role_assignments ra ON ra.user_id = u.id AND ra.revoked_at IS NULL JOIN units un ON un.id = ra.unit_id
       WHERE u.churchapps_user_id = $1 AND NOT u.disabled ORDER BY ra.granted_at`, [login.id]);
    if (!rows[0]) throw new HttpError(403, "You have not been given access yet. Ask your HQ admin.");
    req.user = { id: rows[0].id, displayName: rows[0].display_name, roles: rows.map((r) => ({ role: r.role, unitId: r.unit_id, unitName: r.unit_name })) };
    req.churchApps = { token: login.token, churchId: login.churchId, email: login.email };
    next();
  };
}

/** What the screens may show. Only a convenience: every request is still checked. */
export const abilities = (user: CurrentUser) => Object.entries(CAN).filter(([, roles]) => user.roles.some((r) => (roles as Role[]).includes(r.role))).map(([name]) => name);

export function requireRole(user: CurrentUser, roles: Role[]) {
  if (!user.roles.some((r) => roles.includes(r.role))) throw new HttpError(403, "You are not allowed to do this.");
}

export const mayIn = async (pool: pg.Pool, user: CurrentUser, branchId: string, roles: Role[]): Promise<boolean> =>
  (await pool.query("SELECT $1::uuid IN (SELECT allowed_units($2, $3)) AS may", [branchId, user.id, roles])).rows[0].may;

/** 404 for a branch the user cannot see at all, 403 for one they can see but not use this way. */
export async function requireBranch(pool: pg.Pool, user: CurrentUser, branchId: string, roles: Role[]): Promise<{ active: boolean; church: string | null }> {
  const { rows } = await pool.query("SELECT active, churchapps_church_id AS church FROM units WHERE id = $1 AND level = 'BRANCH' AND id IN (SELECT allowed_units($2, $3))", [branchId, user.id, CAN.readUnits]);
  if (!rows[0]) throw new HttpError(404, "Not found.");
  if (!(await mayIn(pool, user, branchId, roles))) throw new HttpError(403, "You are not allowed to do this.");
  return rows[0];
}
export async function requireOpenBranch(...args: Parameters<typeof requireBranch>) {
  const unit = await requireBranch(...args);
  if (!unit.active) throw new HttpError(409, "This branch is closed.");
  return unit;
}

/** The same for any level: HQ, a country, a region or a branch. */
export async function requireOpenUnit(pool: pg.Pool, user: CurrentUser, unitId: string, roles: Role[]): Promise<{ level: string; name: string }> {
  const { rows } = await pool.query("SELECT active, level, name FROM units WHERE id = $1 AND id IN (SELECT allowed_units($2, $3))", [unitId, user.id, CAN.readUnits]);
  if (!rows[0]) throw new HttpError(404, "Not found.");
  if (!(await mayIn(pool, user, unitId, roles))) throw new HttpError(403, "You are not allowed to do this.");
  if (!rows[0].active) throw new HttpError(409, "This branch is closed.");
  return rows[0];
}
