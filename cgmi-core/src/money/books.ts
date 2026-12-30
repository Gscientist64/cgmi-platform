import type pg from "pg";
import { HttpError } from "../access.ts";
import { audit } from "../db.ts";
import { today } from "../members/check.ts";

type Db = Pick<pg.ClientBase, "query">;
/** Above zero is a debit, below zero a credit. Whole kobo. */
export interface Line { account: string; amountKobo: number }
export interface Entry { id: string; branchId: string; heldOn: string; kind: "INCOME" | "EXPENSE" | "TRANSFER" | "JOURNAL" | "REVERSAL"; fund: string; description: string; reverses?: string; lines: Line[]; by: string }
export interface Account { code: string; name: string; kind: "ASSET" | "LIABILITY" | "EQUITY" | "INCOME" | "EXPENSE"; isMoney: boolean }

/** Sums of kobo come from PostgreSQL as text. Beyond this JavaScript would round, so it stops instead. */
export function kobo(v: string | number | null): number {
  const n = Number(v ?? 0);
  if (!Number.isSafeInteger(n)) throw new Error("An amount is too large");
  return n;
}
export const accountList = async (db: Db): Promise<Account[]> => (await db.query(`SELECT code, name, kind, is_money AS "isMoney" FROM accounts WHERE active ORDER BY code`)).rows;
export const closedTo = async (db: Db, branchId: string): Promise<string | null> => (await db.query("SELECT closed_to::text AS day FROM book_closings WHERE branch_id = $1 ORDER BY id DESC LIMIT 1", [branchId])).rows[0]?.day ?? null;

/** One change to a branch's books at a time, so entry numbers have no gaps and nothing slips in behind a closing. */
export const lockBooks = (db: Db, branchId: string) => db.query("SELECT pg_advisory_xact_lock(hashtextextended('books-' || $1, 5))", [branchId]);
export async function requireOpenDay(db: Db, branchId: string, day: string) {
  if (day > today()) throw new HttpError(400, "The date is in the future.");
  const closed = await closedTo(db, branchId);
  if (closed && day <= closed) throw new HttpError(409, `The books are closed up to ${closed.split("-").reverse().join("/")}. Use a later date.`);
}

/** The only way anything enters the books. Call with the books locked. The database itself refuses sides that are not equal, and any later change. */
export async function postEntry(db: pg.ClientBase, e: Entry): Promise<number> {
  await requireOpenDay(db, e.branchId, e.heldOn);
  const known = new Map((await accountList(db)).map((a) => [a.code, a]));
  if (e.lines.some((l) => !known.has(l.account))) throw new HttpError(400, "Choose accounts from the list.");
  if (e.lines.length < 2 || e.lines.reduce((sum, l) => sum + BigInt(l.amountKobo), 0n) !== 0n) throw new HttpError(400, "The two sides must be equal.");
  if (!(await db.query("SELECT 1 FROM funds WHERE id = $1", [e.fund])).rowCount) throw new HttpError(400, "Choose a fund from the list.");
  const { number } = (await db.query("INSERT INTO journal_entries (id, branch_id, number, held_on, kind, fund, description, reverses, posted_by) SELECT $1, $2, coalesce(max(number), 0) + 1, $3, $4, $5, $6, $7, $8 FROM journal_entries WHERE branch_id = $2 RETURNING number",
    [e.id, e.branchId, e.heldOn, e.kind, e.fund, e.description, e.reverses ?? null, e.by])).rows[0];
  await db.query("INSERT INTO journal_lines (entry_id, branch_id, account, amount_kobo) SELECT $1, $2, * FROM unnest($3::text[], $4::bigint[])", [e.id, e.branchId, e.lines.map((l) => l.account), e.lines.map((l) => l.amountKobo)]);
  const { branchId, by, ...after } = e;
  await audit(db, { actorId: by, action: e.kind === "REVERSAL" ? "entry.reversed" : "entry.posted", entity: "journal_entry", entityId: e.id, branchId, after: { ...after, number, currency: "NGN" } });
  return number;
}
