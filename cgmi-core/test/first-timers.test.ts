import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { setup, token } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>, A: string, B: string, jwt: Record<string, string> = {}, ids: Record<string, string> = {};
before(async () => {
  t = await setup(); A = `/branches/${t.units.a}/first-timers`; B = `/branches/${t.units.b}/first-timers`;
  for (const [who, unit, role] of [["pastor", "a", "BRANCH_PASTOR"], ["w1", "a", "FOLLOW_UP_WORKER"], ["w2", "a", "FOLLOW_UP_WORKER"], ["finance", "a", "FINANCE_OFFICER"], ["member", "a", "MEMBER"], ["overseer", "south", "REGIONAL_OVERSEER"], ["pastorB", "b", "BRANCH_PASTOR"], ["wB", "b", "FOLLOW_UP_WORKER"]] as const) { await t.grant(who, t.units[unit], role); jwt[who] = await token(who); }
  for (const r of (await t.owner.query("SELECT id, churchapps_user_id AS c FROM users")).rows) ids[r.c] = r.id;
});
after(() => t.close());
const adult = (o: object = {}) => ({ id: randomUUID(), name: "Invented Visitor", phone: "0803 123 4567", visitedOn: "2026-12-27", isChild: false, storage: true, sms: true, whatsapp: false, wordingVersion: "DRAFT-2", ...o });
const child = (o: object = {}) => adult({ name: "Invented Child", phone: undefined, isChild: true, guardianName: "Invented Parent", guardianPhone: "08031234568", ...o });
const add = async (who: string, e = adult()) => { const r = await t.call("POST", A, jwt[who], e); assert.equal(r.status, 201, JSON.stringify(r.body)); return e.id; };
const seen = async (who: string) => (await t.call("GET", A, jwt[who])).body.items.map((x: any) => x.id) as string[];

describe("adding a first-timer", () => {
  it("saves details, phone in full form, and each consent with its wording", async () => {
    const id = await add("w1"), item = (await t.call("GET", A, jwt.pastor)).body.items.find((x: any) => x.id === id);
    assert.equal(item.phone, "+2348031234567"); assert.equal(item.status, "NEW"); assert.equal(item.sms, true); assert.equal(item.whatsapp, false);
    assert.deepEqual((await t.owner.query("SELECT kind, granted, wording_version AS w, obtained_on::text AS d FROM consents WHERE first_timer_id = $1 ORDER BY kind", [id])).rows,
      [["SMS", true], ["STORAGE", true], ["WHATSAPP", false]].map(([kind, granted]) => ({ kind, granted, w: "DRAFT-2", d: "2026-12-27" })));
  });
  it("the same entry sent twice, even at once, is saved once", async () => {
    const e = adult(), r = await Promise.all([1, 2, 3].map(() => t.call("POST", A, jwt.w1, e)));
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 200, 201]); assert.equal((await t.owner.query("SELECT 1 FROM consents WHERE first_timer_id = $1", [e.id])).rowCount, 3);
  });
  it("warns about a phone already recorded but allows it", async () => {
    assert.equal((await t.call("POST", A, jwt.w1, adult({ phone: "08039999999" }))).body.samePhone, false);
    assert.equal((await t.call("POST", A, jwt.w1, child({ guardianPhone: "+2348039999999" }))).body.samePhone, true);
  });
  it("refuses what the rules forbid, and saves nothing", async () => {
    const n = async () => (await t.owner.query("SELECT count(*)::int AS n FROM first_timers")).rows[0].n, before = await n();
    for (const e of [adult({ storage: false }), adult({ wordingVersion: "OLD" }), adult({ visitedOn: "2999-01-01" }), adult({ phone: "123" }), adult({ phone: undefined }), adult({ guardianName: "X" }), adult({ name: " " }),
      child({ guardianName: undefined }), child({ guardianPhone: undefined }), child({ phone: "08031234567" }), adult({ notes: "private" })]) assert.equal((await t.call("POST", A, jwt.w1, e)).status, 400, JSON.stringify(e));
    assert.equal(await n(), before);
  });
});

describe("follow-up", () => {
  it("a worker sees only those they added or were given", async () => {
    const id = await add("pastor"), own = await add("w2");
    assert.ok(!(await seen("w1")).includes(id)); assert.ok(!(await seen("w1")).includes(own)); assert.ok((await seen("w2")).includes(own));
    for (const [m, p, b] of [["GET", "/history"], ["POST", "/status", { status: "JOINED" }]] as const) assert.equal((await t.call(m, `${A}/${id}${p}`, jwt.w1, b)).status, 404);
    assert.equal((await t.call("POST", `${A}/${id}/assign`, jwt.pastor, { userId: ids.w1 })).status, 200);
    assert.ok((await seen("w1")).includes(id)); assert.equal((await t.call("POST", `${A}/${id}/status`, jwt.w1, { status: "NO_ANSWER" })).status, 200);
    assert.deepEqual((await t.call("GET", `${A}/${id}/history`, jwt.w1)).body.map((h: any) => [h.status, h.changedBy]), [["NO_ANSWER", "Invented w1"], ["NEW", "Invented pastor"]]);
    await t.call("POST", `${A}/${id}/assign`, jwt.pastor, { userId: ids.w2 }); assert.ok(!(await seen("w1")).includes(id), "access ends when it is given to someone else");
  });
  it("workers cannot assign or remove, and are not shown the list of workers", async () => {
    const id = await add("w1");
    assert.equal((await t.call("POST", `${A}/${id}/assign`, jwt.w1, { userId: ids.w1 })).status, 403); assert.equal((await t.call("POST", `${A}/${id}/remove-details`, jwt.w1)).status, 403);
    assert.deepEqual((await t.call("GET", A, jwt.w1)).body.workers, []); assert.equal((await t.call("GET", A, jwt.pastor)).body.workers.length, 3);
  });
  it("only someone working in the branch can be given a first-timer", async () => {
    const id = await add("pastor"); for (const w of ["wB", "finance", "member"]) assert.equal((await t.call("POST", `${A}/${id}/assign`, jwt.pastor, { userId: ids[w] })).status, 400, w);
  });
  it("removing details erases the person everywhere, withdraws consent and keeps the visit", async () => {
    const e = child({ name: "Zebedee Erased", guardianName: "Zilpah Erased", guardianPhone: "08037777777", invitedBy: "Zadok Erased" }), id = await add("pastor", e);
    assert.equal((await t.call("POST", `${A}/${id}/remove-details`, jwt.pastor)).status, 200);
    const all = JSON.stringify(await Promise.all(["first_timers", "first_timer_history", "consents", "audit_log"].map(async (x) => (await t.owner.query("SELECT * FROM " + x)).rows)));
    assert.doesNotMatch(all, /Erased|8037777777/); assert.ok(!(await seen("pastor")).includes(id));
    assert.equal((await t.owner.query("SELECT 1 FROM first_timers WHERE id = $1 AND visited_on = '2026-12-27'", [id])).rowCount, 1);
    assert.deepEqual((await t.owner.query("SELECT DISTINCT ON (kind) granted FROM consents WHERE first_timer_id = $1 ORDER BY kind, id DESC", [id])).rows.map((r) => r.granted), [false, false, false]);
    assert.equal((await t.call("POST", A, jwt.pastor, e)).status, 200); assert.ok(!(await seen("pastor")).includes(id), "a late resend does not bring them back");
    assert.equal((await t.call("POST", `${A}/${id}/status`, jwt.pastor, { status: "JOINED" })).status, 404);
  });
  it("audit entries hold no names or phones", async () => assert.doesNotMatch(JSON.stringify((await t.owner.query("SELECT * FROM audit_log WHERE entity = 'first_timer'")).rows), /Invented|\+234/));
  it("history cannot be changed by the service", async () => { for (const sql of ["UPDATE first_timer_history SET status = 'NEW'", "DELETE FROM first_timer_history", "DELETE FROM first_timers", "DELETE FROM headcounts"]) await assert.rejects(t.pool.query(sql), /permission denied/); });
});

describe("who may do it", () => {
  const all = (base: string, id: string) => [["GET", base], ["POST", base, adult()], ["GET", `${base}/${id}/history`], ["POST", `${base}/${id}/status`, { status: "JOINED" }], ["POST", `${base}/${id}/assign`, { userId: null }], ["POST", `${base}/${id}/remove-details`]] as [string, string, unknown?][];
  for (const who of ["finance", "member", "overseer"]) it(`${who} is refused`, async () => { const id = await add("pastor"); for (const [m, p, b] of all(A, id)) assert.equal((await t.call(m, p, jwt[who], b)).status, 403, m + p); });
  for (const who of ["pastorB", "wB"]) it(`${who} in Branch B can do nothing in Branch A`, async () => { const id = await add("pastor"); for (const [m, p, b] of all(A, id)) assert.equal((await t.call(m, p, jwt[who], b)).status, 404, m + p); });
  it("a first-timer cannot be reached through another branch", async () => { const id = await add("pastor"); for (const [m, p, b] of all(B, id).slice(2)) assert.equal((await t.call(m, p, jwt.pastorB, b)).status, 404, p); });
  it("a worker whose role is removed loses access at once", async () => {
    const role = await t.grant("leaver", t.units.a, "FOLLOW_UP_WORKER"), j = await token("leaver"); assert.equal((await t.call("GET", A, j)).status, 200);
    await t.call("POST", `/role-assignments/${role}/revoke`, t.hqToken); assert.equal((await t.call("GET", A, j)).status, 403);
  });
});
