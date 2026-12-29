import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { setup, token } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>, A: string, B: string, jwt: Record<string, string> = {}, day = 0;
before(async () => {
  t = await setup(); A = `/branches/${t.units.a}/headcounts`; B = `/branches/${t.units.b}/headcounts`;
  for (const r of ["BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"]) { await t.grant(r, t.units.a, r); jwt[r] = await token(r); }
  await t.grant("overseer", t.units.south, "REGIONAL_OVERSEER"); jwt.overseer = await token("overseer");
  await t.grant("north", t.units.north, "REGIONAL_OVERSEER"); jwt.north = await token("north");
  await t.grant("worker-b", t.units.b, "FOLLOW_UP_WORKER"); jwt.b = await token("worker-b");
});
after(() => t.close());
const entry = (o: object = {}) => ({ id: randomUUID(), heldOn: `2026-${String(1 + (day++ % 11)).padStart(2, "0")}-${String(1 + (day % 28)).padStart(2, "0")}`, service: "SUNDAY_1", men: 40, women: 65, children: 30, ...o });

describe("headcount", () => {
  it("adds up the total and lists it", async () => {
    const e = entry(), r = await t.call("POST", A, jwt.FOLLOW_UP_WORKER, e);
    assert.equal(r.status, 201); assert.equal(r.body.total, 135);
    const list = (await t.call("GET", A, jwt.BRANCH_ADMIN)).body; assert.equal(list.canRecord, true); assert.equal(list.items.find((x: any) => x.id === e.id).heldOn, e.heldOn);
  });
  it("the same entry sent twice, even at once, is saved once", async () => {
    const e = entry(), r = await Promise.all([1, 2, 3].map(() => t.call("POST", A, jwt.BRANCH_ADMIN, e)));
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 200, 201]);
    assert.equal((await t.owner.query("SELECT 1 FROM audit_log WHERE entity_id = $1", [e.id])).rowCount, 1);
  });
  it("allows one count per service, and special services by name", async () => {
    const e = entry(); await t.call("POST", A, jwt.BRANCH_ADMIN, e);
    assert.equal((await t.call("POST", A, jwt.BRANCH_ADMIN, { ...e, id: randomUUID() })).status, 409);
    assert.equal((await t.call("POST", A, jwt.BRANCH_ADMIN, { ...e, id: randomUUID(), service: "SUNDAY_2" })).status, 201);
    const s = (specialName?: string) => t.call("POST", A, jwt.BRANCH_ADMIN, { ...e, id: randomUUID(), service: "SPECIAL", specialName });
    assert.equal((await s("Harvest")).status, 201); assert.equal((await s("harvest")).status, 409); assert.equal((await s("Vigil")).status, 201); assert.equal((await s()).status, 400);
  });
  it("a correction keeps the old and new numbers, and cannot overwrite another one unseen", async () => {
    const e = entry(); await t.call("POST", A, jwt.BRANCH_ADMIN, e);
    const fix = (men: number) => t.call("PATCH", `${A}/${e.id}`, jwt.BRANCH_PASTOR, { version: 1, men, women: 1, children: 1 });
    assert.deepEqual((await Promise.all([fix(5), fix(6)])).map((r) => r.status).sort(), [200, 409]);
    const log = (await t.owner.query("SELECT before, after FROM audit_log WHERE entity_id = $1 AND action = 'headcount.corrected'", [e.id])).rows;
    assert.equal(log.length, 1); assert.equal(log[0].before.men, 40); assert.ok([5, 6].includes(log[0].after.men));
  });
  it("refuses impossible numbers and dates", async () => {
    for (const o of [{ men: -1 }, { men: 1.5 }, { men: "5" }, { women: 100001 }, { heldOn: "2999-01-01" }, { heldOn: "2026-02-30" }, { service: "OTHER" }, { specialName: "X" }]) assert.equal((await t.call("POST", A, jwt.BRANCH_ADMIN, entry(o))).status, 400, JSON.stringify(o));
  });
  it("overseers look but do not enter, and only in their region", async () => {
    const r = await t.call("GET", A, jwt.overseer); assert.equal(r.status, 200); assert.equal(r.body.canRecord, false); assert.ok(r.body.items.length);
    assert.equal((await t.call("POST", A, jwt.overseer, entry())).status, 403); assert.equal((await t.call("GET", A, jwt.north)).status, 404);
  });
  it("finance officers and members are refused", async () => {
    for (const w of ["FINANCE_OFFICER", "MEMBER"]) { assert.equal((await t.call("GET", A, jwt[w])).status, 403); assert.equal((await t.call("POST", A, jwt[w], entry())).status, 403); }
  });
  it("Branch A and Branch B cannot reach each other", async () => {
    const e = entry(); await t.call("POST", A, jwt.BRANCH_ADMIN, e);
    const fix = { version: 1, men: 1, women: 1, children: 1 };
    for (const [m, p, j, b] of [["GET", B, jwt.BRANCH_ADMIN], ["POST", B, jwt.BRANCH_ADMIN, entry()], ["GET", A, jwt.b], ["PATCH", `${A}/${e.id}`, jwt.b, fix], ["PATCH", `${B}/${e.id}`, jwt.b, fix]] as const) assert.equal((await t.call(m, p, j, b)).status, 404, m + p);
    assert.equal((await t.call("POST", B, jwt.b, e)).status, 409, "another branch's id tells nothing and changes nothing");
  });
  it("a closed branch takes no more counts", async () => {
    await t.grant("c", t.units.c, "BRANCH_ADMIN"); await t.call("PATCH", "/units/" + t.units.c, t.hqToken, { active: false });
    assert.equal((await t.call("POST", `/branches/${t.units.c}/headcounts`, await token("c"), entry())).status, 409);
  });
});
