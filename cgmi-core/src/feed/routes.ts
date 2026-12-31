import express, { type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, requireOpenUnit } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { today } from "../members/check.ts";
import { audience, notify } from "../notices/notify.ts";
import type { SermonFiles } from "./sermon-files.ts";

const id = z.uuid(), version = z.number().int().positive();
const time = z.iso.datetime({ offset: true });
const link = z.url({ protocol: /^https$/, hostname: z.regexes.domain }).max(500);
const text = (max: number) => z.string().trim().min(1).max(max);
/** The number of people the writer was shown. If it has changed, they look again before anything goes out. */
const tell = z.number().int().min(0).nullable();
const post = { title: text(120), body: z.string().trim().max(4000), startsAt: time.nullable(), endsAt: time.nullable(), place: text(200).nullable() };
const newPost = z.strictObject({ id, kind: z.enum(["ANNOUNCEMENT", "EVENT"]), ...post, tellPeople: tell });
const sermon = { title: text(160), preacher: text(120), preachedOn: z.iso.date(), scripture: text(200).nullable(), notes: z.string().trim().max(20_000), videoUrl: link.nullable(), audioUrl: link.nullable(), audioFile: id.nullable().optional(), videoFile: id.nullable().optional(), everyone: z.boolean().optional() };
const newSermon = z.strictObject({ id, ...sermon, tellPeople: tell });

const VIEW = "unit_id IN (SELECT units_in_view($1))";
const POST = `p.id, p.unit_id AS "unitId", un.name AS "unitName", p.kind, p.title, p.body, p.starts_at AS "startsAt", p.ends_at AS "endsAt", p.place, p.version, p.created_at AS "createdAt",
  p.unit_id IN (SELECT allowed_units($1, $2)) AS "canEdit",
  (SELECT count(*)::int FROM event_replies r WHERE r.post_id = p.id AND r.coming) AS coming, (SELECT r.coming FROM event_replies r WHERE r.post_id = p.id AND r.user_id = $1) AS "iAmComing"`;
/** Everyone here may find it, in any branch, with or without an account. */
const FOR_ALL = "EXISTS (SELECT 1 FROM sermon_reach r WHERE r.sermon_id = s.id AND r.everyone)";
const DETAILS = `s.id, un.name AS "unitName", s.title, s.preacher, s.preached_on::text AS "preachedOn", s.scripture, s.notes, s.video_url AS "videoUrl", s.audio_url AS "audioUrl",
  (SELECT f.id FROM sermon_files f WHERE f.sermon_id = s.id AND f.kind = 'AUDIO' AND f.removed_at IS NULL) AS "audioFile", (SELECT f.id FROM sermon_files f WHERE f.sermon_id = s.id AND f.kind = 'VIDEO' AND f.removed_at IS NULL) AS "videoFile"`;
/** Every word must appear somewhere. $n is the list of words. */
const MATCHES = (n: string) => `NOT EXISTS (SELECT 1 FROM unnest(${n}::text[]) w WHERE strpos(lower(concat_ws(' ', s.title, s.preacher, s.scripture, s.notes, un.name)), w) = 0)`;
const wordsOf = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10);
const search = z.object({ q: z.string().trim().max(100).default("") });

/** Sermons for people without an account. */
export function publicSermonRoutes(pool: pg.Pool, files: SermonFiles): Router {
  const router = express.Router(), OPEN = `s.removed_at IS NULL AND un.active AND ${FOR_ALL}`;
  router.get("/public/sermons", async (req, res) => {
    res.json((await pool.query(`SELECT ${DETAILS} FROM sermons s JOIN units un ON un.id = s.unit_id WHERE ${OPEN} AND ${MATCHES("$1")} ORDER BY s.preached_on DESC, s.created_at DESC LIMIT 60`, [wordsOf(search.parse(req.query).q)])).rows);
  });
  router.get("/public/sermons/:id/play", async (req, res) => {
    const sermonId = id.parse(req.params.id);
    if (!(await pool.query(`SELECT 1 FROM sermons s JOIN units un ON un.id = s.unit_id WHERE s.id = $1 AND ${OPEN}`, [sermonId])).rowCount) throw new HttpError(404, "Not found.");
    res.json(await files.links(sermonId));
  });
  router.get("/sermon-media/:id/:until/:signature", files.serve);
  return router;
}

const SERMON = `${DETAILS}, s.unit_id AS "unitId", s.version, ${FOR_ALL} AS everyone,
  s.unit_id IN (SELECT allowed_units($1, $2)) AS "canEdit"`;

function check(p: { kind: string; startsAt: string | null; endsAt: string | null; place: string | null }) {
  if (p.kind === "EVENT" && !p.startsAt) throw new HttpError(400, "An event needs a date and time.");
  if (p.kind !== "EVENT" && (p.startsAt || p.endsAt || p.place)) throw new HttpError(400, "Only an event has a time and place.");
  if (p.startsAt && p.endsAt && Date.parse(p.endsAt) <= Date.parse(p.startsAt)) throw new HttpError(400, "The event must end after it starts.");
}

export function feedRoutes(pool: pg.Pool, files: SermonFiles): Router {
  const router = express.Router();
  const publishers = (userId: string) => pool.query("SELECT id, name, level FROM units WHERE active AND id IN (SELECT allowed_units($1, $2)) ORDER BY unit_rank(level), name", [userId, CAN.publish]).then((r) => r.rows);
  /** The row, if the user may see it; refused if they may only read it. */
  const editable = async (table: "posts" | "sermons", userId: string, db: pg.ClientBase, rowId: string) => {
    const row = (await db.query(`SELECT *, ${table === "sermons" ? "preached_on::text AS preached_on," : ""} unit_id IN (SELECT allowed_units($1, $3)) AS may, (SELECT level FROM units WHERE id = unit_id) AS level FROM ${table} WHERE id = $2 AND removed_at IS NULL AND ${VIEW} FOR UPDATE`, [userId, rowId, CAN.publish])).rows[0];
    if (!row) throw new HttpError(404, "Not found.");
    if (!row.may) throw new HttpError(403, "You are not allowed to do this.");
    return row;
  };
  const branchOf = (level: string, unitId: string) => (level === "BRANCH" ? unitId : null);
  const checkAudience = async (db: pg.ClientBase, unitId: string, userId: string, shown: number) => {
    const { people } = await audience(db, unitId, userId);
    if (people !== shown) throw new HttpError(409, `This now goes to ${people} people, not ${shown}. Check, then publish again.`);
  };

  router.get("/feed", async (req, res) => {
    const from = `FROM posts p JOIN units un ON un.id = p.unit_id WHERE p.removed_at IS NULL AND p.${VIEW}`;
    const [events, announcements, canPublish] = await Promise.all([
      pool.query(`SELECT ${POST} ${from} AND p.kind = 'EVENT' AND coalesce(p.ends_at, p.starts_at + interval '3 hours') > now() ORDER BY p.starts_at LIMIT 60`, [req.user.id, CAN.publish]),
      pool.query(`SELECT ${POST} ${from} AND p.kind = 'ANNOUNCEMENT' ORDER BY p.created_at DESC LIMIT 60`, [req.user.id, CAN.publish]),
      publishers(req.user.id)
    ]);
    res.json({ canPublish, events: events.rows, announcements: announcements.rows });
  });

  router.post("/units/:unitId/posts", async (req, res) => {
    const unitId = id.parse(req.params.unitId), unit = await requireOpenUnit(pool, req.user, unitId, CAN.publish), b = newPost.parse(req.body);
    check(b);
    const status = await transaction(pool, async (db) => {
      const row = (await db.query("INSERT INTO posts (id, unit_id, kind, title, body, starts_at, ends_at, place, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id, unit_id, kind, title, body, starts_at, ends_at, place", [b.id, unitId, b.kind, b.title, b.body, b.startsAt, b.endsAt, b.place, req.user.id])).rows[0];
      if (!row) {
        if ((await db.query("SELECT 1 FROM posts WHERE id = $1 AND unit_id = $2 AND created_by = $3", [b.id, unitId, req.user.id])).rowCount) return 200; // sent again
        throw new HttpError(409, "This already exists.");
      }
      await audit(db, { actorId: req.user.id, action: "post.published", entity: "post", entityId: b.id, branchId: branchOf(unit.level, unitId), after: row });
      if (b.tellPeople !== null) {
        await checkAudience(db, unitId, req.user.id, b.tellPeople);
        const when = b.startsAt ? new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", dateStyle: "short", timeStyle: "short" }).format(new Date(b.startsAt)) + (b.place ? ", " + b.place : "") + "\n" : "";
        await notify(db, { unitId, title: b.title, body: (when + b.body).slice(0, 4000), link: "cgmi/feed", by: req.user.id });
      }
      return 201;
    });
    res.status(status).json({ id: b.id });
  });
  router.patch("/posts/:id", async (req, res) => {
    const postId = id.parse(req.params.id), b = z.strictObject({ version, ...post }).parse(req.body);
    await transaction(pool, async (db) => {
      const before = await editable("posts", req.user.id, db, postId);
      if (before.version !== b.version) throw new HttpError(409, "Someone else has just changed this. Check it, then try again.");
      check({ ...b, kind: before.kind });
      const after = (await db.query("UPDATE posts SET title = $2, body = $3, starts_at = $4, ends_at = $5, place = $6, version = version + 1 WHERE id = $1 RETURNING title, body, starts_at, ends_at, place", [postId, b.title, b.body, b.startsAt, b.endsAt, b.place])).rows[0];
      await audit(db, { actorId: req.user.id, action: "post.changed", entity: "post", entityId: postId, branchId: branchOf(before.level, before.unit_id), before: { title: before.title, body: before.body, starts_at: before.starts_at, ends_at: before.ends_at, place: before.place }, after });
    });
    res.json({ id: postId });
  });
  router.post("/events/:id/coming", async (req, res) => {
    const postId = id.parse(req.params.id), { coming } = z.strictObject({ coming: z.boolean() }).parse(req.body);
    if (!(await pool.query(`SELECT 1 FROM posts WHERE id = $2 AND kind = 'EVENT' AND removed_at IS NULL AND ${VIEW}`, [req.user.id, postId])).rowCount) throw new HttpError(404, "Not found.");
    await pool.query("INSERT INTO event_replies (post_id, user_id, coming) VALUES ($1,$2,$3) ON CONFLICT (post_id, user_id) DO UPDATE SET coming = $3, replied_at = now()", [postId, req.user.id, coming]);
    res.json({ coming });
  });

  router.get("/sermons", async (req, res) => {
    const { q } = search.parse(req.query);
    const [items, canPublish] = await Promise.all([
      pool.query(`SELECT ${SERMON} FROM sermons s JOIN units un ON un.id = s.unit_id WHERE s.removed_at IS NULL AND (s.${VIEW} OR (un.active AND ${FOR_ALL})) AND ${MATCHES("$3")} ORDER BY s.preached_on DESC, s.created_at DESC LIMIT 60`, [req.user.id, CAN.publish, wordsOf(q)]),
      publishers(req.user.id)
    ]);
    res.json({ canPublish, items: items.rows });
  });
  router.get("/sermons/:id/play", async (req, res) => {
    const sermonId = id.parse(req.params.id);
    if (!(await pool.query(`SELECT 1 FROM sermons s JOIN units un ON un.id = s.unit_id WHERE s.id = $2 AND s.removed_at IS NULL AND (s.${VIEW} OR (un.active AND ${FOR_ALL}))`, [req.user.id, sermonId])).rowCount) throw new HttpError(404, "Not found.");
    res.json(await files.links(sermonId));
  });
  /** Its files and who may find it. Returns files to erase afterwards. */
  const extras = async (db: pg.ClientBase, sermonId: string, unitId: string, userId: string, b: { audioFile?: string | null; videoFile?: string | null; everyone?: boolean }) => {
    if (b.everyone !== undefined) await db.query("INSERT INTO sermon_reach (sermon_id, everyone) VALUES ($1,$2) ON CONFLICT (sermon_id) DO UPDATE SET everyone = $2", [sermonId, b.everyone]);
    return files.attach(db, sermonId, unitId, userId, { AUDIO: b.audioFile, VIDEO: b.videoFile });
  };
  const notFuture = (d: string) => { if (d > today()) throw new HttpError(400, "The date is in the future."); };
  router.post("/units/:unitId/sermons", async (req, res) => {
    const unitId = id.parse(req.params.unitId), unit = await requireOpenUnit(pool, req.user, unitId, CAN.publish), b = newSermon.parse(req.body);
    notFuture(b.preachedOn);
    const status = await transaction(pool, async (db) => {
      const row = (await db.query("INSERT INTO sermons (id, unit_id, title, preacher, preached_on, scripture, notes, video_url, audio_url, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING id, unit_id, title, preacher, preached_on::text, scripture, video_url, audio_url", [b.id, unitId, b.title, b.preacher, b.preachedOn, b.scripture, b.notes, b.videoUrl, b.audioUrl, req.user.id])).rows[0];
      if (!row) {
        if ((await db.query("SELECT 1 FROM sermons WHERE id = $1 AND unit_id = $2 AND created_by = $3", [b.id, unitId, req.user.id])).rowCount) return 200;
        throw new HttpError(409, "This already exists.");
      }
      await audit(db, { actorId: req.user.id, action: "sermon.published", entity: "sermon", entityId: b.id, branchId: branchOf(unit.level, unitId), after: { ...row, everyone: !!b.everyone, audioFile: b.audioFile, videoFile: b.videoFile } });
      await extras(db, b.id, unitId, req.user.id, b);
      if (b.tellPeople !== null) { await checkAudience(db, unitId, req.user.id, b.tellPeople); await notify(db, { unitId, title: "New sermon: " + b.title, body: b.preacher + (b.scripture ? ", " + b.scripture : ""), link: "cgmi/sermons", by: req.user.id }); }
      return 201;
    });
    res.status(status).json({ id: b.id });
  });
  router.patch("/sermons/:id", async (req, res) => {
    const sermonId = id.parse(req.params.id), b = z.strictObject({ version, ...sermon }).parse(req.body);
    notFuture(b.preachedOn);
    const gone = await transaction(pool, async (db) => {
      const before = await editable("sermons", req.user.id, db, sermonId);
      if (before.version !== b.version) throw new HttpError(409, "Someone else has just changed this. Check it, then try again.");
      const after = (await db.query("UPDATE sermons SET title = $2, preacher = $3, preached_on = $4, scripture = $5, notes = $6, video_url = $7, audio_url = $8, version = version + 1 WHERE id = $1 RETURNING title, preacher, preached_on::text, scripture, video_url, audio_url", [sermonId, b.title, b.preacher, b.preachedOn, b.scripture, b.notes, b.videoUrl, b.audioUrl])).rows[0];
      await audit(db, { actorId: req.user.id, action: "sermon.changed", entity: "sermon", entityId: sermonId, branchId: branchOf(before.level, before.unit_id), before: { title: before.title, preacher: before.preacher, preached_on: before.preached_on, scripture: before.scripture, video_url: before.video_url, audio_url: before.audio_url }, after: { ...after, everyone: b.everyone, audioFile: b.audioFile, videoFile: b.videoFile } });
      return extras(db, sermonId, before.unit_id, req.user.id, b);
    });
    await files.erase(gone);
    res.json({ id: sermonId });
  });

  for (const [path, table, entity] of [["/posts/:id/remove", "posts", "post"], ["/sermons/:id/remove", "sermons", "sermon"]] as const) router.post(path, async (req, res) => {
    const rowId = id.parse(req.params.id);
    const gone = await transaction(pool, async (db) => {
      const before = await editable(table, req.user.id, db, rowId);
      await db.query(`UPDATE ${table} SET removed_at = now(), removed_by = $2 WHERE id = $1`, [rowId, req.user.id]);
      await audit(db, { actorId: req.user.id, action: entity + ".removed", entity, entityId: rowId, branchId: branchOf(before.level, before.unit_id), before: { title: before.title } });
      return entity === "sermon" ? files.attach(db, rowId, before.unit_id, req.user.id, { AUDIO: null, VIDEO: null }) : [];
    });
    await files.erase(gone);
    res.json({ id: rowId });
  });
  return router;
}
