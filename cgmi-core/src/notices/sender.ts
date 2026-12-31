import type pg from "pg";
import { Gone, type NoticeSetup, Refused, Unreachable } from "./provider.ts";

const forget = (db: pg.ClientBase, device: string) => db.query("UPDATE push_devices SET endpoint = NULL, p256dh = NULL, auth = NULL, removed_at = now() WHERE id = $1 AND removed_at IS NULL", [device]);

/** Sends what is waiting. A database lock allows one sender at a time. A notice that may have gone is never sent again. */
export async function noticeRound(pool: pg.Pool, setup: NoticeSetup): Promise<void> {
  const db = await pool.connect();
  let locked = false, broken = false;
  try {
    locked = (await db.query("SELECT pg_try_advisory_lock(hashtextextended('notice-sender', 5)) AS ok")).rows[0].ok;
    if (!locked) return;
    await db.query("UPDATE notice_sends SET status = 'UNKNOWN', reason = 'cut off', done_at = now() WHERE status = 'SENDING'");
    await db.query("UPDATE notice_sends SET status = 'SKIPPED', reason = 'too late', done_at = now() WHERE status = 'QUEUED' AND created_at < now() - interval '1 day'");
    const closed = new Set<string>(); // EMAIL, WEB or ANDROID: that cannot be reached now; they wait for the next round
    let emails = Number((await db.query("SELECT count(*) AS n FROM notice_sends WHERE channel = 'EMAIL' AND status IN ('SENT','UNKNOWN') AND done_at > now() - interval '1 day'")).rows[0].n);
    for (;;) {
      if (emails >= setup.emailsPerDay) closed.add("EMAIL");
      const s = (await db.query("UPDATE notice_sends SET status = 'SENDING' WHERE id = (SELECT id FROM notice_sends WHERE status = 'QUEUED' AND NOT coalesce((SELECT kind FROM push_devices WHERE id = device_id), channel) = ANY($1) ORDER BY id LIMIT 1 FOR UPDATE) RETURNING id, channel, notice_id, user_id, device_id, coalesce((SELECT kind FROM push_devices WHERE id = device_id), channel) AS way", [[...closed]])).rows[0];
      if (!s) break;
      const done = (status: string, reason: string | null = null) => db.query("UPDATE notice_sends SET status = $2, reason = $3, done_at = now() WHERE id = $1", [s.id, status, reason]);
      const note = (await db.query("SELECT title, body, link FROM notices WHERE id = $1", [s.notice_id])).rows[0];
      // They may have turned it off, or lost their access, since it was written.
      const to = (await db.query(s.channel === "EMAIL"
        ? "SELECT e.email FROM email_settings e JOIN users u ON u.id = e.user_id WHERE e.user_id = $1 AND e.wanted AND NOT u.disabled"
        : "SELECT d.endpoint, d.p256dh, d.auth FROM push_devices d JOIN users u ON u.id = d.user_id WHERE d.id = $1 AND d.removed_at IS NULL AND NOT u.disabled", [s.channel === "EMAIL" ? s.user_id : s.device_id])).rows[0];
      if (!to) { await done("SKIPPED", "turned off"); continue; }
      const popups = s.way === "ANDROID" ? setup.android : setup.push, provider = s.channel === "EMAIL" ? setup.email : popups;
      if (!provider) { await done("SKIPPED", "not set up"); continue; }
      try {
        if (s.channel === "EMAIL") await setup.email.send(to.email, note); else await popups!.send(to, note);
        await done(provider.live ? "SENT" : "PRETEND");
        if (s.channel === "EMAIL" && provider.live) emails++;
      } catch (e) {
        if (e instanceof Unreachable) { await db.query("UPDATE notice_sends SET status = 'QUEUED' WHERE id = $1", [s.id]); closed.add(s.way); continue; }
        if (e instanceof Gone) await forget(db, s.device_id);
        await done(e instanceof Refused || e instanceof Gone ? "FAILED" : "UNKNOWN", e instanceof Refused || e instanceof Gone ? e.message : "no clear answer");
        if (s.channel === "EMAIL" && !(e instanceof Refused)) emails++;
      }
    }
  } catch (e) { broken = true; throw e; } finally {
    if (locked && !broken) await db.query("SELECT pg_advisory_unlock(hashtextextended('notice-sender', 5))").catch(() => { broken = true; });
    db.release(broken);
  }
}

export function startNoticeSender(pool: pg.Pool, setup: NoticeSetup, everyMs = 5000): () => Promise<void> {
  let running: Promise<void> | null = null;
  const timer = setInterval(() => { running ??= noticeRound(pool, setup).catch((e: Error) => console.error("Notice round failed", e.message)).finally(() => { running = null; }); }, everyMs);
  return async () => { clearInterval(timer); await running; };
}
