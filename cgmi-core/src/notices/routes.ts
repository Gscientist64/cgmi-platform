import express, { type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, requireOpenUnit } from "../access.ts";
import { transaction } from "../db.ts";
import { EMAIL_WORDING, PUSH_WORDING } from "../members/wording.ts";
import { PHONE_TOKEN } from "./firebase.ts";
import { audience } from "./notify.ts";
import type { NoticeSetup } from "./provider.ts";
import { knownPushService } from "./push.ts";

const DEVICES_EACH = 5;
const key = (bytes: number) => z.string().regex(/^[\w-]+$/).refine((v) => Buffer.from(v, "base64url").length === bytes);
const device = z.strictObject({ endpoint: z.string().max(1000).refine(knownPushService), p256dh: key(65), auth: key(16) });
const phone = z.strictObject({ phoneToken: z.string().regex(PHONE_TOKEN) });

export function noticeRoutes(pool: pg.Pool, setup: NoticeSetup): Router {
  const router = express.Router();

  router.get("/notices", async (req, res) => {
    const { rows } = await pool.query(`SELECT n.id, n.title, n.body, n.link, n.created_at AS "createdAt", un.name AS "unitName", r.read_at IS NOT NULL AS read
      FROM notice_readers r JOIN notices n ON n.id = r.notice_id JOIN units un ON un.id = n.unit_id WHERE r.user_id = $1 ORDER BY n.created_at DESC, n.id LIMIT 50`, [req.user.id]);
    res.json(rows);
  });
  router.get("/notices/unread", async (req, res) => { res.json({ unread: Number((await pool.query("SELECT count(*) AS n FROM notice_readers WHERE user_id = $1 AND read_at IS NULL", [req.user.id])).rows[0].n) }); });
  router.post("/notices/read", async (req, res) => { await pool.query("UPDATE notice_readers SET read_at = now() WHERE user_id = $1 AND read_at IS NULL", [req.user.id]); res.json({ unread: 0 }); });

  /** Shown before something is published with a notice. */
  router.get("/units/:unitId/notice-audience", async (req, res) => {
    const unitId = z.uuid().parse(req.params.unitId);
    await requireOpenUnit(pool, req.user, unitId, CAN.publish);
    const { people, email, push } = await audience(pool, unitId, req.user.id);
    res.json({ people, email, push, costKobo: 0, pretend: { email: !setup.email.live, push: !setup.push.live } });
  });

  // Everyone's own settings. The email address is always the one they sign in with, so nobody can send our mail to a stranger.
  router.get("/notice-settings", async (req, res) => {
    const email = (await pool.query("SELECT wanted, email FROM email_settings WHERE user_id = $1", [req.user.id])).rows[0];
    const devices = Number((await pool.query("SELECT count(*) AS n FROM push_devices WHERE user_id = $1 AND removed_at IS NULL", [req.user.id])).rows[0].n);
    res.json({ email: { wanted: !!email?.wanted, address: email?.email ?? req.churchApps.email, live: setup.email.live, wording: EMAIL_WORDING }, push: { devices, live: setup.push.live, android: !!setup.android?.live, publicKey: setup.push.publicKey, wording: PUSH_WORDING } });
  });
  router.post("/notice-settings/email", async (req, res) => {
    const { wanted } = z.strictObject({ wanted: z.boolean() }).parse(req.body), address = z.email().max(254).safeParse(req.churchApps.email);
    if (wanted && !address.success) throw new HttpError(409, "Your sign-in has no email address we can use.");
    await pool.query("INSERT INTO email_settings (user_id, wanted, email, consent_wording) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id) DO UPDATE SET wanted = $2, email = $3, consent_wording = $4, changed_at = now()", [req.user.id, wanted, wanted ? address.data : null, wanted ? EMAIL_WORDING : null]);
    res.json({ wanted });
  });
  router.post("/notice-settings/devices", async (req, res) => {
    const b = z.union([device, phone]).parse(req.body), d = "phoneToken" in b ? { endpoint: b.phoneToken, p256dh: null, auth: null, kind: "ANDROID" } : { ...b, kind: "WEB" };
    if (d.kind === "ANDROID" && !setup.android) throw new HttpError(409, "Pop-ups in the Android app are not set up on this server.");
    await transaction(pool, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('push-' || $1, 5))", [req.user.id]);
      // A shared phone belongs to whoever turned it on last. The five newest stay.
      await db.query("UPDATE push_devices SET endpoint = NULL, p256dh = NULL, auth = NULL, removed_at = now() WHERE endpoint = $1 OR id IN (SELECT id FROM push_devices WHERE user_id = $2 AND removed_at IS NULL AND endpoint <> $1 ORDER BY added_at DESC OFFSET $3)", [d.endpoint, req.user.id, DEVICES_EACH - 1]);
      await db.query("INSERT INTO push_devices (user_id, endpoint, p256dh, auth, consent_wording, kind) VALUES ($1,$2,$3,$4,$5,$6)", [req.user.id, d.endpoint, d.p256dh, d.auth, PUSH_WORDING, d.kind]);
    });
    res.status(201).json({ ok: true });
  });
  router.post("/notice-settings/devices/remove", async (req, res) => {
    const { endpoint } = z.strictObject({ endpoint: z.string().max(1000) }).parse(req.body);
    await pool.query("UPDATE push_devices SET endpoint = NULL, p256dh = NULL, auth = NULL, removed_at = now() WHERE user_id = $1 AND endpoint = $2", [req.user.id, endpoint]);
    res.json({ ok: true });
  });
  return router;
}
