import express, { type Request, type Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { CAN, HttpError, mayIn, requireBranch, requireOpenBranch, requireRole, type Role } from "../access.ts";
import { audit, transaction } from "../db.ts";
import { today } from "../members/check.ts";
import { notify } from "../notices/notify.ts";
import { type Account, accountList, closedTo, type Entry, kobo, lockBooks, postEntry, requireOpenDay } from "./books.ts";

const id = z.uuid(), day = z.iso.date(), code = z.string().regex(/^[1-5]\d{3}$/), fund = z.string().regex(/^[A-Z]{3,20}$/);
/** Whole kobo, up to ten billion naira. */
const amount = z.number().int().min(1).max(1_000_000_000_000);
const words = (max: number) => z.string().trim().min(1).max(max);
const newExpense = z.strictObject({ id, spentOn: day, account: code, paidFrom: code, fund, amountKobo: amount, payee: words(120), description: words(300), receiptNo: words(60).nullable() });
const newIncome = z.strictObject({ id, heldOn: day, into: code, fund, description: words(300), lines: z.array(z.strictObject({ account: code, amountKobo: amount })).min(1).max(20) });
const newTransfer = z.strictObject({ id, heldOn: day, from: code, to: code, fund, amountKobo: amount, description: words(300) });
const newJournal = z.strictObject({ id, heldOn: day, fund, description: words(300), lines: z.array(z.strictObject({ account: code, side: z.enum(["DEBIT", "CREDIT"]), amountKobo: amount })).min(2).max(40) });
const period = z.object({ from: day.optional(), to: day.optional() }).transform((q) => ({ to: q.to ?? today(), from: q.from ?? (q.to ?? today()).slice(0, 4) + "-01-01" })).refine((q) => q.from <= q.to);

const naira = (n: number) => "₦" + (n / 100).toLocaleString("en-NG", { minimumFractionDigits: 2 });
/** Spreadsheets run text that starts with these as a formula. */
const cell = (v: unknown) => { const s = String(v ?? ""); return `"${(/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? "'" + s : s).replaceAll('"', '""')}"`; };
const plain = (n: number) => `${n < 0 ? "-" : ""}${Math.floor(Math.abs(n) / 100)}.${String(Math.abs(n) % 100).padStart(2, "0")}`;

export function moneyRoutes(pool: pg.Pool): Router {
  const router = express.Router();
  const readable = async (req: Request) => { const branchId = id.parse(req.params.branchId); return { branchId, unit: await requireBranch(pool, req.user, branchId, CAN.readMoney) }; };
  const open = async (req: Request, roles: Role[]) => { const branchId = id.parse(req.params.branchId); await requireOpenBranch(pool, req.user, branchId, roles); return branchId; };
  const pick = (accounts: Account[], wanted: string, fits: (a: Account) => boolean, problem: string) => { const a = accounts.find((x) => x.code === wanted); if (!a || !fits(a)) throw new HttpError(400, problem); return a; };
  const balances = async (branchId: string, from: string | null, to: string) => new Map((await pool.query("SELECT l.account, sum(l.amount_kobo) AS total FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.branch_id = $1 AND ($2::date IS NULL OR e.held_on >= $2) AND e.held_on <= $3 GROUP BY l.account", [branchId, from, to])).rows.map((r) => [r.account as string, kobo(r.total)]));
  /** Posts once, however often it is sent. */
  const post = (req: Request, make: (db: pg.PoolClient, accounts: Account[]) => Promise<Omit<Entry, "by"> > | Omit<Entry, "by">) => transaction(pool, async (db) => {
    const e = await make(db, await accountList(db));
    await lockBooks(db, e.branchId);
    const sent = (await db.query("SELECT branch_id, posted_by, number FROM journal_entries WHERE id = $1", [e.id])).rows[0];
    if (sent) { if (sent.branch_id === e.branchId && sent.posted_by === req.user.id) return { status: 200, number: sent.number as number }; throw new HttpError(409, "This already exists."); }
    return { status: 201, number: await postEntry(db, { ...e, by: req.user.id }) };
  });

  router.get("/branches/:branchId/money", async (req, res) => {
    const { branchId, unit } = await readable(req), now = today(), can = async (roles: Role[]) => unit.active && (await mayIn(pool, req.user, branchId, roles));
    const [accounts, funds, all, month, closed, waiting, byFund] = await Promise.all([
      accountList(pool), pool.query("SELECT id, name FROM funds ORDER BY id <> 'GENERAL', name"), balances(branchId, null, now), balances(branchId, now.slice(0, 8) + "01", now), closedTo(pool, branchId),
      pool.query("SELECT count(*)::int AS n FROM expenses WHERE branch_id = $1 AND status = 'WAITING'", [branchId]),
      pool.query("SELECT e.fund, sum(l.amount_kobo) AS total FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.code = l.account WHERE l.branch_id = $1 AND a.is_money GROUP BY e.fund", [branchId])
    ]);
    const sum = (from: Map<string, number>, kind: string) => accounts.filter((a) => a.kind === kind).reduce((n, a) => n + (from.get(a.code) ?? 0), 0);
    res.json({
      accounts, currency: "NGN", closedTo: closed, waiting: waiting.rows[0].n,
      money: accounts.filter((a) => a.isMoney).map((a) => ({ code: a.code, name: a.name, amountKobo: all.get(a.code) ?? 0 })),
      funds: funds.rows.map((f) => ({ ...f, amountKobo: kobo(byFund.rows.find((r) => r.fund === f.id)?.total) })),
      month: { incomeKobo: -sum(month, "INCOME") || 0, expenseKobo: sum(month, "EXPENSE") },
      can: { ask: await can(CAN.askExpense), approve: await can(CAN.approveMoney), record: await can(CAN.recordMoney), budget: await can(CAN.setBudget) }
    });
  });

  // Expenses
  router.get("/branches/:branchId/expenses", async (req, res) => {
    const { branchId } = await readable(req);
    const { rows } = await pool.query(`SELECT x.id, x.spent_on::text AS "spentOn", a.name AS "accountName", m.name AS "paidFromName", f.name AS "fundName", x.amount_kobo AS "amountKobo", x.payee, x.description, x.receipt_no AS "receiptNo", x.status, x.reason,
        r.display_name AS "requestedBy", x.requested_by = $2 AS mine, d.display_name AS "decidedBy", EXISTS (SELECT 1 FROM journal_entries v WHERE v.reverses = x.entry_id) AS reversed
      FROM expenses x JOIN accounts a ON a.code = x.account JOIN accounts m ON m.code = x.paid_from JOIN funds f ON f.id = x.fund JOIN users r ON r.id = x.requested_by LEFT JOIN users d ON d.id = x.decided_by
      WHERE x.branch_id = $1 ORDER BY x.status <> 'WAITING', x.spent_on DESC, x.requested_at DESC LIMIT 100`, [branchId, req.user.id]);
    res.json(rows.map((r) => ({ ...r, amountKobo: kobo(r.amountKobo) })));
  });
  router.post("/branches/:branchId/expenses", async (req, res) => {
    const branchId = await open(req, CAN.askExpense), b = newExpense.parse(req.body);
    const status = await transaction(pool, async (db) => {
      const accounts = await accountList(db);
      const what = pick(accounts, b.account, (a) => !a.isMoney && ["EXPENSE", "ASSET", "LIABILITY"].includes(a.kind), "Choose what the money was for.");
      pick(accounts, b.paidFrom, (a) => a.isMoney, "Choose where the money came from.");
      await requireOpenDay(db, branchId, b.spentOn);
      const row = (await db.query("INSERT INTO expenses (id, branch_id, spent_on, account, paid_from, fund, amount_kobo, payee, description, receipt_no, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING id", [b.id, branchId, b.spentOn, b.account, b.paidFrom, b.fund, b.amountKobo, b.payee, b.description, b.receiptNo, req.user.id])).rows[0];
      if (!row) {
        if ((await db.query("SELECT 1 FROM expenses WHERE id = $1 AND branch_id = $2 AND requested_by = $3", [b.id, branchId, req.user.id])).rowCount) return 200;
        throw new HttpError(409, "This already exists.");
      }
      await audit(db, { actorId: req.user.id, action: "expense.asked", entity: "expense", entityId: b.id, branchId, after: { ...b, status: "WAITING", currency: "NGN" } });
      await notify(db, { unitId: branchId, roles: CAN.approveMoney, title: "An expense needs approval", body: `${naira(b.amountKobo)} for ${what.name}. Open the app to decide.`, link: "cgmi/expenses", by: req.user.id });
      return 201;
    });
    res.status(status).json({ id: b.id });
  });
  router.post("/branches/:branchId/expenses/:id/decide", async (req, res) => {
    const branchId = await open(req, CAN.approveMoney), expenseId = id.parse(req.params.id);
    const b = z.discriminatedUnion("approve", [z.strictObject({ approve: z.literal(true) }), z.strictObject({ approve: z.literal(false), reason: words(300) })]).parse(req.body);
    await transaction(pool, async (db) => {
      await lockBooks(db, branchId);
      const x = (await db.query("SELECT id, spent_on::text AS spent_on, account, paid_from, fund, amount_kobo, payee, description, status, requested_by FROM expenses WHERE id = $1 AND branch_id = $2 FOR UPDATE", [expenseId, branchId])).rows[0];
      if (!x) throw new HttpError(404, "Not found.");
      if (x.status !== "WAITING") throw new HttpError(409, "Someone has already decided this one.");
      if (x.requested_by === req.user.id) throw new HttpError(403, "Someone else must decide on an expense you asked for.");
      let entryId: string | null = null;
      if (b.approve) {
        entryId = crypto.randomUUID();
        await postEntry(db, { id: entryId, branchId, heldOn: x.spent_on, kind: "EXPENSE", fund: x.fund, description: `${x.payee}: ${x.description}`.slice(0, 300), lines: [{ account: x.account, amountKobo: kobo(x.amount_kobo) }, { account: x.paid_from, amountKobo: -kobo(x.amount_kobo) }], by: req.user.id });
      }
      const status = b.approve ? "APPROVED" : "DECLINED", reason = b.approve ? null : b.reason;
      await db.query("UPDATE expenses SET status = $2, reason = $3, entry_id = $4, decided_by = $5, decided_at = now() WHERE id = $1", [expenseId, status, reason, entryId, req.user.id]);
      await audit(db, { actorId: req.user.id, action: "expense.decided", entity: "expense", entityId: expenseId, branchId, before: { status: "WAITING" }, after: { status, reason, entryId } });
      await notify(db, { unitId: branchId, userIds: [x.requested_by], title: b.approve ? "Your expense was approved" : "Your expense was declined", body: `${naira(kobo(x.amount_kobo))} for ${x.payee}.${reason ? " Reason: " + reason : ""}`, link: "cgmi/expenses", by: req.user.id });
    });
    res.json({ ok: true });
  });

  // The books
  router.post("/branches/:branchId/income", async (req, res) => {
    const branchId = await open(req, CAN.recordMoney), b = newIncome.parse(req.body);
    const r = await post(req, (_db, accounts) => {
      pick(accounts, b.into, (a) => a.isMoney, "Choose where the money went.");
      for (const l of b.lines) pick(accounts, l.account, (a) => a.kind === "INCOME", "Choose what the money was given for.");
      return { id: b.id, branchId, heldOn: b.heldOn, kind: "INCOME", fund: b.fund, description: b.description, lines: [{ account: b.into, amountKobo: b.lines.reduce((n, l) => n + l.amountKobo, 0) }, ...b.lines.map((l) => ({ account: l.account, amountKobo: -l.amountKobo }))] };
    });
    res.status(r.status).json({ id: b.id, number: r.number });
  });
  router.post("/branches/:branchId/transfers", async (req, res) => {
    const branchId = await open(req, CAN.recordMoney), b = newTransfer.parse(req.body);
    const r = await post(req, (_db, accounts) => {
      for (const c of [b.from, b.to]) pick(accounts, c, (a) => a.isMoney, "Choose two cash or bank accounts.");
      if (b.from === b.to) throw new HttpError(400, "Choose two different accounts.");
      return { id: b.id, branchId, heldOn: b.heldOn, kind: "TRANSFER", fund: b.fund, description: b.description, lines: [{ account: b.to, amountKobo: b.amountKobo }, { account: b.from, amountKobo: -b.amountKobo }] };
    });
    res.status(r.status).json({ id: b.id, number: r.number });
  });
  /** For opening balances, bills and corrections. Money may not leave this way, or one person could get round approval. */
  router.post("/branches/:branchId/journals", async (req, res) => {
    const branchId = await open(req, CAN.recordMoney), b = newJournal.parse(req.body);
    const r = await post(req, (_db, accounts) => {
      if (b.lines.some((l) => l.side === "CREDIT" && accounts.find((a) => a.code === l.account)?.isMoney)) throw new HttpError(400, "Record money going out under Expenses, so a second person approves it.");
      return { id: b.id, branchId, heldOn: b.heldOn, kind: "JOURNAL", fund: b.fund, description: b.description, lines: b.lines.map((l) => ({ account: l.account, amountKobo: l.side === "DEBIT" ? l.amountKobo : -l.amountKobo })) };
    });
    res.status(r.status).json({ id: b.id, number: r.number });
  });
  router.post("/branches/:branchId/entries/:id/reverse", async (req, res) => {
    const branchId = await open(req, CAN.approveMoney), entryId = id.parse(req.params.id), b = z.strictObject({ id, reason: words(200) }).parse(req.body);
    const r = await post(req, async (db) => {
      const e = (await db.query("SELECT number, kind, fund, posted_by FROM journal_entries WHERE id = $1 AND branch_id = $2", [entryId, branchId])).rows[0];
      if (!e) throw new HttpError(404, "Not found.");
      if (e.kind === "REVERSAL") throw new HttpError(409, "This entry already takes another one back.");
      if ((await db.query("SELECT 1 FROM journal_entries WHERE reverses = $1 AND id <> $2", [entryId, b.id])).rowCount) throw new HttpError(409, "This entry has already been taken back.");
      const lines = (await db.query("SELECT l.account, l.amount_kobo, a.is_money FROM journal_lines l JOIN accounts a ON a.code = l.account WHERE l.entry_id = $1 ORDER BY l.id", [entryId])).rows;
      if (e.posted_by === req.user.id && lines.some((l) => l.is_money && kobo(l.amount_kobo) > 0)) throw new HttpError(403, "Someone else must take back money that you recorded.");
      return { id: b.id, branchId, heldOn: today(), kind: "REVERSAL", fund: e.fund, description: `Takes back entry ${e.number}: ${b.reason}`, reverses: entryId, lines: lines.map((l) => ({ account: l.account, amountKobo: -kobo(l.amount_kobo) })) };
    });
    res.status(r.status).json({ id: b.id, number: r.number });
  });

  const entries = async (branchId: string, from: string, to: string, account: string | null, limit: number) => {
    const { rows } = await pool.query(`SELECT e.id, e.number, e.held_on::text AS "heldOn", e.kind, f.name AS "fundName", e.description, u.display_name AS "postedBy", r.number AS "reversedBy",
        (SELECT json_agg(json_build_object('account', l.account, 'name', a.name, 'amountKobo', l.amount_kobo) ORDER BY l.id) FROM journal_lines l JOIN accounts a ON a.code = l.account WHERE l.entry_id = e.id) AS lines
      FROM journal_entries e JOIN users u ON u.id = e.posted_by JOIN funds f ON f.id = e.fund LEFT JOIN journal_entries r ON r.reverses = e.id
      WHERE e.branch_id = $1 AND e.held_on BETWEEN $2 AND $3 AND ($4::text IS NULL OR EXISTS (SELECT 1 FROM journal_lines l WHERE l.entry_id = e.id AND l.account = $4)) ORDER BY e.held_on DESC, e.number DESC LIMIT $5`, [branchId, from, to, account, limit]);
    return rows as { id: string; number: number; heldOn: string; kind: string; fundName: string; description: string; postedBy: string; reversedBy: number | null; lines: { account: string; name: string; amountKobo: number }[] }[];
  };
  router.get("/branches/:branchId/entries", async (req, res) => {
    const { branchId } = await readable(req), { from, to } = period.parse(req.query), { account } = z.object({ account: code.optional() }).parse(req.query);
    res.json(await entries(branchId, from, to, account ?? null, 100));
  });
  router.get("/branches/:branchId/entries.csv", async (req, res) => {
    const { branchId } = await readable(req), { from, to } = period.parse(req.query), all = await entries(branchId, from, to, null, 20_001);
    if (all.length > 20_000) throw new HttpError(400, "Choose a shorter period.");
    const rows = all.reverse().flatMap((e) => e.lines.map((l) => [e.number, e.heldOn.split("-").reverse().join("/"), e.kind, e.fundName, e.description, l.account, l.name, l.amountKobo > 0 ? plain(l.amountKobo) : "", l.amountKobo < 0 ? plain(-l.amountKobo) : "", e.postedBy]));
    await audit(pool as unknown as pg.ClientBase, { actorId: req.user.id, action: "entries.exported", entity: "journal_entry", entityId: branchId, branchId, after: { from, to, entries: all.length } });
    res.type("text/csv").attachment(`accounts-${from}-to-${to}.csv`).send("\ufeff" + [["Number", "Date", "Kind", "Fund", "Description", "Account", "Account name", "Debit (NGN)", "Credit (NGN)", "Posted by"], ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n");
  });

  /** Income and spending for a period, and what the branch owns and owes on its last day. Always worked out from the entries. */
  router.get("/branches/:branchId/statements", async (req, res) => {
    const { branchId } = await readable(req), { from, to } = period.parse(req.query);
    const [accounts, during, upTo] = await Promise.all([accountList(pool), balances(branchId, from, to), balances(branchId, null, to)]);
    const rows = (kind: Account["kind"], of: Map<string, number>, sign: 1 | -1) => accounts.filter((a) => a.kind === kind && of.get(a.code)).map((a) => ({ code: a.code, name: a.name, amountKobo: sign * of.get(a.code)! }));
    const sum = (list: { amountKobo: number }[]) => list.reduce((n, r) => n + r.amountKobo, 0);
    const income = rows("INCOME", during, -1), expense = rows("EXPENSE", during, 1), assets = rows("ASSET", upTo, 1), liabilities = rows("LIABILITY", upTo, -1), opening = rows("EQUITY", upTo, -1);
    const surplus = sum(rows("INCOME", upTo, -1)) - sum(rows("EXPENSE", upTo, 1));
    res.json({
      from, to, income, expense, incomeKobo: sum(income), expenseKobo: sum(expense), surplusKobo: sum(income) - sum(expense),
      assets, liabilities, opening, assetsKobo: sum(assets), liabilitiesKobo: sum(liabilities), openingKobo: sum(opening), keptKobo: surplus, balanced: sum(assets) === sum(liabilities) + sum(opening) + surplus,
      trial: accounts.filter((a) => upTo.get(a.code)).map((a) => ({ code: a.code, name: a.name, debitKobo: Math.max(0, upTo.get(a.code)!), creditKobo: Math.max(0, -upTo.get(a.code)!) }))
    });
  });

  router.post("/branches/:branchId/book-closings", async (req, res) => {
    const branchId = await open(req, CAN.approveMoney), b = z.strictObject({ closedTo: day }).parse(req.body);
    if (b.closedTo > today()) throw new HttpError(400, "The date is in the future.");
    await transaction(pool, async (db) => {
      await lockBooks(db, branchId);
      const before = await closedTo(db, branchId);
      if (before === b.closedTo) return;
      const waiting = (await db.query("SELECT 1 FROM expenses WHERE branch_id = $1 AND status = 'WAITING' AND spent_on <= $2", [branchId, b.closedTo])).rowCount;
      if (waiting) throw new HttpError(409, "Decide the waiting expenses up to that day first.");
      await db.query("INSERT INTO book_closings (branch_id, closed_to, closed_by) VALUES ($1,$2,$3)", [branchId, b.closedTo, req.user.id]);
      await audit(db, { actorId: req.user.id, action: "books.closed", entity: "book_closing", entityId: branchId, branchId, before: { closedTo: before }, after: b });
    });
    res.json(b);
  });

  // Budget: one amount a year for each kind of income and spending
  const year = z.coerce.number().int().min(2020).max(2100);
  router.get("/branches/:branchId/budget", async (req, res) => {
    const { branchId } = await readable(req), y = year.parse(req.query.year ?? today().slice(0, 4));
    const [accounts, actual, planned] = await Promise.all([accountList(pool), balances(branchId, y + "-01-01", y + "-12-31"), pool.query("SELECT account, amount_kobo FROM budgets WHERE branch_id = $1 AND year = $2", [branchId, y])]);
    const plan = new Map(planned.rows.map((r) => [r.account as string, kobo(r.amount_kobo)]));
    res.json({ year: y, rows: accounts.filter((a) => a.kind === "INCOME" || a.kind === "EXPENSE").map((a) => ({ code: a.code, name: a.name, kind: a.kind, budgetKobo: plan.get(a.code) ?? null, actualKobo: (a.kind === "INCOME" ? -1 : 1) * (actual.get(a.code) ?? 0) || 0 })) });
  });
  router.post("/branches/:branchId/budget", async (req, res) => {
    const branchId = await open(req, CAN.setBudget), b = z.strictObject({ year, account: code, amountKobo: z.number().int().min(0).max(100_000_000_000_000), was: z.number().int().nullable() }).parse(req.body);
    await transaction(pool, async (db) => {
      await lockBooks(db, branchId);
      pick(await accountList(db), b.account, (a) => a.kind === "INCOME" || a.kind === "EXPENSE", "Choose a kind of income or spending.");
      const old = (await db.query("SELECT amount_kobo FROM budgets WHERE branch_id = $1 AND year = $2 AND account = $3", [branchId, b.year, b.account])).rows[0], before = old ? kobo(old.amount_kobo) : null;
      if (before === b.amountKobo) return;
      if (before !== b.was) throw new HttpError(409, "Someone else has just changed this budget. Check it, then try again.");
      await db.query("INSERT INTO budgets (branch_id, year, account, amount_kobo, updated_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (branch_id, year, account) DO UPDATE SET amount_kobo = $4, updated_by = $5, updated_at = now()", [branchId, b.year, b.account, b.amountKobo, req.user.id]);
      await audit(db, { actorId: req.user.id, action: "budget.changed", entity: "budget", entityId: branchId, branchId, before: { year: b.year, account: b.account, amountKobo: before }, after: { year: b.year, account: b.account, amountKobo: b.amountKobo } });
    });
    res.json({ ok: true });
  });

  /** Every branch the user oversees, side by side. */
  router.get("/reports/money", async (req, res) => {
    requireRole(req.user, CAN.readDashboard);
    const { from, to } = period.parse(req.query);
    const { rows } = await pool.query(`SELECT u.id, u.name,
        coalesce(-sum(l.amount_kobo) FILTER (WHERE a.kind = 'INCOME' AND e.held_on >= $3), 0) AS income, coalesce(sum(l.amount_kobo) FILTER (WHERE a.kind = 'EXPENSE' AND e.held_on >= $3), 0) AS expense, coalesce(sum(l.amount_kobo) FILTER (WHERE a.is_money), 0) AS money
      FROM units u LEFT JOIN journal_entries e ON e.branch_id = u.id AND e.held_on <= $4 LEFT JOIN journal_lines l ON l.entry_id = e.id LEFT JOIN accounts a ON a.code = l.account
      WHERE u.level = 'BRANCH' AND u.id IN (SELECT allowed_units($1, $2)) GROUP BY u.id HAVING u.active OR count(e.id) > 0 ORDER BY u.name`, [req.user.id, CAN.readDashboard, from, to]);
    const branches = rows.map((r) => ({ id: r.id, name: r.name, incomeKobo: kobo(r.income), expenseKobo: kobo(r.expense), moneyKobo: kobo(r.money) }));
    const total = (k: "incomeKobo" | "expenseKobo" | "moneyKobo") => branches.reduce((n, b) => n + b[k], 0);
    res.json({ from, to, total: { incomeKobo: total("incomeKobo"), expenseKobo: total("expenseKobo"), moneyKobo: total("moneyKobo") }, branches });
  });
  return router;
}
