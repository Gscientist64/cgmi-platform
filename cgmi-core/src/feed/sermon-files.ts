import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, open, rm, statfs } from "node:fs/promises";
import { join } from "node:path";
import express, { type Request, type Response, type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, requireOpenUnit } from "../access.ts";
import { transaction } from "../db.ts";

const MB = 1024 * 1024;
export const LIMITS = { AUDIO: 100 * MB, VIDEO: 500 * MB };
const PIECE = MB, KEEP_FREE = 2 * 1024 * MB, LINK_HOURS = 6;
const id = z.uuid();
const newFile = z.strictObject({ id, kind: z.enum(["AUDIO", "VIDEO"]), bytes: z.number().int().positive() });

/** What the first bytes say it is. Only kinds that phones can play. */
export function mediaType(b: Buffer, kind: string): string | null {
  const at = (from: number, to: number) => b.subarray(from, to).toString("latin1"), video = kind === "VIDEO";
  if (at(4, 8) === "ftyp") return at(8, 11) === "qt " ? null : video ? "video/mp4" : "audio/mp4";
  if (b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return video ? "video/webm" : "audio/webm";
  if (video) return null;
  if (at(0, 3) === "ID3" || (b[0] === 0xff && (b[1]! & 0xe6) === 0xe2)) return "audio/mpeg"; // MPEG layer 3, with or without a title block
  if (at(0, 4) === "OggS") return "audio/ogg";
  if (at(0, 4) === "RIFF" && at(8, 12) === "WAVE") return "audio/wav";
  return null;
}

export class SermonFiles {
  #pool: pg.Pool; #folder: string; #secret: string;
  constructor(pool: pg.Pool, folder: string, secret: string) { this.#pool = pool; this.#folder = folder; this.#secret = secret; }
  path(fileId: string) { return join(this.#folder, fileId); }
  async erase(ids: string[]) { for (const f of ids) await rm(this.path(f), { force: true }).catch((e: Error) => console.error("A sermon file could not be deleted", e.message)); }

  /** Ties uploaded files to a sermon. `undefined` leaves what is there, `null` takes it away. Returns the files no longer needed: erase them after the transaction. */
  async attach(db: pg.ClientBase, sermonId: string, unitId: string, userId: string, wanted: { AUDIO?: string | null; VIDEO?: string | null }): Promise<string[]> {
    const gone: string[] = [];
    for (const kind of ["AUDIO", "VIDEO"] as const) {
      const file = wanted[kind];
      if (file === undefined) continue;
      gone.push(...(await db.query("UPDATE sermon_files SET removed_at = now() WHERE sermon_id = $1 AND kind = $2 AND removed_at IS NULL AND id IS DISTINCT FROM $3 RETURNING id", [sermonId, kind, file])).rows.map((r) => r.id));
      if (file && !(await db.query("UPDATE sermon_files SET sermon_id = $1 WHERE id = $2 AND kind = $3 AND removed_at IS NULL AND type IS NOT NULL AND (sermon_id = $1 OR (sermon_id IS NULL AND unit_id = $4 AND uploaded_by = $5))", [sermonId, file, kind, unitId, userId])).rowCount) throw new HttpError(400, "The recording has not finished uploading. Please choose it again.");
    }
    return gone;
  }
  /** Uploads that nobody published within two days. */
  async sweep() { await this.erase((await this.#pool.query("UPDATE sermon_files SET removed_at = now() WHERE sermon_id IS NULL AND removed_at IS NULL AND created_at < now() - interval '2 days' RETURNING id")).rows.map((r) => r.id)); }

  #sign(fileId: string, until: number) { return createHmac("sha256", this.#secret).update(`cgmi-sermon:${fileId}:${until}`).digest("base64url"); }
  /** Links that stop working after some hours. A player asks for them again when it needs them. */
  async links(sermonId: string): Promise<{ audio: string | null; video: string | null }> {
    const { rows } = await this.#pool.query("SELECT id, kind FROM sermon_files WHERE sermon_id = $1 AND removed_at IS NULL", [sermonId]);
    const until = Math.floor(Date.now() / 1000) + LINK_HOURS * 3600, link = (kind: string) => { const f = rows.find((r) => r.kind === kind); return f ? `/sermon-media/${f.id}/${until}/${this.#sign(f.id, until)}` : null; };
    return { audio: link("AUDIO"), video: link("VIDEO") };
  }
  /** A player sends no sign-in with its requests, so the link itself is the permission. */
  serve = async (req: Request, res: Response) => {
    const fileId = id.parse(req.params.id), until = z.coerce.number().int().parse(req.params.until), given = Buffer.from(String(req.params.signature)), right = Buffer.from(this.#sign(fileId, until));
    if (given.length !== right.length || !timingSafeEqual(given, right) || until * 1000 < Date.now()) throw new HttpError(403, "This link has ended. Open the sermon again.");
    const file = (await this.#pool.query("SELECT f.type FROM sermon_files f JOIN sermons s ON s.id = f.sermon_id WHERE f.id = $1 AND f.removed_at IS NULL AND s.removed_at IS NULL", [fileId])).rows[0];
    if (!file) throw new HttpError(404, "Not found.");
    // Kept on the phone for a while, so moving back in a sermon does not use data twice.
    res.set({ "Content-Type": file.type, "Cache-Control": `private, max-age=${LINK_HOURS * 3600}`, "Content-Disposition": "inline", "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin" });
    await new Promise<void>((resolve, reject) => res.sendFile(fileId, { root: this.#folder, cacheControl: false, lastModified: false, dotfiles: "deny" }, (e?: Error & { code?: string; status?: number }) => {
      if (!e || res.headersSent) resolve(); // a player often stops halfway and asks for another part
      else if (e.code === "ENOENT" || e.status === 404) reject(new HttpError(404, "Not found."));
      else reject(e);
    }));
  };

  /** Uploads arrive in pieces of 1 MB, so a dropped connection costs one piece, not the whole file. */
  routes(): Router {
    const router = express.Router(), pool = this.#pool;
    router.post("/units/:unitId/sermon-files", async (req, res) => {
      const unitId = id.parse(req.params.unitId), b = newFile.parse(req.body);
      await requireOpenUnit(pool, req.user, unitId, CAN.publish);
      if (b.bytes > LIMITS[b.kind]) throw new HttpError(400, `This file is too big. The most is ${LIMITS[b.kind] / MB} MB.`);
      const known = (await pool.query("SELECT received::float8 AS received FROM sermon_files WHERE id = $1 AND unit_id = $2 AND uploaded_by = $3 AND kind = $4 AND bytes = $5 AND removed_at IS NULL", [b.id, unitId, req.user.id, b.kind, b.bytes])).rows[0];
      if (known) { res.json({ received: known.received, piece: PIECE }); return; }
      await mkdir(this.#folder, { recursive: true });
      const disk = await statfs(this.#folder), waiting = Number((await pool.query("SELECT coalesce(sum(bytes - received), 0) AS n FROM sermon_files WHERE removed_at IS NULL")).rows[0].n);
      if (disk.bavail * disk.bsize - waiting - b.bytes < KEEP_FREE) throw new HttpError(503, "There is no room for more recordings. Tell your HQ admin.");
      await pool.query("INSERT INTO sermon_files (id, unit_id, kind, bytes, uploaded_by) VALUES ($1,$2,$3,$4,$5)", [b.id, unitId, b.kind, b.bytes, req.user.id]);
      res.status(201).json({ received: 0, piece: PIECE });
    });
    router.post("/sermon-files/:id/pieces/:from", express.raw({ type: "application/octet-stream", limit: PIECE }), async (req, res) => {
      const fileId = id.parse(req.params.id), from = z.coerce.number().int().min(0).parse(req.params.from), piece: unknown = req.body;
      if (!Buffer.isBuffer(piece) || !piece.length) throw new HttpError(400, "The request could not be read.");
      const answer = await transaction(pool, async (db) => {
        const f = (await db.query("SELECT unit_id, kind, bytes::float8 AS bytes, received::float8 AS received, type FROM sermon_files WHERE id = $1 AND uploaded_by = $2 AND removed_at IS NULL FOR UPDATE", [fileId, req.user.id])).rows[0];
        if (!f) throw new HttpError(404, "Not found.");
        await requireOpenUnit(pool, req.user, f.unit_id, CAN.publish);
        if (from !== f.received || f.type) return { received: f.received, done: !!f.type }; // a repeat, or out of step: the phone goes on from here
        if (from + piece.length > f.bytes) throw new HttpError(400, "The file changed while it was being sent. Please choose it again.");
        const disk = await open(this.path(fileId), from ? "r+" : "w+");
        let type: string | null = null;
        const received = from + piece.length;
        try {
          await disk.write(piece, 0, piece.length, from);
          if (received === f.bytes) { await disk.sync(); const start = Buffer.alloc(16); await disk.read(start, 0, 16, 0); type = mediaType(start, f.kind); }
        } finally { await disk.close(); }
        const bad = received === f.bytes && !type;
        await db.query("UPDATE sermon_files SET received = $2, type = $3, removed_at = CASE WHEN $4 THEN now() END WHERE id = $1", [fileId, received, type, bad]);
        return { received, done: !!type, bad, kind: f.kind };
      });
      if ("bad" in answer && answer.bad) { await this.erase([fileId]); throw new HttpError(400, answer.kind === "VIDEO" ? "This is not a video that phones can play. Save it as MP4 and try again." : "This is not a recording that phones can play. Save it as MP3 and try again."); }
      res.json({ received: answer.received, done: answer.done });
    });
    return router;
  }
}
