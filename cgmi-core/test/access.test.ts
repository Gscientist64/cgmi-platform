import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { setup, token } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>;
const names = (r: { body: { name: string }[] }) => r.body.map((u) => u.name).sort();
before(async () => {
  t = await setup();
  await t.grant("pastor-a", t.units.a, "BRANCH_PASTOR");
  await t.grant("pastor-b", t.units.b, "BRANCH_PASTOR");
  await t.grant("overseer", t.units.south, "REGIONAL_OVERSEER");
  for (const role of ["BRANCH_ADMIN", "FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"]) await t.grant("a-" + role, t.units.a, role);
});
after(() => t.close());

describe("branch isolation", () => {
  for (const who of ["pastor-a", "a-BRANCH_ADMIN", "a-FINANCE_OFFICER", "a-FOLLOW_UP_WORKER", "a-MEMBER"]) {
    it(`${who} reads Branch A and cannot read Branch B`, async () => {
      const jwt = await token(who);
      assert.deepEqual(names(await t.call("GET", "/units", jwt)), ["Branch A"]);
      assert.equal((await t.call("GET", "/units/" + t.units.a, jwt)).status, 200);
      for (const other of [t.units.b, t.units.c, t.units.south, t.units.hq]) assert.equal((await t.call("GET", "/units/" + other, jwt)).status, 404);
    });
  }
  it("a pastor sees their own branch's audit log only", async () => {
    const jwt = await token("pastor-a");
    const own = await t.call("GET", "/audit-log", jwt);
    assert.ok(own.body.length > 0);
    assert.ok(own.body.every((e: { branchId: string }) => e.branchId === t.units.a));
    assert.deepEqual((await t.call("GET", "/audit-log?branchId=" + t.units.b, jwt)).body, []);
  });
  it("naming another branch's church in the login changes nothing", async () => {
    const jwt = await token("pastor-a", { churchId: "church-b", permissions: ["People__View", "Server__Admin"] });
    assert.deepEqual(names(await t.call("GET", "/units", jwt)), ["Branch A"]);
  });
});

describe("regions and HQ", () => {
  it("a regional overseer sees only their region", async () => {
    const jwt = await token("overseer");
    assert.deepEqual(names(await t.call("GET", "/units", jwt)), ["Branch A", "Branch B", "South"]);
    assert.equal((await t.call("GET", "/units/" + t.units.c, jwt)).status, 404);
    assert.equal((await t.call("GET", "/audit-log", jwt)).status, 403);
  });
  it("HQ sees everything", async () => assert.equal((await t.call("GET", "/units", t.hqToken)).body.length, 7));
});

describe("logins", () => {
  it("refuses missing, forged, expired and non-login tokens", async () => {
    const good = await token("pastor-a");
    const [h, , s] = good.split(".");
    const none = Buffer.from('{"alg":"none"}').toString("base64url") + "." + good.split(".")[1] + ".";
    const bad: Record<string, string | undefined> = {
      missing: undefined,
      "wrong secret": await token("ca-hq", {}, "1h", new TextEncoder().encode("another-secret-another-secret-123456")),
      expired: await token("ca-hq", {}, Math.floor(Date.now() / 1000) - 60),
      edited: `${h}.${Buffer.from(JSON.stringify({ id: "ca-hq", tokenType: "session", exp: 9999999999 })).toString("base64url")}.${s}`,
      "alg none": none,
      oauth: await token("ca-hq", { tokenType: "oauth" }),
      "no type": await token("ca-hq", { tokenType: undefined })
    };
    for (const [n, jwt] of Object.entries(bad)) assert.equal((await t.call("GET", "/units", jwt)).status, 401, n);
  });
  it("refuses a ChurchApps user who has no role here", async () => assert.equal((await t.call("GET", "/units", await token("stranger"))).status, 403));
  it("removed access stops at once, with the same login", async () => {
    const id = await t.grant("leaver", t.units.a, "BRANCH_ADMIN"), jwt = await token("leaver");
    assert.equal((await t.call("GET", "/units/" + t.units.a, jwt)).status, 200);
    assert.equal((await t.call("POST", `/role-assignments/${id}/revoke`, t.hqToken)).status, 200);
    assert.equal((await t.call("GET", "/units/" + t.units.a, jwt)).status, 403);
  });
  it("a disabled user is refused", async () => {
    await t.grant("disabled", t.units.a, "MEMBER");
    await t.owner.query("UPDATE users SET disabled = true WHERE churchapps_user_id = 'disabled'");
    assert.equal((await t.call("GET", "/units", await token("disabled"))).status, 403);
  });
  it("only allowed web addresses get CORS headers", async () => {
    assert.equal((await t.call("GET", "/health", undefined, undefined, "http://admin.test")).headers.get("access-control-allow-origin"), "http://admin.test");
    assert.equal((await t.call("GET", "/health", undefined, undefined, "http://evil.test")).headers.get("access-control-allow-origin"), null);
  });
});

describe("only HQ changes the structure", () => {
  for (const who of ["pastor-a", "overseer", "a-BRANCH_ADMIN", "a-FINANCE_OFFICER", "a-MEMBER"]) {
    it(`${who} is refused`, async () => {
      const jwt = await token(who);
      assert.equal((await t.call("POST", "/units", jwt, { parentId: t.units.south, level: "BRANCH", name: "Mine" })).status, 403);
      assert.equal((await t.call("PATCH", "/units/" + t.units.a, jwt, { name: "Mine" })).status, 403);
      assert.equal((await t.call("POST", "/role-assignments", jwt, { churchappsUserId: who, displayName: "x", unitId: t.units.hq, role: "HQ_ADMIN" })).status, 403);
      assert.equal((await t.call("GET", "/role-assignments", jwt)).status, 403);
    });
  }
  it("the last HQ admin cannot be removed", async () => {
    const mine = (await t.call("GET", "/role-assignments", t.hqToken)).body.find((r: { role: string }) => r.role === "HQ_ADMIN");
    assert.equal((await t.call("POST", `/role-assignments/${mine.id}/revoke`, t.hqToken)).status, 409);
  });
});
