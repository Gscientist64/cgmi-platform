import express, { type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { isUnder18, normalPhone } from "../members/check.ts";
import { type CaPerson, isoDay, openInChurchApps } from "../members/churchapps.ts";
import { JOIN_VERSION, JOIN_WORDING, WORDING } from "../members/wording.ts";
import { notify } from "../notices/notify.ts";
import { finder } from "../places/routes.ts";
import { easyPin, hashPin } from "../signin/pin.ts";
import { freePhone, limitPerMinute } from "../signin/routes.ts";

const id = z.uuid(), MOST_WAITING = 300;
const text = (max: number) => z.string().trim().min(1).max(max);
const newRequest = z.strictObject({ id, branchId: id, firstName: text(60), lastName: text(60), phone: text(30), note: z.string().trim().max(300), pin: z.string().regex(/^\d{4}$/), agree: z.literal(true), sms: z.boolean(), whatsapp: z.boolean(), wordingVersion: z.literal(JOIN_VERSION) });

/** For people without an account. Nothing here shows a member, or whether a phone number is known. */
export function publicRoutes(pool: pg.Pool, jwtSecret: string): Router {
  const router = express.Router();
  router.use("/public", limitPerMinute(120), express.json({ limit: "20kb" }));

  router.get("/public/branch-finder", finder(pool));
  /** Every open branch, by name, so that people can choose one. */
  router.get("/public/branches", async (_req, res) => {
    res.json((await pool.query("SELECT b.id, b.name, a.name AS area, EXISTS (SELECT 1 FROM role_assignments ra JOIN users p ON p.id = ra.user_id WHERE ra.unit_id = b.id AND ra.role = 'BRANCH_PASTOR' AND ra.revoked_at IS NULL AND NOT p.disabled) AS pastor FROM units b JOIN units a ON a.id = b.parent_id WHERE b.level = 'BRANCH' AND b.active AND b.churchapps_church_id IS NOT NULL ORDER BY b.name")).rows);
  });
  router.get("/public/join-wording", (_req, res) => { res.json({ version: JOIN_VERSION, agree: JOIN_WORDING, sms: WORDING.SMS, whatsapp: WORDING.WHATSAPP }); });

  router.post("/public/join", limitPerMinute(10), async (req, res) => {
    const b = newRequest.parse(req.body), phone = normalPhone(b.phone);
    if (!phone) throw new HttpError(400, "Please check the phone number.");
    if (easyPin(b.pin, phone)) throw new HttpError(400, "That PIN is too easy to guess. Choose another one.");
    const branch = (await pool.query("SELECT name, (SELECT count(*)::int FROM join_requests WHERE branch_id = units.id AND status = 'WAITING') AS waiting FROM units WHERE id = $1 AND level = 'BRANCH' AND active AND churchapps_church_id IS NOT NULL", [b.branchId])).rows[0];
    if (!branch) throw new HttpError(404, "This branch is not open for requests.");
    if (branch.waiting >= MOST_WAITING) throw new HttpError(503, "This branch has too many requests waiting. Please try again in a few days, or visit the branch.");
    const pinHash = await hashPin(jwtSecret, b.pin);
    await transaction(pool, async (db) => {
      const added = await db.query("INSERT INTO join_requests (id, branch_id, first_name, last_name, phone, note, pin_hash, sms, whatsapp, wording_version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING", [b.id, b.branchId, b.firstName, b.lastName, phone, b.note, pinHash, b.sms, b.whatsapp, JOIN_VERSION]);
      if (added.rowCount) await notify(db, { unitId: b.branchId, roles: ["BRANCH_ADMIN", "BRANCH_PASTOR"], title: "Someone asks to join your branch", body: "Open the app to see who, and decide.", link: "cgmi/joining", by: null });
    });
    res.status(202).json({ ok: true });
  });
  router.get("/public/join/:id", async (req, res) => {
    const row = (await pool.query("SELECT j.status, u.name AS branch FROM join_requests j JOIN units u ON u.id = j.branch_id WHERE j.id = $1", [id.parse(req.params.id)])).rows[0];
    if (!row) throw new HttpError(404, "Not found.");
    res.json(row);
  });
  router.post("/public/join/:id/withdraw", async (req, res) => {
    const done = await pool.query("UPDATE join_requests SET status = 'WITHDRAWN', first_name = NULL, last_name = NULL, phone = NULL, note = NULL, pin_hash = NULL WHERE id = $1 AND status = 'WAITING'", [id.parse(req.params.id)]);
    if (!done.rowCount) throw new HttpError(409, "The branch has already answered this request.");
    res.json({ ok: true });
  });
  return router;
}

const phonesOf = (p: CaPerson) => [p.contactInfo?.mobilePhone, p.contactInfo?.homePhone, p.contactInfo?.workPhone].flatMap((x) => (x ? [normalPhone(x)] : []));
const isChild = (p: CaPerson) => { const birth = isoDay(p.birthDate); return p.householdRole === "Child" || (!!birth && isUnder18(birth)); };

/** For the branch's leaders. */
export function joinRoutes(pool: pg.Pool, churchAppsUrl: string): Router {
  const router = express.Router();
  router.get("/branches/:branchId/join-requests", async (req, res) => {
    const { branchId, ca } = await openInChurchApps(pool, req, churchAppsUrl, CAN.manageMembers);
    const { rows } = await pool.query(`SELECT id, first_name || ' ' || last_name AS name, phone, note, asked_at AS "askedAt" FROM join_requests WHERE branch_id = $1 AND status = 'WAITING' ORDER BY asked_at LIMIT 100`, [branchId]);
    const people = rows.length ? await ca.people() : [];
    // Someone already in the branch's records should not be written down twice.
    res.json(rows.map((r) => ({ ...r, matches: people.filter((p) => phonesOf(p).includes(r.phone)).map((p) => ({ id: p.id, name: p.name?.display ?? "" })) })));
  });

  /** Makes the member record, their sign-in and their role. If ChurchApps fails halfway, pressing again carries on: every step looks for what an earlier try left. */
  router.post("/branches/:branchId/join-requests/:id/decide", async (req, res) => {
    const { branchId, ca } = await openInChurchApps(pool, req, churchAppsUrl, CAN.manageMembers), requestId = id.parse(req.params.id);
    const b = z.strictObject({ approve: z.boolean(), personId: z.string().min(1).max(64).nullable() }).parse(req.body);
    await transaction(pool, async (db) => {
      const r = (await db.query("SELECT first_name AS first, last_name AS last, phone, pin_hash, sms, whatsapp, wording_version, status, (asked_at AT TIME ZONE 'Africa/Lagos')::date::text AS asked FROM join_requests WHERE id = $1 AND branch_id = $2 FOR UPDATE", [requestId, branchId])).rows[0];
      if (!r) throw new HttpError(404, "Not found.");
      if (r.status !== "WAITING") throw new HttpError(409, "This request has already been answered.");
      const close = (status: string) => db.query("UPDATE join_requests SET status = $2, decided_by = $3, decided_at = now(), first_name = NULL, last_name = NULL, phone = NULL, note = NULL, pin_hash = NULL WHERE id = $1", [requestId, status, req.user.id]);
      if (!b.approve) {
        await close("DECLINED");
        await audit(db, { actorId: req.user.id, action: "joining.declined", entity: "join_request", entityId: requestId, branchId });
        return;
      }
      await freePhone(db, r.phone, null);
      // ChurchApps needs an address for every account. This one can receive nothing and belongs to nobody. An address the person already has is never used: that could open someone else's account.
      const email = `join-${requestId}@no-email.invalid`, name = r.first + " " + r.last, importKey = "join:" + requestId, people = await ca.people();
      let person = people.find((p) => (b.personId ? p.id === b.personId : p.importKey === importKey));
      if (b.personId && !person) throw new HttpError(404, "Not found.");
      if (person && isChild(person)) throw new HttpError(409, "The member record says this is a child. Speak to the parent or guardian first.");
      const tied = person && (await ca.signInOf(person.id))?.email;
      if (tied && tied !== email) throw new HttpError(409, "This member can already sign in. Give them a starting PIN in Team and roles, then decline this request.");
      person ??= (await ca.addPerson({ name: { first: r.first, last: r.last }, contactInfo: { mobilePhone: r.phone }, membershipStatus: "Member", importKey }))[0];
      const account = await ca.account(email, r.first, r.last), role = (await ca.roles(req.churchApps.churchId)).find((x) => x.name === "All Members");
      if (!person?.id || !role) throw new HttpError(502, "ChurchApps could not finish this. Please try again.");
      await ca.linkPerson(account.id, person.id);
      if (!(await ca.roleMembers(role.id)).some((m) => m.userId === account.id)) await ca.addToRole(role.id, account.id);

      const userId = (await db.query("INSERT INTO users (churchapps_user_id, display_name) VALUES ($1,$2) RETURNING id", [account.id, name])).rows[0].id;
      const given = (await db.query(`INSERT INTO role_assignments (user_id, unit_id, role, granted_by) VALUES ($1,$2,'MEMBER',$3) RETURNING id, user_id AS "userId", unit_id AS "unitId", role`, [userId, branchId, req.user.id])).rows[0];
      await db.query("INSERT INTO pin_sign_ins (user_id, phone, pin_hash, digits) VALUES ($1,$2,$3,4)", [userId, r.phone, r.pin_hash]);
      for (const [kind, granted] of [["STORAGE", true], ["SMS", r.sms], ["WHATSAPP", r.whatsapp]] as const)
        await db.query("INSERT INTO consents (branch_id, churchapps_person_id, kind, granted, wording_version, obtained_on, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)", [branchId, person.id, kind, granted, r.wording_version, r.asked, req.user.id]);
      await close("APPROVED");
      await audit(db, { actorId: req.user.id, action: "joining.approved", entity: "join_request", entityId: requestId, branchId, after: { churchappsPersonId: person.id } });
      await audit(db, { actorId: req.user.id, action: "role.granted", entity: "role_assignment", entityId: given.id, branchId, after: given });
      await notify(db, { unitId: branchId, userIds: [userId], title: "Welcome to your branch", body: "Your request was approved. Here you will find news, sermons, prayer and more.", link: "cgmi", by: req.user.id });
    });
    res.json({ ok: true });
  });
  return router;
}
