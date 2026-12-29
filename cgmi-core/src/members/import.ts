import { createHash } from "node:crypto";
import type pg from "pg";
import { HttpError } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { checkFile, type ExistingPerson, type MemberRow } from "./check.ts";
import { type CaPerson, type ChurchApps, isoDay } from "./churchapps.ts";
import { WORDING_VERSION } from "./wording.ts";

const CHUNK = 25;
const UNDO_HOURS = 24;
export const IMPORT = `id, status, total_rows AS "totalRows", ready_rows AS "readyRows", imported_rows AS "importedRows", started_at AS "startedAt", finished_at AS "finishedAt", undone_at AS "undoneAt"`;
const keyPrefix = (importId: string) => `cgmi:${importId}:`;

export const asExisting = (p: CaPerson): ExistingPerson => ({
  firstName: p.name?.first ?? "", lastName: p.name?.last ?? "", birthDate: isoDay(p.birthDate),
  phones: [p.contactInfo?.mobilePhone, p.contactInfo?.homePhone, p.contactInfo?.workPhone].filter((x): x is string => !!x)
});

/** Holds a database lock for one branch, so two imports or undos cannot run there at once. Lost connections free it. */
async function withBranchLock<T>(pool: pg.Pool, branchId: string, work: () => Promise<T>): Promise<T> {
  const db = await pool.connect();
  let locked = false, broken = false;
  try {
    locked = (await db.query("SELECT pg_try_advisory_lock(hashtextextended($1, 5)) AS ok", ["import:" + branchId])).rows[0].ok;
    if (!locked) throw new HttpError(409, "An import is already running for this branch. Wait a minute and try again.");
    return await work();
  } finally {
    if (locked) await db.query("SELECT pg_advisory_unlock(hashtextextended($1, 5))", ["import:" + branchId]).catch(() => { broken = true; });
    db.release(broken);
  }
}

/** Whole families stay in the same group, so a stop halfway rarely splits one. */
function inGroups(rows: MemberRow[]): MemberRow[][] {
  const families = [...Map.groupBy(rows, (r) => r.familyCode?.trim().toLowerCase().replace(/\s+/g, " ") ?? `row ${r.row}`).values()], groups: MemberRow[][] = [];
  for (const f of families) { const last = groups.at(-1); if (last && last.length + f.length <= CHUNK) last.push(...f); else groups.push([...f]); }
  return groups;
}

export async function runImport(o: { pool: pg.Pool; ca: ChurchApps; branchId: string; actorId: string; csv: string; skipProblems: boolean }) {
  const { pool, ca, branchId, actorId } = o, sha = createHash("sha256").update(o.csv).digest("hex");
  return withBranchLock(pool, branchId, async () => {
    const earlier = (await pool.query(`SELECT ${IMPORT}, churchapps_batch_id AS batch FROM member_imports WHERE branch_id = $1 AND file_sha256 = $2 AND status IN ('RUNNING','DONE')`, [branchId, sha])).rows[0];
    if (earlier?.status === "DONE") { const { batch: _batch, ...rest } = earlier; return { ...rest, alreadyImported: true }; }

    // When an import stopped halfway, the people it did save are recognised by their key and not saved again.
    const people = await ca.people(), prefix = earlier ? keyPrefix(earlier.id) : null;
    const saved = new Map(prefix ? people.filter((p) => p.importKey?.startsWith(prefix)).map((p) => [Number(p.importKey!.slice(prefix.length)), p]) : []);
    const savedIds = new Set([...saved.values()].map((p) => p.id));
    const check = checkFile(o.csv, people.filter((p) => !savedIds.has(p.id)).map(asExisting));
    if (!earlier && check.problems.length && !o.skipProblems) throw new HttpError(400, "Some rows have problems. Fix them, or choose to import only the ready rows.");
    if (!earlier && !check.ready.length) throw new HttpError(400, "No rows are ready to import.");

    const importId: string = earlier?.id ?? await transaction(pool, async (db) => {
      const id = (await db.query("INSERT INTO member_imports (branch_id, file_sha256, total_rows, ready_rows, started_by) VALUES ($1,$2,$3,$4,$5) RETURNING id", [branchId, sha, check.total, check.ready.length, actorId])).rows[0].id;
      await audit(db, { actorId, action: "import.started", entity: "member_import", entityId: id, branchId, after: { totalRows: check.total, readyRows: check.ready.length } });
      return id;
    });
    let batch: string | null = earlier?.batch ?? null;
    if (!batch) {
      batch = await ca.startBatch("CGMI import " + importId);
      await pool.query("UPDATE member_imports SET churchapps_batch_id = $2 WHERE id = $1", [importId, batch]);
    }

    for (const group of inGroups(check.ready)) {
      const todo = group.filter((r) => !saved.has(r.row));
      if (todo.length) {
        const familyOf = (r: MemberRow) => r.familyCode?.trim().toLowerCase().replace(/\s+/g, " ") ?? `row ${r.row}`;
        const homes = new Map<string, string>();
        for (const r of group) { const h = saved.get(r.row)?.householdId; if (h) homes.set(familyOf(r), h); }
        const fresh = [...new Set(todo.map(familyOf))].filter((f) => !homes.has(f));
        // One at a time: ChurchApps does not promise to answer a list in the same order.
        for (const f of fresh) {
          const head = group.find((r) => familyOf(r) === f && r.familyRole === "Head") ?? group.find((r) => familyOf(r) === f)!;
          homes.set(f, (await ca.saveHouseholds([{ name: head.lastName }], batch))[0]!.id);
        }
        const result = await ca.savePeople(todo.map((r) => ({
          name: { first: r.firstName, last: r.lastName }, contactInfo: r.phone ? { mobilePhone: r.phone } : {}, birthDate: r.birthDate ?? undefined, gender: r.gender ?? undefined, maritalStatus: r.maritalStatus ?? undefined,
          membershipStatus: r.membershipStatus, householdId: homes.get(familyOf(r)), householdRole: r.familyRole, importKey: keyPrefix(importId) + r.row
        })), batch);
        for (const p of result) saved.set(Number(p.importKey?.slice(keyPrefix(importId).length)), p);
        if (todo.some((r) => !saved.has(r.row))) throw new HttpError(502, "ChurchApps did not confirm every person. Please try again; nobody will be added twice.");
      }
      await transaction(pool, async (db) => {
        for (const r of group) for (const [kind, granted] of [["STORAGE", true], ["SMS", r.sms], ["WHATSAPP", r.whatsapp]] as const)
          await db.query(`INSERT INTO consents (branch_id, churchapps_person_id, kind, granted, wording_version, obtained_on, guardian_name, import_id, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
            ON CONFLICT (import_id, churchapps_person_id, kind) WHERE import_id IS NOT NULL DO NOTHING`, [branchId, saved.get(r.row)!.id, kind, granted, WORDING_VERSION, r.consentDate, r.guardianName, importId, actorId]);
        await db.query("UPDATE member_imports SET imported_rows = (SELECT count(DISTINCT churchapps_person_id) FROM consents WHERE import_id = $1) WHERE id = $1", [importId]);
      });
    }
    return transaction(pool, async (db) => {
      const done = (await db.query(`UPDATE member_imports SET status = 'DONE', finished_at = now() WHERE id = $1 RETURNING ${IMPORT}`, [importId])).rows[0];
      await audit(db, { actorId, action: "import.finished", entity: "member_import", entityId: importId, branchId, after: { importedRows: done.importedRows } });
      return done;
    });
  });
}

/** ChurchApps' undo deletes the people for good, so it is only for a mistake noticed soon after. */
export async function undoImport(o: { pool: pg.Pool; ca: ChurchApps; branchId: string; actorId: string; importId: string }) {
  const { pool, ca, branchId, actorId, importId } = o;
  return withBranchLock(pool, branchId, async () => {
    const row = (await pool.query("SELECT status, churchapps_batch_id AS batch, started_at < now() - make_interval(hours => $3) AS late FROM member_imports WHERE id = $1 AND branch_id = $2", [importId, branchId, UNDO_HOURS])).rows[0];
    if (!row) throw new HttpError(404, "Not found.");
    if (row.status === "UNDONE" || row.status === "PARTLY_UNDONE") throw new HttpError(409, "This import has already been undone.");
    if (row.late) throw new HttpError(409, `An import can only be undone within ${UNDO_HOURS} hours.`);
    const mine = (p: CaPerson) => !!p.importKey?.startsWith(keyPrefix(importId));
    const people = await ca.people(), homes = new Set(people.filter(mine).map((p) => p.householdId));
    if (people.some((p) => !mine(p) && homes.has(p.householdId))) throw new HttpError(409, "Someone else has since been added to an imported family. Move them out first.");
    if (row.batch) {
      await ca.finishBatch(row.batch).catch(() => undefined); // already finished if an earlier undo stopped halfway
      if (people.some(mine)) await ca.undoBatch(row.batch);
    }
    const left = (await ca.people()).filter(mine).length;
    return transaction(pool, async (db) => {
      const after = (await db.query(`UPDATE member_imports SET status = $2, undone_by = $3, undone_at = now() WHERE id = $1 RETURNING ${IMPORT}`, [importId, left ? "PARTLY_UNDONE" : "UNDONE", actorId])).rows[0];
      await audit(db, { actorId, action: "import.undone", entity: "member_import", entityId: importId, branchId, before: { status: row.status }, after: { status: after.status, peopleLeft: left } });
      return { ...after, peopleLeft: left };
    });
  });
}
