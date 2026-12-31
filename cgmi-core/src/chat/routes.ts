import express, { type Request, type Router } from "express";
import { decodeJwt } from "jose";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, requireBranch, requireOpenBranch } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { isUnder18 } from "../members/check.ts";
import { isoDay, openInChurchApps } from "../members/churchapps.ts";
import { CHAT_WORDING } from "../members/wording.ts";
import { notify } from "../notices/notify.ts";

const uuid = z.uuid(), PAGE = 50, PER_MINUTE = 20, REQUESTS_A_DAY = 3;
type Db = Pick<pg.ClientBase, "query">;
type Status = "NONE" | "REQUESTED" | "OPEN" | "DECLINED" | "CLOSED";
/** DIRECT: both may write. ASK: I need the pastor's agreement. DECIDE: I am that pastor. */
export type Way = "DIRECT" | "ASK" | "DECIDE";

/** The rules of who may chat with whom, from the roles both hold at this branch now. Null when they may not chat at all. */
export function wayBetween(mine: readonly string[], theirs: readonly string[]): Way | null {
  const pastor = (r: readonly string[]) => r.includes("BRANCH_PASTOR"), leader = (r: readonly string[]) => pastor(r) || r.includes("BRANCH_ADMIN");
  if (!mine.length || !theirs.length) return null; // both must belong to this branch
  if (leader(mine) && leader(theirs)) return "DIRECT";
  if (leader(theirs)) return pastor(theirs) ? "ASK" : "DIRECT";
  if (leader(mine)) return pastor(mine) ? "DECIDE" : "DIRECT";
  return null;
}
const mayWrite = (way: Way, status: Status) => way !== "ASK" || status === "OPEN";

/** Roles held at this very branch: HQ and overseers do not take part and cannot look in. */
const ROLES_HERE = `SELECT ra.user_id, array_agg(ra.role) AS roles FROM role_assignments ra JOIN users u ON u.id = ra.user_id WHERE ra.unit_id = $1 AND ra.revoked_at IS NULL AND NOT u.disabled AND ra.role = ANY($2) GROUP BY ra.user_id`;
const rolesOf = async (db: Db, branchId: string, userId: string): Promise<string[]> => (await db.query(`SELECT roles FROM (${ROLES_HERE}) r WHERE user_id = $3`, [branchId, CAN.useChat, userId])).rows[0]?.roles ?? [];

async function requireAgreed(db: Db, userId: string) {
  if (!(await db.query("SELECT 1 FROM chat_people WHERE user_id = $1 AND agreed_at IS NOT NULL", [userId])).rowCount) throw new HttpError(403, "Turn on chat first.");
}

interface Pair { branchId: string; me: string; other: string; name: string; way: Way }
/** 404 for anyone I may not chat with, so nobody can find out who exists by trying ids. */
async function pairOf(db: Db, req: Request, branchId: string): Promise<Pair> {
  const other = uuid.parse(req.params.userId), me = req.user.id;
  const [mine, theirs] = [await rolesOf(db, branchId, me), await rolesOf(db, branchId, other)], way = other === me ? null : wayBetween(mine, theirs);
  const who = (await db.query("SELECT u.display_name AS name, p.under18_at IS NOT NULL AS child FROM users u LEFT JOIN chat_people p ON p.user_id = u.id WHERE u.id = $1", [other])).rows[0];
  if (!way || !who || who.child) throw new HttpError(404, "Not found.");
  await requireAgreed(db, me);
  return { branchId, me, other, name: who.name, way };
}
interface Chat { id: string; status: Status; low_id: string; low_seen: string; high_seen: string }
const findChat = async (db: Db, p: Pair): Promise<Chat | undefined> => (await db.query("SELECT id, status, low_id, low_seen, high_seen FROM chats WHERE branch_id = $1 AND low_id = least($2::uuid,$3::uuid) AND high_id = greatest($2::uuid,$3::uuid)", [p.branchId, p.me, p.other])).rows[0];
/** Locked, so that two things done at once follow each other, and messages are numbered in the order they appear. */
async function lockChat(db: Db, p: Pair): Promise<Chat> {
  await db.query("INSERT INTO chats (branch_id, low_id, high_id) VALUES ($1, least($2::uuid,$3::uuid), greatest($2::uuid,$3::uuid)) ON CONFLICT DO NOTHING", [p.branchId, p.me, p.other]);
  return (await db.query("SELECT id, status, low_id, low_seen, high_seen FROM chats WHERE branch_id = $1 AND low_id = least($2::uuid,$3::uuid) AND high_id = greatest($2::uuid,$3::uuid) FOR UPDATE", [p.branchId, p.me, p.other])).rows[0];
}
const seenBy = (c: Chat, userId: string) => Number(c.low_id === userId ? c.low_seen : c.high_seen);
/** Their app has fetched what is new, so the sender gets two ticks. Only for people who agreed and still belong to the branch; writes only when there is something new. */
const markDelivered = (pool: pg.Pool, userId: string) => pool.query(`INSERT INTO chat_deliveries (chat_id, branch_id, user_id, seq)
  SELECT c.id, c.branch_id, $1, l.seq FROM chats c JOIN chat_people p ON p.user_id = $1 AND p.agreed_at IS NOT NULL
    CROSS JOIN LATERAL (SELECT max(m.seq) AS seq FROM chat_messages m WHERE m.chat_id = c.id AND m.sender_id <> $1) l LEFT JOIN chat_deliveries d ON d.chat_id = c.id AND d.user_id = $1
  WHERE $1 IN (c.low_id, c.high_id) AND l.seq > coalesce(d.seq, 0) AND EXISTS (SELECT 1 FROM role_assignments ra WHERE ra.user_id = $1 AND ra.unit_id = c.branch_id AND ra.revoked_at IS NULL)
  ON CONFLICT (chat_id, user_id) DO UPDATE SET seq = greatest(chat_deliveries.seq, excluded.seq)`, [userId]);
/** Never the name or the words: phones show notices on a locked screen, and Google can read those sent to the Android app. */
const tell = (db: Db, p: Pair, title: string, body: string) => notify(db, { unitId: p.branchId, userIds: [p.other], title, body, link: "cgmi/chat", by: p.me });

export function chatRoutes(pool: pg.Pool, churchAppsUrl: string): Router {
  const router = express.Router();
  const change = <T>(req: Request, work: (db: pg.PoolClient, p: Pair) => Promise<T>) => {
    const branchId = uuid.parse(req.params.branchId);
    return requireOpenBranch(pool, req.user, branchId, CAN.useChat).then(() => transaction(pool, async (db) => work(db, await pairOf(db, req, branchId))));
  };

  /** Everyone this person may chat with, newest chat first. */
  router.get("/branches/:branchId/chat", async (req, res) => {
    const branchId = uuid.parse(req.params.branchId), me = req.user.id;
    await requireBranch(pool, req.user, branchId, CAN.useChat);
    const mine = await rolesOf(pool, branchId, me);
    if (!mine.length) throw new HttpError(403, "You are not allowed to do this.");
    const own = (await pool.query("SELECT agreed_at IS NOT NULL AS agreed, under18_at IS NOT NULL AS child FROM chat_people WHERE user_id = $1", [me])).rows[0];
    if (!own?.agreed) { res.json({ agreed: false, under18: !!own?.child, wording: CHAT_WORDING, people: [] }); return; }
    await markDelivered(pool, me);
    const { rows } = await pool.query(`SELECT u.id, u.display_name AS name, r.roles, coalesce(c.status, 'NONE') AS status, l.sent_at AS "lastAt", left(l.body, 80) AS last, l.sender_id = $3 AS "lastMine",
        CASE WHEN l.sender_id = $3 THEN CASE WHEN l.seq <= CASE WHEN c.low_id = $3 THEN c.high_seen ELSE c.low_seen END THEN 'READ' WHEN l.seq <= (SELECT d.seq FROM chat_deliveries d WHERE d.chat_id = c.id AND d.user_id = u.id) THEN 'DELIVERED' ELSE 'SENT' END END AS "lastTick",
        (SELECT count(*)::int FROM chat_messages m WHERE m.chat_id = c.id AND m.sender_id <> $3 AND m.seq > CASE WHEN c.low_id = $3 THEN c.low_seen ELSE c.high_seen END) AS unread,
        q.note, q.asked_at AS "askedAt"
      FROM (${ROLES_HERE}) r JOIN users u ON u.id = r.user_id LEFT JOIN chat_people p ON p.user_id = u.id
      LEFT JOIN chats c ON c.branch_id = $1 AND c.low_id = least(u.id, $3::uuid) AND c.high_id = greatest(u.id, $3::uuid)
      LEFT JOIN LATERAL (SELECT seq, body, sent_at, sender_id FROM chat_messages m WHERE m.chat_id = c.id ORDER BY seq DESC LIMIT 1) l ON true
      LEFT JOIN chat_requests q ON q.chat_id = c.id AND q.decided_at IS NULL
      WHERE u.id <> $3 AND p.under18_at IS NULL ORDER BY greatest(l.sent_at, q.asked_at) DESC NULLS LAST, u.display_name`, [branchId, CAN.useChat, me]);
    res.json({ agreed: true, people: rows.flatMap(({ roles, ...r }) => {
      const way = wayBetween(mine, roles);
      return way ? [{ ...r, way, role: ["BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"].find((x) => roles.includes(x)) }] : [];
    }) });
  });

  /** For the mark on the chat button: people with something new, and requests waiting for this pastor. */
  router.get("/chat/unread", async (req, res) => {
    await markDelivered(pool, req.user.id);
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM chats c JOIN chat_people p ON p.user_id = $1 AND p.agreed_at IS NOT NULL
      WHERE $1 IN (c.low_id, c.high_id) AND EXISTS (SELECT 1 FROM role_assignments ra WHERE ra.user_id = $1 AND ra.unit_id = c.branch_id AND ra.revoked_at IS NULL)
        AND EXISTS (SELECT 1 FROM role_assignments ra JOIN users u ON u.id = ra.user_id WHERE ra.user_id = CASE WHEN c.low_id = $1 THEN c.high_id ELSE c.low_id END AND ra.unit_id = c.branch_id AND ra.revoked_at IS NULL AND NOT u.disabled)
        AND (EXISTS (SELECT 1 FROM chat_messages m WHERE m.chat_id = c.id AND m.sender_id <> $1 AND m.seq > CASE WHEN c.low_id = $1 THEN c.low_seen ELSE c.high_seen END)
          OR EXISTS (SELECT 1 FROM chat_requests q WHERE q.chat_id = c.id AND q.decided_at IS NULL AND q.asked_by <> $1))`, [req.user.id]);
    res.json({ unread: rows[0].n });
  });

  /** Their own word that they are an adult, checked against their own ChurchApps record. */
  router.post("/branches/:branchId/chat/agree", async (req, res) => {
    const { ca } = await openInChurchApps(pool, req, churchAppsUrl, CAN.useChat);
    z.strictObject({ adult: z.literal(true) }).parse(req.body);
    const personId = decodeJwt(req.churchApps.token).personId, person = typeof personId === "string" && personId ? await ca.person(personId) : null, birth = isoDay(person?.birthDate);
    const child = person?.householdRole === "Child" || (!!birth && isUnder18(birth));
    await pool.query("INSERT INTO chat_people (user_id, agreed_at, wording, under18_at) VALUES ($1, CASE WHEN $2 THEN NULL ELSE now() END, $3, CASE WHEN $2 THEN now() END) ON CONFLICT (user_id) DO UPDATE SET agreed_at = excluded.agreed_at, wording = excluded.wording, under18_at = excluded.under18_at", [req.user.id, child, child ? null : CHAT_WORDING]);
    if (child) throw new HttpError(403, "Chat is only for people who are 18 or older.");
    res.json({ agreed: true });
  });

  /** One chat. "after" brings only what is new, to save data. Opening it marks it as read. */
  router.get("/branches/:branchId/chat/:userId", async (req, res) => {
    const branchId = uuid.parse(req.params.branchId), q = z.object({ after: z.coerce.number().int().min(0).optional(), before: z.coerce.number().int().positive().optional() }).parse(req.query);
    await requireBranch(pool, req.user, branchId, CAN.useChat);
    const p = await pairOf(pool, req, branchId), c = await findChat(pool, p), status = c?.status ?? "NONE";
    const rows = c ? (await pool.query(`SELECT seq, id, body, sent_at AS "sentAt", sender_id = $2 AS mine FROM chat_messages WHERE chat_id = $1 AND ($3::bigint IS NULL OR seq > $3) AND ($4::bigint IS NULL OR seq < $4) ORDER BY CASE WHEN $3::bigint IS NULL THEN -seq ELSE seq END LIMIT ${PAGE}`, [c.id, p.me, q.after ?? null, q.before ?? null])).rows : [];
    const messages = rows.map((m) => ({ ...m, seq: Number(m.seq) })).sort((a, b) => a.seq - b.seq), newest = messages.at(-1)?.seq ?? 0;
    if (c && newest > seenBy(c, p.me)) await pool.query("UPDATE chats SET low_seen = CASE WHEN low_id = $2 THEN greatest(low_seen, $3) ELSE low_seen END, high_seen = CASE WHEN high_id = $2 THEN greatest(high_seen, $3) ELSE high_seen END WHERE id = $1", [c.id, p.me, newest]);
    const seen = c ? seenBy(c, p.other) : 0, reached = c ? Number((await pool.query("SELECT seq FROM chat_deliveries WHERE chat_id = $1 AND user_id = $2", [c.id, p.other])).rows[0]?.seq ?? 0) : 0;
    const request = c ? (await pool.query(`SELECT note, asked_at AS "askedAt" FROM chat_requests WHERE chat_id = $1 AND decided_at IS NULL`, [c.id])).rows[0] ?? null : null;
    res.json({ name: p.name, way: p.way, status, mayWrite: mayWrite(p.way, status), request, seen, delivered: Math.max(seen, reached), messages, more: q.after === undefined && rows.length === PAGE });
  });

  router.post("/branches/:branchId/chat/:userId/messages", async (req, res) => {
    const b = z.strictObject({ id: uuid, body: z.string().trim().min(1).max(2000) }).parse(req.body);
    const message = await change(req, async (db, p) => {
      const c = await lockChat(db, p), shape = `seq, id, body, sent_at AS "sentAt", true AS mine`;
      const again = (await db.query(`SELECT ${shape} FROM chat_messages WHERE id = $1 AND chat_id = $2 AND sender_id = $3`, [b.id, c.id, p.me])).rows[0];
      if (again) return again; // sent before, but the answer was lost
      if (!mayWrite(p.way, c.status)) throw new HttpError(409, c.status === "CLOSED" ? "The pastor has closed this chat. Send a new request to continue." : "The pastor has not approved this chat yet.");
      if (Number((await db.query("SELECT count(*) AS n FROM chat_messages WHERE sender_id = $1 AND sent_at > now() - interval '1 minute'", [p.me])).rows[0].n) >= PER_MINUTE) throw new HttpError(429, "That is a lot of messages. Wait a minute, then try again.");
      if (p.way === "DECIDE" && c.status !== "OPEN") await open(db, p, c); // the pastor writing first is the pastor agreeing
      const waiting = (await db.query("SELECT 1 FROM chat_messages WHERE chat_id = $1 AND sender_id = $2 AND seq > $3 LIMIT 1", [c.id, p.me, seenBy(c, p.other)])).rowCount;
      const row = (await db.query(`INSERT INTO chat_messages (id, chat_id, branch_id, sender_id, body) VALUES ($1,$2,$3,$4,$5) RETURNING ${shape}`, [b.id, c.id, p.branchId, p.me, b.body])).rows[0];
      if (!waiting) await tell(db, p, "New chat message", "You have a new chat message. Open the app to read it."); // one notice until they have read it
      return row;
    });
    res.status(201).json({ ...message, seq: Number(message.seq) });
  });

  async function open(db: pg.PoolClient, p: Pair, c: Chat) {
    await db.query("UPDATE chat_requests SET decided_by = $2, decided_at = now(), approved = true WHERE chat_id = $1 AND decided_at IS NULL", [c.id, p.me]);
    await db.query("UPDATE chats SET status = 'OPEN' WHERE id = $1", [c.id]);
    await audit(db, { actorId: p.me, action: "chat.opened", entity: "chat", entityId: c.id, branchId: p.branchId, before: { status: c.status }, after: { status: "OPEN" } });
  }

  router.post("/branches/:branchId/chat/:userId/request", async (req, res) => {
    const b = z.strictObject({ id: uuid, note: z.string().trim().max(300) }).parse(req.body);
    await change(req, async (db, p) => {
      if (p.way !== "ASK") throw new HttpError(409, "You can write to this person without asking.");
      const c = await lockChat(db, p);
      if ((await db.query("SELECT 1 FROM chat_requests WHERE id = $1 AND chat_id = $2 AND asked_by = $3", [b.id, c.id, p.me])).rowCount) return;
      if (c.status === "OPEN") throw new HttpError(409, "This chat is already open.");
      if (c.status === "REQUESTED") throw new HttpError(409, "Your request is already waiting for the pastor.");
      if (Number((await db.query("SELECT count(*) AS n FROM chat_requests WHERE chat_id = $1 AND asked_by = $2 AND asked_at > now() - interval '1 day'", [c.id, p.me])).rows[0].n) >= REQUESTS_A_DAY) throw new HttpError(429, "You have asked several times today. Please try again tomorrow.");
      await db.query("INSERT INTO chat_requests (id, chat_id, branch_id, asked_by, note) VALUES ($1,$2,$3,$4,$5)", [b.id, c.id, p.branchId, p.me, b.note]);
      await db.query("UPDATE chats SET status = 'REQUESTED' WHERE id = $1", [c.id]);
      await tell(db, p, "New chat request", "Someone in your branch asks to chat with you. Open the app to answer.");
    });
    res.status(201).json({ status: "REQUESTED" });
  });

  router.post("/branches/:branchId/chat/:userId/decide", async (req, res) => {
    const { approve } = z.strictObject({ approve: z.boolean() }).parse(req.body);
    await change(req, async (db, p) => {
      if (p.way !== "DECIDE") throw new HttpError(403, "Only the pastor can answer a request.");
      const c = await lockChat(db, p);
      if (c.status !== "REQUESTED") throw new HttpError(409, "This request has already been answered.");
      if (approve) await open(db, p, c);
      else {
        await db.query("UPDATE chat_requests SET decided_by = $2, decided_at = now(), approved = false WHERE chat_id = $1 AND decided_at IS NULL", [c.id, p.me]);
        await db.query("UPDATE chats SET status = 'DECLINED' WHERE id = $1", [c.id]);
        await audit(db, { actorId: p.me, action: "chat.declined", entity: "chat", entityId: c.id, branchId: p.branchId, before: { status: c.status }, after: { status: "DECLINED" } });
      }
      await tell(db, p, "Your chat request was answered", "Open the app to see the answer.");
    });
    res.json({ status: approve ? "OPEN" : "DECLINED" });
  });

  router.post("/branches/:branchId/chat/:userId/close", async (req, res) => {
    await change(req, async (db, p) => {
      if (p.way !== "DECIDE") throw new HttpError(403, "Only the pastor can close a chat.");
      const c = await lockChat(db, p);
      if (c.status === "CLOSED") return; // pressed twice
      if (c.status !== "OPEN") throw new HttpError(409, "This chat is not open.");
      await db.query("UPDATE chats SET status = 'CLOSED' WHERE id = $1", [c.id]);
      await audit(db, { actorId: p.me, action: "chat.closed", entity: "chat", entityId: c.id, branchId: p.branchId, before: { status: c.status }, after: { status: "CLOSED" } });
    });
    res.json({ status: "CLOSED" });
  });
  return router;
}
