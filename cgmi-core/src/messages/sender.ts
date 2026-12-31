import type pg from "pg";
import { countParts, render } from "./parts.ts";
import { type Channel, type MessageProvider, Refused, type SmsSetup, Unreachable } from "./provider.ts";
import { type Consent, STOPPED } from "./recipients.ts";
import { fields, fill } from "./whatsapp.ts";

const LAGOS = "Africa/Lagos";
const REFUSALS_BEFORE_STOP = 5;
const lagosHour = (d: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: LAGOS, hour: "2-digit", hourCycle: "h23" }).format(d));
const lagosDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: LAGOS }).format(d);
export const sendingHours = (d: Date) => lagosHour(d) >= 8 && lagosHour(d) < 20;

/** One round: send what is waiting, ask about deliveries, erase old numbers. A database lock allows one sender at a time, however many copies run. */
export async function sendRound(pool: pg.Pool, sms: SmsSetup): Promise<void> {
  const db = await pool.connect();
  let locked = false, broken = false;
  try {
    locked = (await db.query("SELECT pg_try_advisory_lock(hashtextextended('sms-sender', 5)) AS ok")).rows[0].ok;
    if (!locked) return;
    // We hold the lock, so nobody is sending. Rows left here were cut off midway; sending again could charge and disturb someone twice.
    await db.query("UPDATE message_recipients SET status = 'UNKNOWN', reason = 'cut off' WHERE status = 'SENDING'");
    const waiting = new Set<string>(); // providers that cannot be reached now; the other channel goes on
    for (;;) {
      const m = (await db.query("SELECT m.id, m.body, m.confirmed_at AS at, m.provider, u.name AS branch, s.contact_phone AS contact FROM messages m JOIN sms_settings s ON s.branch_id = m.branch_id JOIN units u ON u.id = m.branch_id WHERE m.status = 'QUEUED' AND NOT m.provider = ANY($1) ORDER BY m.confirmed_at LIMIT 1", [[...waiting]])).rows[0];
      if (!m) break;
      if (lagosDay(m.at) !== lagosDay(sms.now())) { await stop(db, m.id, "too late"); continue; } // yesterday's news or birthday
      if (!sendingHours(sms.now())) break;
      const channel = [sms, sms.whatsapp].find((c) => c.provider.name === m.provider);
      if (!channel) { await stop(db, m.id, "sender changed"); continue; } // agreed to for another provider or price
      if (!(await sendMessage(db, sms, channel, m))) waiting.add(m.provider);
    }
    await checkDeliveries(db, sms);
    await db.query("UPDATE messages SET status = 'EXPIRED' WHERE status = 'DRAFT' AND created_at < now() - interval '1 hour'");
    await db.query("UPDATE message_recipients r SET phone = NULL, first_name = NULL FROM messages m WHERE m.id = r.message_id AND (r.phone IS NOT NULL OR r.first_name IS NOT NULL) AND (m.status = 'EXPIRED' OR m.created_at < now() - interval '90 days')");
  } catch (e) { broken = true; throw e; } finally {
    if (locked && !broken) await db.query("SELECT pg_advisory_unlock(hashtextextended('sms-sender', 5))").catch(() => { broken = true; });
    db.release(broken); // closing a broken connection also frees the lock
  }
}

const stop = async (db: pg.ClientBase, id: string, reason: string) => {
  await db.query("UPDATE message_recipients SET status = 'SKIPPED', reason = $2 WHERE message_id = $1 AND status = 'QUEUED'", [id, reason]);
  await db.query("UPDATE messages SET status = 'STOPPED', finished_at = now() WHERE id = $1", [id]);
};

/** False when the provider cannot be reached; the rest waits for the next round. */
async function sendMessage(db: pg.ClientBase, sms: SmsSetup, channel: Channel, m: { id: string; body: string; branch: string; contact: string }): Promise<boolean> {
  let refusals = 0;
  const byWhatsApp = channel === sms.whatsapp, consent: Consent = byWhatsApp ? "WHATSAPP" : "SMS";
  for (;;) {
    if (!sendingHours(sms.now())) return false;
    const r = (await db.query("UPDATE message_recipients SET status = 'SENDING' WHERE id = (SELECT id FROM message_recipients WHERE message_id = $1 AND status = 'QUEUED' ORDER BY id LIMIT 1 FOR UPDATE) RETURNING id, phone, first_name, churchapps_person_id AS person, first_timer_id AS ft, branch_id AS branch", [m.id])).rows[0];
    if (!r) { await db.query("UPDATE messages SET status = 'DONE', finished_at = now() WHERE id = $1", [m.id]); return true; }
    const set = (status: string, reason: string | null = null) => db.query("UPDATE message_recipients SET status = $2, reason = $3 WHERE id = $1", [r.id, status, reason]);
    // They may have changed their mind since the preview.
    const now = r.phone && (await db.query(`SELECT c.granted AND NOT ${STOPPED} AS ok FROM (SELECT granted, recorded_at, obtained_on FROM consents WHERE branch_id = $2 AND kind = $5 AND (churchapps_person_id = $3 OR first_timer_id = $4) ORDER BY id DESC LIMIT 1) c`, [r.phone, r.branch, r.person, r.ft, consent])).rows[0];
    if (!now?.ok) { await set("SKIPPED", "consent withdrawn"); continue; }
    if (channel.testNumbers && !channel.testNumbers.has(r.phone)) { await set("SKIPPED", "not a test number"); continue; }
    const values = byWhatsApp ? fields(m.body, r.first_name ?? "", m.branch, m.contact) : undefined, body = values ? fill(values) : render(m.body, r.first_name ?? "", m.contact);
    try {
      const sent = await channel.provider.send({ from: sms.from, to: r.phone, body, unicode: countParts(body).unicode, fields: values });
      await db.query("UPDATE message_recipients SET status = 'SENT', provider_id = $2, cost_kobo = $3, sent_at = now(), check_after = now() + interval '20 seconds' WHERE id = $1", [r.id, sent.id, sent.costKobo]);
      refusals = 0;
    } catch (e) {
      if (e instanceof Unreachable) { await set("QUEUED"); return false; }
      if (!(e instanceof Refused)) { await set("UNKNOWN", "no clear answer"); continue; }
      await set("FAILED", e.message);
      if (++refusals >= REFUSALS_BEFORE_STOP) { await stop(db, m.id, "provider refused"); return true; } // no credit, bad key or sender ID: do not burn through the list
    }
  }
}

/** Asks after about 20 seconds, then less and less often, for two days. */
async function checkDeliveries(db: pg.ClientBase, sms: SmsSetup) {
  for (const { provider } of [sms, sms.whatsapp]) await checkProvider(db, provider);
}
async function checkProvider(db: pg.ClientBase, provider: MessageProvider) {
  const { rows } = await db.query("SELECT r.id, r.provider_id FROM message_recipients r JOIN messages m ON m.id = r.message_id WHERE r.status = 'SENT' AND r.check_after <= now() AND m.provider = $1 ORDER BY r.check_after LIMIT 50", [provider.name]);
  for (const r of rows) {
    const state = await provider.status(r.provider_id).catch(() => "WAITING" as const);
    if (state === "WAITING") await db.query("UPDATE message_recipients SET checks = checks + 1, check_after = CASE WHEN sent_at < now() - interval '2 days' THEN NULL ELSE now() + least(interval '6 hours', interval '30 seconds' * power(2, least(checks, 12))) END WHERE id = $1", [r.id]);
    else await db.query("UPDATE message_recipients SET status = $2, check_after = NULL WHERE id = $1", [r.id, state]);
  }
}

/** Runs a round every few seconds until stopped. */
export function startSender(pool: pg.Pool, sms: SmsSetup, everyMs = 5000): () => Promise<void> {
  let running: Promise<void> | null = null;
  const timer = setInterval(() => { running ??= sendRound(pool, sms).catch((e: Error) => console.error("SMS round failed", e.message)).finally(() => { running = null; }); }, everyMs);
  return async () => { clearInterval(timer); await running; };
}
