import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { today } from "../src/members/check.ts";
import { setup, token } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>, A: string, B: string, jwt: Record<string, string> = {};
const day = today();
before(async () => {
  t = await setup(); A = `/branches/${t.units.a}`; B = `/branches/${t.units.b}`;
  for (const r of ["BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"]) { await t.grant(r, t.units.a, r); await t.grant(r + "-b", t.units.b, r); jwt[r] = await token(r); jwt[r + "-b"] = await token(r + "-b"); }
  await t.grant("overseer", t.units.south, "REGIONAL_OVERSEER"); jwt.overseer = await token("overseer");
  await t.grant("north", t.units.north, "REGIONAL_OVERSEER"); jwt.north = await token("north");
});
after(() => t.close());
const income = (o: object = {}) => ({ id: randomUUID(), heldOn: day, into: "1000", fund: "GENERAL", description: "First service", lines: [{ account: "4000", amountKobo: 5_000_050 }, { account: "4010", amountKobo: 2_500_000 }], ...o });
const expense = (o: object = {}) => ({ id: randomUUID(), spentOn: day, account: "5020", paidFrom: "1000", fund: "GENERAL", amountKobo: 1_000_025, payee: "Demo Fuel", description: "Diesel", receiptNo: null, ...o });
const journal = (o: object = {}) => ({ id: randomUUID(), heldOn: day, fund: "GENERAL", description: "Opening balance", lines: [{ account: "1010", side: "DEBIT", amountKobo: 9_000 }, { account: "3000", side: "CREDIT", amountKobo: 9_000 }], ...o });
const transfer = (o: object = {}) => ({ id: randomUUID(), heldOn: day, from: "1000", to: "1010", fund: "GENERAL", amountKobo: 1_000, description: "To bank", ...o });
const post = (path: string, who: string | undefined, body?: unknown, at = A) => t.call("POST", at + path, who, body);
const cash = async (at = A, who = jwt.BRANCH_PASTOR) => (await t.call("GET", at + "/money", who)).body.money.find((m: any) => m.code === "1000").amountKobo;

describe("expenses with approval", () => {
  it("one person asks, another approves, and only then does the money move, once", async () => {
    const start = await cash(), x = expense();
    assert.deepEqual((await Promise.all([1, 2].map(() => post("/expenses", jwt.FINANCE_OFFICER, x)))).map((r) => r.status).sort(), [200, 201]); assert.equal(await cash(), start);
    const go = await Promise.all([jwt.BRANCH_PASTOR, jwt.BRANCH_ADMIN].map((w) => post(`/expenses/${x.id}/decide`, w, { approve: true }))); assert.deepEqual(go.map((r) => r.status).sort(), [200, 409]);
    assert.equal(await cash(), start - 1_000_025);
    assert.deepEqual((await t.owner.query("SELECT action FROM audit_log WHERE entity_id = $1 ORDER BY id", [x.id])).rows.map((r) => r.action), ["expense.asked", "expense.decided"]);
  });
  it("nobody approves their own, whatever their role, and the database agrees", async () => {
    for (const r of ["BRANCH_PASTOR", "BRANCH_ADMIN"]) { const x = expense(); await post("/expenses", jwt[r], x); assert.equal((await post(`/expenses/${x.id}/decide`, jwt[r], { approve: true })).status, 403); await assert.rejects(t.pool.query("UPDATE expenses SET status = 'DECLINED', reason = 'x', decided_by = requested_by, decided_at = now() WHERE id = $1", [x.id]), { code: "23514" }); }
  });
  it("a declined one needs a reason and never reaches the books", async () => {
    const x = expense(), start = await cash(); await post("/expenses", jwt.FINANCE_OFFICER, x);
    assert.equal((await post(`/expenses/${x.id}/decide`, jwt.BRANCH_ADMIN, { approve: false })).status, 400); assert.equal((await post(`/expenses/${x.id}/decide`, jwt.BRANCH_ADMIN, { approve: false, reason: "No receipt" })).status, 200); assert.equal(await cash(), start);
    await assert.rejects(t.pool.query("UPDATE expenses SET status = 'WAITING', reason = NULL, decided_by = NULL, decided_at = NULL WHERE id = $1", [x.id]), { code: "23514" });
  });
  it("the wrong people are refused", async () => {
    const x = expense(); await post("/expenses", jwt.BRANCH_ADMIN, x);
    for (const r of ["FOLLOW_UP_WORKER", "MEMBER"]) assert.equal((await post("/expenses", jwt[r], expense())).status, 403);
    for (const w of [jwt.FINANCE_OFFICER, jwt.MEMBER, jwt.overseer, t.hqToken]) assert.equal((await post(`/expenses/${x.id}/decide`, w, { approve: true })).status, 403);
    assert.equal((await post(`/expenses/${x.id}/decide`, jwt["BRANCH_PASTOR-b"], { approve: true })).status, 404); assert.equal((await post(`/expenses/${x.id}/decide`, jwt["BRANCH_PASTOR-b"], { approve: true }, B)).status, 404);
  });
  it("refuses amounts that are not whole kobo, and wrong accounts or dates", async () => {
    for (const o of [{ amountKobo: 0 }, { amountKobo: -5 }, { amountKobo: 10.5 }, { amountKobo: "100" }, { amountKobo: 1e13 }, { account: "4000" }, { account: "1010" }, { paidFrom: "5010" }, { spentOn: "2999-01-01" }, { fund: "NOSUCH" }]) assert.equal((await post("/expenses", jwt.BRANCH_ADMIN, expense(o))).status, 400, JSON.stringify(o));
  });
});

describe("the books", () => {
  it("income, transfers and journals post once and keep both sides equal", async () => {
    const start = await cash(), i = income();
    assert.deepEqual((await Promise.all([1, 2, 3].map(() => post("/income", jwt.FINANCE_OFFICER, i)))).map((r) => r.status).sort(), [200, 200, 201]); assert.equal(await cash(), start + 7_500_050);
    assert.equal((await post("/transfers", jwt.BRANCH_ADMIN, transfer())).status, 201); assert.equal(await cash(), start + 7_499_050); assert.equal((await post("/journals", jwt.FINANCE_OFFICER, journal())).status, 201);
    const s = (await t.call("GET", A + "/statements", jwt.BRANCH_PASTOR)).body; assert.equal(s.balanced, true); assert.equal(s.trial.reduce((n: number, r: any) => n + r.debitKobo - r.creditKobo, 0), 0); assert.equal(s.assetsKobo, s.liabilitiesKobo + s.openingKobo + s.keptKobo);
  });
  it("entry numbers have no gaps, even when many post at once", async () => {
    const r = await Promise.all(Array.from({ length: 8 }, () => post("/income", jwt["FINANCE_OFFICER-b"], income(), B))); assert.deepEqual(r.map((x) => x.body.number).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it("money cannot leave through a journal, and sides must be equal", async () => {
    assert.equal((await post("/journals", jwt.BRANCH_ADMIN, journal({ lines: [{ account: "5900", side: "DEBIT", amountKobo: 5 }, { account: "1000", side: "CREDIT", amountKobo: 5 }] }))).status, 400);
    assert.equal((await post("/journals", jwt.BRANCH_ADMIN, journal({ lines: [{ account: "1010", side: "DEBIT", amountKobo: 5 }, { account: "3000", side: "CREDIT", amountKobo: 6 }] }))).status, 400);
    assert.equal((await post("/transfers", jwt.BRANCH_ADMIN, transfer({ to: "5900" }))).status, 400); assert.equal((await post("/income", jwt.BRANCH_ADMIN, income({ lines: [{ account: "5000", amountKobo: 5 }] }))).status, 400);
  });
  it("a posted entry can never be changed or deleted, not even by the database owner, only taken back once", async () => {
    const i = income(), start = await cash(); await post("/income", jwt.FINANCE_OFFICER, i);
    for (const q of ["UPDATE journal_entries SET description = 'x'", "DELETE FROM journal_lines", "UPDATE journal_lines SET amount_kobo = 1", "TRUNCATE journal_lines"]) { await assert.rejects(t.owner.query(q)); await assert.rejects(t.pool.query(q)); }
    await assert.rejects(t.pool.query("INSERT INTO journal_lines (entry_id, branch_id, account, amount_kobo) VALUES ($1,$2,'1000',5)", [i.id, t.units.a]), { code: "23514" });
    await assert.rejects(t.pool.query("INSERT INTO journal_entries (id, branch_id, number, held_on, kind, fund, description, posted_by) SELECT $1, $2, 9999, current_date, 'JOURNAL', 'GENERAL', 'x', id FROM users LIMIT 1", [randomUUID(), t.units.a]), { code: "23514" });
    assert.equal((await post(`/entries/${i.id}/reverse`, jwt.FINANCE_OFFICER, { id: randomUUID(), reason: "Typed wrong" })).status, 403);
    const both = await Promise.all([1, 2].map(() => post(`/entries/${i.id}/reverse`, jwt.BRANCH_ADMIN, { id: randomUUID(), reason: "Typed wrong" }))); assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]); assert.equal(await cash(), start);
  });
  it("nobody alone takes back money they recorded, and other branches cannot reach an entry", async () => {
    const i = income(); await post("/income", jwt.BRANCH_ADMIN, i); const back = (w?: string, at = A) => post(`/entries/${i.id}/reverse`, w, { id: randomUUID(), reason: "x" }, at);
    assert.equal((await back(jwt.BRANCH_ADMIN)).status, 403); assert.equal((await back(jwt["BRANCH_PASTOR-b"])).status, 404); assert.equal((await back(jwt["BRANCH_PASTOR-b"], B)).status, 404); assert.equal((await back(jwt.BRANCH_PASTOR)).status, 201);
  });
  it("only finance people write and only money roles read, each in their own branch", async () => {
    for (const [p, b] of [["/income", income()], ["/transfers", transfer()], ["/journals", journal()]] as const) { for (const w of [jwt.BRANCH_PASTOR, jwt.FOLLOW_UP_WORKER, jwt.MEMBER, jwt.overseer, t.hqToken]) assert.equal((await post(p, w, b)).status, 403, p); assert.equal((await post(p, jwt.FINANCE_OFFICER, b, B)).status, 404); }
    for (const p of ["/money", "/expenses", "/entries", "/entries.csv", "/statements", "/budget"]) {
      for (const r of ["FOLLOW_UP_WORKER", "MEMBER"]) assert.equal((await t.call("GET", A + p, jwt[r])).status, 403, p);
      for (const w of [jwt["FINANCE_OFFICER-b"], jwt.north]) assert.equal((await t.call("GET", A + p, w)).status, 404, p);
      for (const w of [jwt.FINANCE_OFFICER, jwt.overseer, t.hqToken]) assert.equal((await t.call("GET", A + p, w)).status, 200, p);
    }
  });
  it("closed books take nothing on or before that day", async () => {
    assert.equal((await post("/book-closings", jwt["FINANCE_OFFICER-b"], { closedTo: "2026-06-30" }, B)).status, 403);
    const waiting = expense({ spentOn: "2026-06-01" }); await post("/expenses", jwt["BRANCH_ADMIN-b"], waiting, B); assert.equal((await post("/book-closings", jwt["BRANCH_PASTOR-b"], { closedTo: "2026-06-30" }, B)).status, 409);
    await post(`/expenses/${waiting.id}/decide`, jwt["BRANCH_PASTOR-b"], { approve: true }, B); assert.equal((await post("/book-closings", jwt["BRANCH_PASTOR-b"], { closedTo: "2026-06-30" }, B)).status, 200);
    assert.equal((await post("/income", jwt["FINANCE_OFFICER-b"], income({ heldOn: "2026-06-30" }), B)).status, 409); assert.equal((await post("/expenses", jwt["BRANCH_ADMIN-b"], expense({ spentOn: "2026-06-30" }), B)).status, 409); assert.equal((await post("/income", jwt["FINANCE_OFFICER-b"], income({ heldOn: "2026-07-01" }), B)).status, 201);
  });
  it("the export keeps formulas harmless and kobo exact", async () => {
    await post("/income", jwt.FINANCE_OFFICER, income({ description: "=1+1" })); const r = await t.fetch(A + "/entries.csv", { headers: { Authorization: "Bearer " + jwt.FINANCE_OFFICER } }), csv = await r.text();
    assert.match(csv, /"'=1\+1"/); assert.match(csv, /"75000\.50"/);
  });
});

describe("budget and all branches", () => {
  it("compares plan with actual, keeps before and after, and refuses an unseen overwrite", async () => {
    const set = (who: string | undefined, amountKobo: number, was: number | null, at = A) => post("/budget", who, { year: Number(day.slice(0, 4)), account: "5020", amountKobo, was }, at);
    assert.equal((await set(jwt.FINANCE_OFFICER, 100_000, null)).status, 200); assert.equal((await set(jwt.BRANCH_PASTOR, 200_000, null)).status, 409); assert.equal((await set(jwt.BRANCH_PASTOR, 200_000, 100_000)).status, 200);
    const row = (await t.call("GET", A + "/budget", jwt.BRANCH_ADMIN)).body.rows.find((r: any) => r.code === "5020"); assert.equal(row.budgetKobo, 200_000); assert.equal(row.actualKobo, 1_000_025);
    const log = (await t.owner.query("SELECT before, after FROM audit_log WHERE action = 'budget.changed' ORDER BY id DESC LIMIT 1")).rows[0]; assert.equal(log.before.amountKobo, 100_000); assert.equal(log.after.amountKobo, 200_000);
    assert.equal((await set(jwt.MEMBER, 1, null)).status, 403); assert.equal((await set(t.hqToken, 1, null)).status, 403); assert.equal((await set(jwt["FINANCE_OFFICER-b"], 1, null)).status, 404);
  });
  it("HQ and overseers see their branches side by side, agreeing with each branch; branch people do not", async () => {
    const hq = (await t.call("GET", "/reports/money", t.hqToken)).body, a = hq.branches.find((b: any) => b.id === t.units.a), s = (await t.call("GET", A + "/statements", t.hqToken)).body;
    assert.equal(a.incomeKobo, s.incomeKobo); assert.equal(a.expenseKobo, s.expenseKobo); assert.equal(hq.branches.length, 3); assert.equal((await t.call("GET", "/reports/money", jwt.north)).body.branches.length, 1);
    for (const r of ["BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER", "MEMBER"]) assert.equal((await t.call("GET", "/reports/money", jwt[r])).status, 403);
  });
});
