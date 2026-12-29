import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { setup } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>;
before(async () => { t = await setup(); });
after(() => t.close());
const count = async () => Number((await t.owner.query("SELECT count(*) FROM audit_log")).rows[0].count);

describe("audit log", () => {
  it("records who, when, before and after", async () => {
    await t.call("PATCH", "/units/" + t.units.a, t.hqToken, { name: "Branch A renamed" });
    const e = (await t.call("GET", "/audit-log?limit=1", t.hqToken)).body[0];
    assert.equal(e.action, "unit.changed"); assert.equal(e.actor, "Invented HQ");
    assert.equal(e.before.name, "Branch A"); assert.equal(e.after.name, "Branch A renamed");
    assert.equal(e.branchId, t.units.a); assert.ok(Math.abs(Date.now() - Date.parse(e.at)) < 60000);
  });
  it("records granting and removing a role", async () => {
    const id = await t.grant("temp", t.units.b, "MEMBER");
    await t.call("POST", `/role-assignments/${id}/revoke`, t.hqToken);
    const log = (await t.call("GET", "/audit-log?branchId=" + t.units.b, t.hqToken)).body.filter((e: { entityId: string }) => e.entityId === id);
    assert.deepEqual(log.map((e: { action: string }) => e.action), ["role.revoked", "role.granted"]);
  });
  it("the service itself cannot change or delete entries", async () => {
    for (const sql of ["UPDATE audit_log SET action = 'x'", "DELETE FROM audit_log", "TRUNCATE audit_log"]) await assert.rejects(t.pool.query(sql), /permission denied/);
  });
  it("even the database owner is stopped", async () => {
    for (const sql of ["UPDATE audit_log SET action = 'x'", "DELETE FROM audit_log", "TRUNCATE audit_log"]) await assert.rejects(t.owner.query(sql), /cannot be changed/);
  });
  it("the service cannot delete branches, users or roles", async () => {
    for (const table of ["units", "users", "role_assignments"]) await assert.rejects(t.pool.query("DELETE FROM " + table), /permission denied/);
  });
  it("a refused change leaves no entry", async () => {
    const n = await count();
    assert.equal((await t.call("POST", "/units", t.hqToken, { parentId: t.units.south, level: "BRANCH", name: "branch b" })).status, 409);
    assert.equal(await count(), n);
  });
});

describe("branch tree rules", () => {
  it("refuses impossible structures", async () => {
    const bad = [
      { parentId: t.units.a, level: "REGION", name: "Under a branch" },
      { parentId: t.units.a, level: "BRANCH", name: "Branch under branch" },
      { parentId: null, level: "BRANCH", name: "No parent" },
      { parentId: t.units.nigeria, level: "REGION", name: "Region with church", churchappsChurchId: "ch-1" }
    ];
    for (const b of bad) assert.equal((await t.call("POST", "/units", t.hqToken, b)).status, 400, b.name);
    assert.equal((await t.call("POST", "/units", t.hqToken, { parentId: null, level: "HQ", name: "Second HQ" })).status, 409);
  });
  it("refuses a role at the wrong level", async () => {
    for (const [unitId, role] of [[t.units.a, "HQ_ADMIN"], [t.units.south, "BRANCH_PASTOR"], [t.units.a, "REGIONAL_OVERSEER"], [t.units.hq, "MEMBER"]])
      assert.equal((await t.call("POST", "/role-assignments", t.hqToken, { churchappsUserId: "x", displayName: "x", unitId, role })).status, 400, String(role));
  });
  it("one ChurchApps church belongs to one branch", async () => {
    assert.equal((await t.call("PATCH", "/units/" + t.units.a, t.hqToken, { churchappsChurchId: "ch-1" })).status, 200);
    assert.equal((await t.call("PATCH", "/units/" + t.units.b, t.hqToken, { churchappsChurchId: "ch-1" })).status, 409);
  });
});
