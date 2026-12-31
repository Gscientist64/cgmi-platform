import express, { type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, requireBranch, requireOpenBranch } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { normalPhone } from "../members/check.ts";
import { openInChurchApps } from "../members/churchapps.ts";
import { countParts, render, tidy } from "./parts.ts";
import { phonebookPeople } from "../phonebooks/routes.ts";
import type { Channel, SmsSetup } from "./provider.ts";
import { type Audience, findRecipients } from "./recipients.ts";
import { sendingHours } from "./sender.ts";
import { fields, fill } from "./whatsapp.ts";

const MAX_PARTS = 4;
const EXPIRES_MINUTES = 15;
const TODAY = "(now() AT TIME ZONE 'Africa/Lagos')::date";
const body = z.string().trim().min(1).max(600);
const channel = z.enum(["SMS", "WHATSAPP"]).default("SMS");
const preview = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("BULK"), to: z.enum(["EVERYONE", "FIRST_TIMERS"]), channel, body }),
  z.strictObject({ kind: z.literal("BULK_GROUP"), groupId: z.string().min(1).max(64), channel, body }),
  z.strictObject({ kind: z.literal("BULK_PHONEBOOK"), phonebookId: z.uuid(), channel, body }),
  z.strictObject({ kind: z.literal("BIRTHDAY"), body }), z.strictObject({ kind: z.literal("WELCOME"), body })
]);
const MESSAGE = `m.id, m.kind, m.audience, m.body, m.status, m.people, m.parts, m.estimated_kobo::int AS "estimatedKobo", m.provider NOT LIKE 'console%' AS live, CASE WHEN m.provider LIKE '%whatsapp' THEN 'WHATSAPP' ELSE 'SMS' END AS channel, m.confirmed_at AS "confirmedAt", (SELECT display_name FROM users WHERE id = m.confirmed_by) AS "sentBy",
  (SELECT coalesce(jsonb_object_agg(status, n), '{}') FROM (SELECT status, count(*) AS n FROM message_recipients WHERE message_id = m.id GROUP BY status) x) AS counts, (SELECT sum(cost_kobo)::int FROM message_recipients WHERE message_id = m.id) AS "costKobo"`;

/** Audit entries hold counts and costs, never phones. */
export function messageRoutes(pool: pg.Pool, churchAppsUrl: string, sms: SmsSetup): Router {
  const router = express.Router();
  const readPhone = (v: string) => { const p = normalPhone(v); if (!p) throw new HttpError(400, "Please check the phone number."); return p; };
  const contactOf = async (branchId: string): Promise<string | null> => (await pool.query("SELECT contact_phone FROM sms_settings WHERE branch_id = $1", [branchId])).rows[0]?.contact_phone ?? null;
  const channelOf = (name: "SMS" | "WHATSAPP"): Channel => (name === "WHATSAPP" ? sms.whatsapp : sms);
  const messages = async (branchId: string, id: string | null) => (await pool.query(`SELECT ${MESSAGE} FROM messages m WHERE m.branch_id = $1 AND ($2::uuid IS NULL OR m.id = $2) AND m.status NOT IN ('DRAFT','EXPIRED') ORDER BY m.confirmed_at DESC LIMIT 30`, [branchId, id])).rows;

  router.get("/branches/:branchId/messages", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireBranch(pool, req.user, branchId, CAN.sendMessages);
    res.json({ live: sms.provider.live, testOnly: !!sms.testNumbers, whatsapp: { live: sms.whatsapp.provider.live, testOnly: !!sms.whatsapp.testNumbers }, contactPhone: await contactOf(branchId), dailyLimitKobo: sms.dailyLimitKobo, items: await messages(branchId, null) });
  });

  router.post("/branches/:branchId/sms-settings", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireOpenBranch(pool, req.user, branchId, CAN.sendMessages);
    const phone = readPhone(z.strictObject({ contactPhone: z.string().max(30) }).parse(req.body).contactPhone);
    await transaction(pool, async (db) => {
      await db.query("INSERT INTO sms_settings (branch_id, contact_phone, updated_by) VALUES ($1,$2,$3) ON CONFLICT (branch_id) DO UPDATE SET contact_phone = $2, updated_by = $3, updated_at = now()", [branchId, phone, req.user.id]);
      await audit(db, { actorId: req.user.id, action: "sms.contact_changed", entity: "branch", entityId: branchId, branchId });
    });
    res.json({ contactPhone: phone });
  });

  router.post("/branches/:branchId/opt-outs", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId);
    await requireOpenBranch(pool, req.user, branchId, CAN.sendMessages);
    const phone = readPhone(z.strictObject({ phone: z.string().max(30) }).parse(req.body).phone);
    await transaction(pool, async (db) => {
      const { id } = (await db.query("INSERT INTO opt_outs (branch_id, phone, recorded_by) VALUES ($1,$2,$3) RETURNING id", [branchId, phone, req.user.id])).rows[0];
      await audit(db, { actorId: req.user.id, action: "sms.opt_out", entity: "opt_out", entityId: id, branchId });
    });
    res.status(201).json({ ok: true });
  });

  router.get("/branches/:branchId/message-groups", async (req, res) => {
    const { ca } = await openInChurchApps(pool, req, churchAppsUrl, CAN.sendMessages);
    res.json((await ca.groups()).map((g) => ({ id: g.id, name: g.name ?? "" })).sort((a, b) => a.name.localeCompare(b.name)));
  });

  router.get("/branches/:branchId/message-suggestions", async (req, res) => {
    const { branchId, ca } = await openInChurchApps(pool, req, churchAppsUrl, CAN.sendMessages);
    const names = async (kind: "BIRTHDAY" | "WELCOME") => (await findRecipients(pool, ca, branchId, { kind }, sms.testNumbers)).ready.map((r) => r.name);
    res.json({ birthdays: await names("BIRTHDAY"), welcome: await names("WELCOME") });
  });

  // Fixes the list and the price. Nothing is sent.
  router.post("/branches/:branchId/messages/preview", async (req, res) => {
    const { branchId, ca } = await openInChurchApps(pool, req, churchAppsUrl, CAN.sendMessages);
    const b = preview.parse(req.body), contact = await contactOf(branchId);
    if (!contact) throw new HttpError(409, "First enter the phone number people can call to stop messages.");
    const via = "channel" in b ? b.channel : "SMS", by = channelOf(via);
    let audience: Audience, label: string;
    if (b.kind === "BULK_GROUP") {
      const group = (await ca.groups()).find((g) => g.id === b.groupId);
      if (!group) throw new HttpError(404, "Not found.");
      audience = { kind: "BULK", to: "GROUP", groupId: b.groupId }; label = group.name ?? "";
    } else if (b.kind === "BULK_PHONEBOOK") { audience = { kind: "BULK", to: "PHONEBOOK", phonebookId: b.phonebookId }; label = (await phonebookPeople(pool, branchId, b.phonebookId)).name; } else { audience = b; label = b.kind === "BULK" ? b.to : b.kind; }
    const { ready, leftOut } = await findRecipients(pool, ca, branchId, audience, by.testNumbers, undefined, via), text = tidy(b.body);
    const branch = (await pool.query("SELECT name FROM units WHERE id = $1", [branchId])).rows[0].name as string;
    // WhatsApp charges by the person, SMS by its length.
    const write = (firstName: string) => (via === "WHATSAPP" ? fill(fields(text, firstName, branch, contact)) : render(text, firstName, contact)), size = (firstName: string) => (via === "WHATSAPP" ? { parts: 1, unicode: false } : countParts(write(firstName)));
    const sized = ready.map((r) => ({ ...r, ...size(r.firstName) }));
    if (sized.some((r) => r.parts > MAX_PARTS)) throw new HttpError(400, "This message is too long. Please shorten it.");
    const parts = sized.reduce((n, r) => n + r.parts, 0), estimatedKobo = parts * by.priceKobo;
    const id = sized.length ? await transaction(pool, async (db) => {
      const id = (await db.query("INSERT INTO messages (branch_id, kind, audience, body, people, parts, price_kobo, estimated_kobo, left_out, provider, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id",
        [branchId, audience.kind, label, text, sized.length, parts, by.priceKobo, estimatedKobo, JSON.stringify(leftOut), by.provider.name, req.user.id])).rows[0].id as string;
      await db.query("INSERT INTO message_recipients (message_id, branch_id, churchapps_person_id, first_timer_id, first_name, phone, parts) SELECT $1, $2, * FROM unnest($3::text[], $4::uuid[], $5::text[], $6::text[], $7::int[])",
        [id, branchId, sized.map((r) => r.personId), sized.map((r) => r.firstTimerId), sized.map((r) => r.firstName), sized.map((r) => r.phone), sized.map((r) => r.parts)]);
      return id;
    }) : null;
    res.json({ id, example: sized[0] ? write(sized[0].firstName) : null, people: sized.length, parts, mostParts: Math.max(0, ...sized.map((r) => r.parts)), shortParts: sized.some((r) => r.unicode), priceKobo: by.priceKobo, estimatedKobo, leftOut, expiresMinutes: EXPIRES_MINUTES, live: by.provider.live });
  });

  router.post("/branches/:branchId/messages/:id/confirm", async (req, res) => {
    const branchId = z.uuid().parse(req.params.branchId), id = z.uuid().parse(req.params.id);
    await requireOpenBranch(pool, req.user, branchId, CAN.sendMessages);
    await transaction(pool, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 5))", ["sms-confirm:" + branchId]); // two people cannot pass the daily limit together
      const m = (await db.query(`SELECT kind, status, people, parts, estimated_kobo::int AS cost, provider, created_by AS "createdBy", created_at < now() - make_interval(mins => $3) AS late FROM messages WHERE id = $1 AND branch_id = $2 FOR UPDATE`, [id, branchId, EXPIRES_MINUTES])).rows[0];
      if (!m || (m.status === "DRAFT" && m.createdBy !== req.user.id)) throw new HttpError(404, "Not found.");
      if (m.status !== "DRAFT" && m.status !== "EXPIRED") return; // pressed twice
      const by = [sms, sms.whatsapp].find((c) => c.provider.name === m.provider);
      if (m.status === "EXPIRED" || m.late || !by) throw new HttpError(409, "This preview is too old. Check the message again.");
      if (!sendingHours(sms.now())) throw new HttpError(409, "Messages can only be sent between 8am and 8pm.");
      if (m.kind !== "BULK") {
        const again = (await db.query(`SELECT 1 FROM message_recipients r JOIN message_recipients o ON (o.churchapps_person_id = r.churchapps_person_id OR o.first_timer_id = r.first_timer_id) AND o.message_id <> r.message_id AND o.status NOT IN ('SKIPPED','FAILED')
          JOIN messages om ON om.id = o.message_id AND om.branch_id = $2 AND om.kind = $3 AND om.status NOT IN ('DRAFT','EXPIRED') AND ($3 = 'WELCOME' OR (om.confirmed_at AT TIME ZONE 'Africa/Lagos')::date = ${TODAY}) WHERE r.message_id = $1 LIMIT 1`, [id, branchId, m.kind])).rowCount;
        if (again) throw new HttpError(409, "Some of these people have just been sent this message. Check the message again.");
      }
      const spent = (await db.query(`SELECT coalesce(sum(estimated_kobo), 0)::int AS n FROM messages WHERE branch_id = $1 AND status NOT IN ('DRAFT','EXPIRED') AND (confirmed_at AT TIME ZONE 'Africa/Lagos')::date = ${TODAY} AND (provider LIKE '%whatsapp') = $2`, [branchId, by === sms.whatsapp])).rows[0].n;
      if (spent + m.cost > by.dailyLimitKobo) throw new HttpError(409, "This would pass the branch's daily " + (by === sms.whatsapp ? "WhatsApp" : "SMS") + " limit. Send to fewer people, or ask your HQ admin.");
      await db.query("UPDATE messages SET status = 'QUEUED', confirmed_by = $2, confirmed_at = now() WHERE id = $1", [id, req.user.id]);
      await audit(db, { actorId: req.user.id, action: "sms.confirmed", entity: "message", entityId: id, branchId, after: { kind: m.kind, people: m.people, parts: m.parts, estimatedKobo: m.cost, currency: "NGN", provider: m.provider } });
    });
    res.json((await messages(branchId, id))[0]);
  });
  return router;
}
