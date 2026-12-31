import { createHash, randomBytes } from "node:crypto";
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { SignJWT } from "jose";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, mayIn, requireOpenBranch, type Role } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { normalPhone } from "../members/check.ts";
import { notify } from "../notices/notify.ts";
import { easyPin, hashPin, pinMatches, startingPin } from "./pin.ts";

/** They see many branches, so a PIN is not enough: email and password only. */
const BY_EMAIL = ["HQ_ADMIN", "REGIONAL_OVERSEER"], APPOINTED_BY_HQ = ["BRANCH_PASTOR", "BRANCH_ADMIN"];
const COOKIE = "cgmi_phone", REMEMBER_DAYS = 180, TRIES = 5, START_DAYS = 7;
/** Members see only their own things. Everyone with a job in the church needs the longer PIN. */
export const digitsFor = (roles: string[]) => (roles.some((r) => r !== "MEMBER") ? 6 : 4);

const pin = z.string().regex(/^(\d{4}|\d{6})$/);
const signIn = z.strictObject({ phone: z.string().trim().min(1).max(30).optional(), pin, newPin: pin.optional(), remember: z.boolean().default(true) });
const WRONG = "The phone number or PIN is not right.", WRONG_PIN = "That PIN is not right.";

/** For the few addresses that work without signing in: so many requests a minute from one place. */
export function limitPerMinute(most: number) {
  let minute = 0, seen = new Map<string, number>();
  return (req: Request, _res: Response, next: NextFunction) => {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== minute) { minute = now; seen = new Map(); }
    // Only our own web server can reach this service, and it writes this header itself.
    const from = String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim() || req.socket.remoteAddress || "", count = (seen.get(from) ?? 0) + 1;
    seen.set(from, count);
    if (count > most) throw new HttpError(429, "Too many tries. Please wait a minute.");
    next();
  };
}

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const cookieOf = (req: Request) => /(?:^|;\s*)cgmi_phone=([\w-]{43})(?:;|$)/.exec(req.headers.cookie ?? "")?.[1] ?? null;
const setCookie = (res: Response, value: string, days: number) => { res.append("Set-Cookie", `${COOKIE}=${value}; Max-Age=${days * 86_400}; Path=/cgmi-api/signin; HttpOnly; Secure; SameSite=Strict`); };
const rolesOf = async (db: Pick<pg.ClientBase, "query">, userId: string): Promise<{ role: Role; unitId: string }[]> =>
  (await db.query(`SELECT ra.role, ra.unit_id AS "unitId" FROM role_assignments ra JOIN users u ON u.id = ra.user_id WHERE ra.user_id = $1 AND ra.revoked_at IS NULL AND NOT u.disabled`, [userId])).rows;
const wait = (until: Date) => { const m = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60_000)); return m < 60 ? `${m} minute${m === 1 ? "" : "s"}` : `${Math.ceil(m / 60)} hour${m <= 60 ? "" : "s"}`; };

/** A number belongs to one person. When its last owner has left the church it may be used again. */
export async function freePhone(db: pg.ClientBase, phone: string, userId: string | null) {
  await db.query("UPDATE pin_sign_ins p SET phone = NULL WHERE phone = $1 AND user_id IS DISTINCT FROM $2 AND NOT EXISTS (SELECT 1 FROM role_assignments ra JOIN users u ON u.id = ra.user_id WHERE ra.user_id = p.user_id AND ra.revoked_at IS NULL AND NOT u.disabled)", [phone, userId]);
  if ((await db.query("SELECT 1 FROM pin_sign_ins WHERE phone = $1 AND user_id IS DISTINCT FROM $2", [phone, userId])).rowCount) throw new HttpError(409, "Someone else already signs in with this number.");
}

/** Works before anyone has signed in. */
export function signInRoutes(pool: pg.Pool, jwtSecret: string): Router {
  const router = express.Router(), key = new TextEncoder().encode(jwtSecret);
  router.use("/signin", limitPerMinute(60), express.json({ limit: "2kb" }));

  const remembered = async (token: string | null) => (token ? (await pool.query(`SELECT r.id, r.user_id AS "userId", u.display_name AS name, p.digits FROM remembered_phones r JOIN pin_sign_ins p ON p.user_id = r.user_id JOIN users u ON u.id = r.user_id
    WHERE r.token_hash = $1 AND r.forgotten_at IS NULL AND r.used_at > now() - make_interval(days => $2) AND NOT u.disabled`, [hashToken(token), REMEMBER_DAYS])).rows[0] : undefined);
  const forget = (token: string | null) => token && pool.query("UPDATE remembered_phones SET forgotten_at = now() WHERE token_hash = $1 AND forgotten_at IS NULL", [hashToken(token)]);

  /** Counts the try before looking at the PIN, so that many at once cannot slip past the limit. 5 wrong: wait 15 minutes, then 1 hour, then a day each time. */
  const countTry = async (table: "pin_sign_ins" | "remembered_phones", column: "user_id" | "id", rowId: string) => {
    const row = (await pool.query(`UPDATE ${table} SET tries = tries + 1, locked_until = CASE WHEN (tries + 1) % ${TRIES} = 0 THEN now() + CASE (tries + 1) / ${TRIES} WHEN 1 THEN interval '15 minutes' WHEN 2 THEN interval '1 hour' ELSE interval '1 day' END ELSE locked_until END
      WHERE ${column} = $1 AND (locked_until IS NULL OR locked_until <= now()) RETURNING tries`, [rowId])).rows[0];
    if (row) return row.tries as number;
    throw new HttpError(429, `Too many wrong tries. Wait ${wait((await pool.query(`SELECT coalesce(locked_until, now()) AS until FROM ${table} WHERE ${column} = $1`, [rowId])).rows[0].until)}, or ask your church for a new PIN.`);
  };

  /** Who this phone belongs to: only a first name, and how many digits to ask for. */
  router.get("/signin", async (req, res) => {
    const known = await remembered(cookieOf(req));
    res.json(known ? { name: known.name.split(" ")[0], digits: known.digits } : { name: null });
  });
  router.post("/signin/forget", async (req, res) => { await forget(cookieOf(req)); setCookie(res, "", 0); res.json({ ok: true }); });

  router.post("/signin", async (req, res) => {
    const b = signIn.parse(req.body), known = b.phone ? undefined : await remembered(cookieOf(req));
    if (!b.phone && !known) throw new HttpError(401, "This phone is not remembered any more. Enter your phone number as well.");
    const wrong = known ? WRONG_PIN : WRONG, phone = b.phone ? normalPhone(b.phone) : null;
    const userId: string | undefined = known?.userId ?? (phone ? (await pool.query("SELECT user_id FROM pin_sign_ins WHERE phone = $1", [phone])).rows[0]?.user_id : undefined);
    if (!userId) { await pinMatches(jwtSecret, b.pin, null); throw new HttpError(401, wrong); }
    const table = known ? "remembered_phones" as const : "pin_sign_ins" as const, column = known ? "id" as const : "user_id" as const, rowId: string = known?.id ?? userId;
    const tries = await countTry(table, column, rowId);
    const row = (await pool.query(`SELECT p.phone, p.pin_hash, p.digits, p.start_until, p.start_until < now() AS late, u.churchapps_user_id AS account, u.display_name AS name FROM pin_sign_ins p JOIN users u ON u.id = p.user_id WHERE p.user_id = $1`, [userId])).rows[0];
    if (!(await pinMatches(jwtSecret, b.pin, row.pin_hash))) {
      if (tries % TRIES === 0) await transaction(pool, (db) => audit(db, { actorId: null, action: "pin.locked", entity: "user", entityId: userId, after: { tries, rememberedPhone: !!known } }));
      throw new HttpError(401, wrong);
    }

    // The PIN is right, so nothing below counts as a wrong try, and we can say plainly what stands in the way.
    await pool.query(`UPDATE ${table} SET tries = 0, locked_until = NULL WHERE ${column} = $1`, [rowId]);
    const roles = (await rolesOf(pool, userId)).map((r) => r.role);
    if (!roles.length) throw new HttpError(403, "You have no access at the moment. Ask your church admin.");
    if (roles.some((r) => BY_EMAIL.includes(r))) throw new HttpError(403, "Headquarters signs in with email and password.");
    const digits = digitsFor(roles);
    if (row.digits !== digits) throw new HttpError(403, `Your role in the church has changed, so you need a new PIN of ${digits} digits. Ask your church for one.`);
    if (row.late) throw new HttpError(403, "This starting PIN is too old. Ask your church for a new one.");
    if (row.start_until && !b.newPin) { res.json({ choose: true, digits }); return; }
    if (b.newPin && (b.newPin.length !== digits || b.newPin === b.pin)) throw new HttpError(400, `Choose a new PIN of ${digits} digits.`);
    if (b.newPin && easyPin(b.newPin, row.phone)) throw new HttpError(400, "That PIN is too easy to guess. Choose another one.");

    const newHash = b.newPin ? await hashPin(jwtSecret, b.newPin) : null, token = !known && b.remember ? randomBytes(32).toString("base64url") : null;
    await transaction(pool, async (db) => {
      // Only if nobody reset the PIN in the meantime.
      const same = await db.query("UPDATE pin_sign_ins SET pin_hash = coalesce($3, pin_hash), start_until = NULL, changed_at = CASE WHEN $3::text IS NULL THEN changed_at ELSE now() END WHERE user_id = $1 AND pin_hash = $2", [userId, row.pin_hash, newHash]);
      if (!same.rowCount) throw new HttpError(401, wrong);
      if (known) await db.query("UPDATE remembered_phones SET used_at = now() WHERE id = $1", [rowId]);
      if (newHash) {
        await db.query("UPDATE remembered_phones SET forgotten_at = now() WHERE user_id = $1 AND forgotten_at IS NULL AND id IS DISTINCT FROM $2", [userId, known?.id ?? null]);
        await audit(db, { actorId: userId, action: "pin.changed", entity: "user", entityId: userId });
      }
      if (token) await db.query("INSERT INTO remembered_phones (user_id, token_hash) VALUES ($1,$2)", [userId, hashToken(token)]);
    });
    if (token) { await forget(cookieOf(req)); setCookie(res, token, REMEMBER_DAYS); }
    // With one branch there is nothing to choose, so the app can open it at once.
    const churches = (await pool.query("SELECT DISTINCT churchapps_church_id AS id FROM units WHERE id IN (SELECT unit_id FROM role_assignments WHERE user_id = $1 AND revoked_at IS NULL) AND churchapps_church_id IS NOT NULL LIMIT 2", [userId])).rows;
    // ChurchApps takes this in exchange for its own sign-in, and checks the account itself. It is of no use after five minutes.
    res.json({ name: row.name, churchId: churches.length === 1 ? churches[0].id : null, pass: await new SignJWT({ id: row.account }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("5m").sign(key) });
  });
  return router;
}

/** Giving someone in the team a starting PIN, or a new one. Whoever does it must be allowed to give every role the person holds, or a reset would be a way into someone else's work. */
export function pinRoutes(pool: pg.Pool, jwtSecret: string): Router {
  const router = express.Router();
  router.post("/branches/:branchId/team/:id/pin", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId), assignment = z.uuid().parse(req.params.id), b = z.strictObject({ phone: z.string().trim().max(30).nullable() }).parse(req.body);
    await requireOpenBranch(pool, req.user, branchId, CAN.manageTeam);
    const userId: string | undefined = (await pool.query("SELECT ra.user_id FROM role_assignments ra JOIN users u ON u.id = ra.user_id WHERE ra.id = $1 AND ra.unit_id = $2 AND ra.revoked_at IS NULL AND NOT u.disabled", [assignment, branchId])).rows[0]?.user_id;
    if (!userId) throw new HttpError(404, "Not found.");
    if (userId === req.user.id) throw new HttpError(403, "Someone else must give you a new PIN. You can change your own on the sign-in page.");
    const roles = await rolesOf(pool, userId);
    // Also those who once worked for headquarters: their ChurchApps account may still reach further than this branch.
    if ((await pool.query("SELECT 1 FROM role_assignments WHERE user_id = $1 AND role = ANY($2)", [userId, BY_EMAIL])).rowCount) throw new HttpError(403, "This person signs in with email and password, because of their work for headquarters.");
    for (const r of roles) if (!(await mayIn(pool, req.user, r.unitId, APPOINTED_BY_HQ.includes(r.role) ? ["HQ_ADMIN"] : CAN.manageTeam))) throw new HttpError(403, "Only HQ can give this person a PIN.");
    const typed = b.phone ? normalPhone(b.phone) : null;
    if (b.phone && !typed) throw new HttpError(400, "This is not a valid phone number. Example: 08031234567.");
    const phone: string | null = typed ?? (await pool.query("SELECT phone FROM pin_sign_ins WHERE user_id = $1", [userId])).rows[0]?.phone ?? null;
    if (!phone) throw new HttpError(400, "Enter their phone number.");
    const digits = digitsFor(roles.map((r) => r.role)), startPin = startingPin(digits, phone), hash = await hashPin(jwtSecret, startPin);
    await transaction(pool, async (db) => {
      await freePhone(db, phone, userId);
      const before = (await db.query("SELECT right(phone, 4) AS phone FROM pin_sign_ins WHERE user_id = $1 FOR UPDATE", [userId])).rows[0];
      await db.query(`INSERT INTO pin_sign_ins (user_id, phone, pin_hash, digits, start_until) VALUES ($1,$2,$3,$4, now() + make_interval(days => $5))
        ON CONFLICT (user_id) DO UPDATE SET phone = $2, pin_hash = $3, digits = $4, start_until = now() + make_interval(days => $5), tries = 0, locked_until = NULL, changed_at = now()`, [userId, phone, hash, digits, START_DAYS]);
      await db.query("UPDATE remembered_phones SET forgotten_at = now() WHERE user_id = $1 AND forgotten_at IS NULL", [userId]);
      await audit(db, { actorId: req.user.id, action: "pin.given", entity: "user", entityId: userId, branchId, before: before && { phoneEnds: before.phone }, after: { phoneEnds: phone.slice(-4) } });
      await notify(db, { unitId: branchId, userIds: [userId], title: "A new starting PIN was made for you", body: "If you did not ask for one, tell your church at once.", link: "cgmi", by: req.user.id });
    });
    res.status(201).json({ startPin, digits, phone, days: START_DAYS });
  });
  return router;
}
