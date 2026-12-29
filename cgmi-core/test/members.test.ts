import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { fakeChurchApps } from "./fake-churchapps.ts";
import { setup, token } from "./helpers.ts";
import { invented, member, toCsv } from "./sample.ts";

let t: Awaited<ReturnType<typeof setup>>, ca: Awaited<ReturnType<typeof fakeChurchApps>>, a: string, b: string, A: string, B: string, n = 0;
before(async () => {
  ca = await fakeChurchApps(); t = await setup(ca.url);
  await t.call("PATCH", "/units/" + t.units.a, t.hqToken, { churchappsChurchId: "ch-a" });
  await t.call("PATCH", "/units/" + t.units.b, t.hqToken, { churchappsChurchId: "ch-b" });
  await t.grant("admin-a", t.units.a, "BRANCH_ADMIN"); await t.grant("pastor-b", t.units.b, "BRANCH_PASTOR"); await t.grant("overseer", t.units.south, "REGIONAL_OVERSEER");
  for (const r of ["FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"]) await t.grant(r, t.units.a, r);
  a = await token("admin-a", { churchId: "ch-a" }); b = await token("pastor-b", { churchId: "ch-b" });
  A = `/branches/${t.units.a}`; B = `/branches/${t.units.b}`;
});
after(async () => { await t.close(); await ca.close(); });
beforeEach(() => { Object.assign(ca.state, { failAfterSaves: Infinity, loseAnswer: false, delayMs: 0, saves: 0 }); ca.church("ch-a").people = []; ca.church("ch-b").people = []; });
const file = (count: number) => { n++; return toCsv(invented(count).map((r) => ({ ...r, last_name: r.last_name + "x" + n }))); };

describe("importing", () => {
  it("saves nothing when only checking", async () => {
    const r = await t.call("POST", A + "/member-imports/check", a, { csv: file(8) });
    assert.equal(r.status, 200); assert.equal(r.body.ready, 8); assert.equal(ca.church("ch-a").people.length, 0);
  });
  it("imports 200 members in 50 families with consent", async () => {
    const r = await t.call("POST", A + "/member-imports", a, { csv: file(200) });
    assert.equal(r.status, 201); assert.equal(r.body.status, "DONE"); assert.equal(r.body.importedRows, 200);
    const people = ca.church("ch-a").people;
    assert.equal(people.length, 200); assert.equal(new Set(people.map((p) => p.householdId)).size, 50); assert.equal(people[0]!.contactInfo!.mobilePhone, "+2348031000000");
    const c = (await t.owner.query("SELECT kind, granted, count(*)::int AS n FROM consents WHERE import_id = $1 GROUP BY 1,2 ORDER BY 1,2", [r.body.id])).rows;
    assert.deepEqual(c, [{ kind: "SMS", granted: false, n: 100 }, { kind: "SMS", granted: true, n: 100 }, { kind: "STORAGE", granted: true, n: 200 }, { kind: "WHATSAPP", granted: false, n: 200 }]);
    assert.deepEqual((await t.call("GET", A + "/consents/missing", a)).body, []);
  });
  it("refuses rows with problems unless told to skip them", async () => {
    const csv = file(8).replace("08031000000", "123");
    assert.equal((await t.call("POST", A + "/member-imports", a, { csv })).status, 400); assert.equal(ca.church("ch-a").people.length, 0);
    assert.equal((await t.call("POST", A + "/member-imports", a, { csv, skipProblems: true })).body.importedRows, 4);
  });
  for (const loseAnswer of [false, true]) it(`continues after stopping halfway without adding anyone twice (${loseAnswer ? "saved but the answer was lost" : "not saved"})`, async () => {
    const csv = file(60); Object.assign(ca.state, { failAfterSaves: 1, loseAnswer });
    assert.equal((await t.call("POST", A + "/member-imports", a, { csv })).status, 502);
    ca.state.failAfterSaves = Infinity;
    const r = await t.call("POST", A + "/member-imports", a, { csv });
    assert.equal(r.body.status, "DONE"); assert.equal(r.body.importedRows, 60);
    const people = ca.church("ch-a").people;
    assert.equal(people.length, 60); assert.equal(new Set(people.map((p) => p.importKey)).size, 60); assert.equal(new Set(people.map((p) => p.householdId)).size, 15);
  });
  it("the same file twice adds nobody, even at the same moment", async () => {
    const csv = file(20); ca.state.delayMs = 20;
    const both = await Promise.all([t.call("POST", A + "/member-imports", a, { csv }), t.call("POST", A + "/member-imports", a, { csv })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
    assert.equal((await t.call("POST", A + "/member-imports", a, { csv })).body.alreadyImported, true);
    assert.equal(ca.church("ch-a").people.length, 20);
  });
  it("undo removes only that import, and the file can be used again", async () => {
    ca.church("ch-a").people.push({ id: "old", name: { first: "Old", last: "Member" }, householdId: "h" });
    const csv = file(20), { id } = (await t.call("POST", A + "/member-imports", a, { csv })).body;
    const u = await t.call("POST", `${A}/member-imports/${id}/undo`, a);
    assert.equal(u.body.status, "UNDONE"); assert.deepEqual(ca.church("ch-a").people.map((p) => p.id), ["old"]);
    assert.equal((await t.call("POST", `${A}/member-imports/${id}/undo`, a)).status, 409);
    assert.equal((await t.call("POST", A + "/member-imports", a, { csv })).body.importedRows, 20);
  });
  it("undo is refused after a day, or when someone else joined an imported family", async () => {
    const { id } = (await t.call("POST", A + "/member-imports", a, { csv: file(4) })).body, people = ca.church("ch-a").people;
    people.push({ id: "baby", name: { first: "New", last: "Baby" }, householdId: people[0]!.householdId });
    assert.equal((await t.call("POST", `${A}/member-imports/${id}/undo`, a)).status, 409); people.pop();
    await t.owner.query("UPDATE member_imports SET started_at = now() - interval '25 hours' WHERE id = $1", [id]);
    assert.equal((await t.call("POST", `${A}/member-imports/${id}/undo`, a)).status, 409); assert.equal(people.length, 4);
  });
  it("keeps names and phones out of our database", async () => {
    await t.call("POST", A + "/member-imports", a, { csv: file(4) });
    const all = JSON.stringify([(await t.owner.query("SELECT * FROM member_imports")).rows, (await t.owner.query("SELECT * FROM audit_log")).rows]);
    assert.doesNotMatch(all, /Test0|\+234/);
  });
});

describe("who may do it", () => {
  const all = (base: string, id = "00000000-0000-4000-8000-000000000000"): [string, string, unknown?][] => [["POST", base + "/member-imports/check", { csv: toCsv([member()]) }], ["POST", base + "/member-imports", { csv: toCsv([member()]) }], ["GET", base + "/member-imports"],
    ["POST", `${base}/member-imports/${id}/undo`], ["GET", base + "/consents/missing"], ["GET", base + "/consents?personId=x"], ["POST", base + "/consents", { personId: "x", obtainedOn: "2026-12-01", storage: true, sms: false, whatsapp: false }]];
  it("Branch A's admin can do nothing in Branch B, whichever church the login names", async () => {
    for (const jwt of [a, await token("admin-a", { churchId: "ch-b" })]) for (const [m, p, body] of all(B)) assert.equal((await t.call(m, p, jwt, body)).status, 404, p);
    assert.equal(ca.church("ch-b").people.length, 0);
  });
  it("an import cannot be undone through another branch", async () => {
    const { id } = (await t.call("POST", A + "/member-imports", a, { csv: file(4) })).body;
    assert.equal((await t.call("POST", `${B}/member-imports/${id}/undo`, b)).status, 404); assert.equal(ca.church("ch-a").people.length, 4);
  });
  for (const who of ["FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER", "overseer"]) it(`${who} is refused`, async () => {
    const jwt = await token(who, { churchId: "ch-a" });
    for (const [m, p, body] of all(A)) assert.equal((await t.call(m, p, jwt, body)).status, 403, p);
  });
  it("the login must be for the same branch", async () => assert.equal((await t.call("POST", A + "/member-imports", await token("ca-hq", { churchId: "ch-b" }), { csv: file(4) })).status, 409));
  it("ChurchApps must allow it too", async () => assert.equal((await t.call("POST", A + "/member-imports", await token("admin-a", { churchId: "ch-a", noPeople: true }), { csv: file(4) })).status, 403));
});

describe("consent", () => {
  const give = (o: object) => t.call("POST", A + "/consents", a, { personId: "p1", obtainedOn: "2026-12-01", storage: true, sms: true, whatsapp: false, ...o });
  it("lists people added by hand, and the newest answer counts", async () => {
    ca.church("ch-a").people = [{ id: "p1", name: { first: "Hand", last: "Added", display: "Hand Added" }, householdId: "h" }];
    assert.equal((await t.call("GET", A + "/consents/missing", a)).body[0].name, "Hand Added");
    assert.equal((await give({})).status, 201); assert.deepEqual((await t.call("GET", A + "/consents/missing", a)).body, []);
    assert.equal((await give({ storage: false, sms: false })).status, 201); assert.equal((await t.call("GET", A + "/consents/missing", a)).body[0].refused, true);
    assert.equal((await t.call("GET", A + "/consents?personId=p1", a)).body.length, 6);
  });
  it("refuses impossible answers", async () => {
    ca.church("ch-a").people = [{ id: "p1", name: { first: "A", last: "Child" }, householdId: "h", birthDate: "2018-01-01" }];
    assert.equal((await give({})).status, 400, "child without guardian"); assert.equal((await give({ guardianName: "A Parent" })).status, 201);
    assert.equal((await give({ storage: false, guardianName: "A Parent" })).status, 400); assert.equal((await give({ obtainedOn: "2999-01-01" })).status, 400); assert.equal((await give({ personId: "nobody" })).status, 404);
  });
  it("nobody can change or delete a record", async () => {
    for (const sql of ["UPDATE consents SET granted = true", "DELETE FROM consents"]) { await assert.rejects(t.pool.query(sql), /permission denied/); await assert.rejects(t.owner.query(sql), /cannot be changed/); }
  });
});
