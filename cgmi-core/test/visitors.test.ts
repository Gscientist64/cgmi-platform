import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { setup, token } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>, place = 0;
const jwt: Record<string, string> = {}, WHO = { pastor: "BRANCH_PASTOR", admin: "BRANCH_ADMIN", worker: "FOLLOW_UP_WORKER", finance: "FINANCE_OFFICER", member: "MEMBER" };
const open = async (path: string, body?: object, from = "10.2.0." + ++place) => { const r = await t.fetch(path, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", "X-Forwarded-For": from }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: (await r.json()) as any }; };
const prayer = (o: object = {}) => ({ id: randomUUID(), branchId: t.units.a, kind: "PRAYER", name: "Invented Visitor", phone: "08031234567", title: null, body: "Secret words", showName: false, agree: true, wordingVersion: "VISITOR-DRAFT-1", ...o });
const testimony = (o: object = {}) => prayer({ kind: "TESTIMONY", phone: null, title: "Good news", body: "It went well", showName: true, ...o });
const send = async (b: any) => { const r = await open("/public/notes", b); assert.equal(r.status, 202, JSON.stringify(r.body)); return b.id as string; };
const at = (what: string, branch = t.units.a) => `/branches/${branch}/visitor-${what}`;

before(async () => {
  t = await setup();
  await t.owner.query("UPDATE units SET churchapps_church_id = 'church-' || name WHERE id = ANY($1)", [[t.units.a, t.units.b]]);
  for (const [who, role] of Object.entries(WHO)) { await t.grant("ca-" + who, t.units.a, role); jwt[who] = await token("ca-" + who); }
  await t.grant("ca-adminB", t.units.b, "BRANCH_ADMIN"); jwt.adminB = await token("ca-adminB");
});
after(() => t.close());

describe("prayer requests from visitors", () => {
  it("reach only the pastor of that branch", async () => {
    const id = await send(prayer());
    const seen = (await t.call("GET", at("prayers"), jwt.pastor)).body;
    assert.deepEqual([seen.length, seen[0].body, seen[0].phone], [1, "Secret words", "+2348031234567"]);
    for (const who of ["admin", "worker", "finance", "member"]) assert.equal((await t.call("GET", at("prayers"), jwt[who])).status, 403, who);
    assert.equal((await t.call("GET", at("prayers"), t.hqToken)).status, 403, "HQ"); assert.equal((await t.call("GET", at("prayers"), jwt.adminB)).status, 404);
    assert.equal((await t.call("GET", at("prayers"))).status, 401);
    assert.equal((await t.call("POST", `${at("prayers")}/${id}/done`, jwt.admin, {})).status, 403);
    const told = (await t.owner.query("SELECT u.churchapps_user_id AS who, n.title || n.body AS words FROM notice_readers r JOIN notices n ON n.id = r.notice_id JOIN users u ON u.id = r.user_id")).rows;
    assert.deepEqual(told.map((x) => x.who), ["ca-pastor"]); assert.ok(!/Secret|Invented/.test(told[0].words));
    assert.equal((await t.call("POST", `${at("prayers")}/${id}/done`, jwt.pastor, {})).status, 200);
    assert.deepEqual((await t.call("GET", at("prayers"), jwt.pastor)).body, []);
  });
  it("are not taken by a branch without a pastor in the app", async () => {
    assert.equal((await open("/public/notes", prayer({ branchId: t.units.b }))).status, 409);
    assert.deepEqual((await open("/public/branches")).body.map((b: any) => b.pastor), [true, false]);
    assert.equal((await open("/public/notes", prayer({ branchId: t.units.c }))).status, 404);
  });
});
describe("testimonies from visitors", () => {
  it("show only after a leader of that branch approves", async () => {
    const id = await send(testimony()), list = async (who: string) => (await t.call("GET", at("testimonies"), jwt[who])).body.items;
    assert.equal((await list("member")).length, 0); assert.equal((await list("admin")).length, 1);
    for (const who of ["member", "finance", "worker"]) assert.equal((await t.call("POST", `${at("testimonies")}/${id}/decide`, jwt[who], { publish: true })).status, 403, who);
    assert.equal((await t.call("POST", `${at("testimonies")}/${id}/decide`, jwt.adminB, { publish: true })).status, 404);
    assert.equal((await t.call("POST", `${at("testimonies", t.units.b)}/${id}/decide`, jwt.adminB, { publish: true })).status, 404);
    assert.equal((await t.call("POST", `${at("testimonies")}/${id}/decide`, jwt.admin, { publish: true })).status, 200);
    assert.deepEqual((await list("member")).map((x: any) => [x.title, x.from]), [["Good news", "Invented Visitor"]]);
    assert.equal((await t.call("GET", at("testimonies"), jwt.adminB)).status, 404);
    assert.equal((await open(`/public/notes/${id}/withdraw`, {})).status, 200); assert.equal((await list("admin")).length, 0);
  });
  it("keep the name from members when the visitor asks", async () => {
    const id = await send(testimony({ showName: false }));
    await t.call("POST", `${at("testimonies")}/${id}/decide`, jwt.pastor, { publish: true });
    assert.equal((await t.call("GET", at("testimonies"), jwt.member)).body.items[0].from, null); assert.equal((await t.call("GET", at("testimonies"), jwt.admin)).body.items[0].from, "Invented Visitor");
    assert.equal((await t.call("POST", `${at("testimonies")}/${id}/decide`, jwt.pastor, { publish: false })).status, 200);
  });
  it("leave no words behind once closed", async () => {
    const id = await send(testimony()); await t.call("POST", `${at("testimonies")}/${id}/decide`, jwt.admin, { publish: false });
    assert.equal((await t.call("POST", `${at("testimonies")}/${id}/decide`, jwt.admin, { publish: true })).status, 409);
    assert.equal((await t.owner.query("SELECT count(*)::int AS n FROM visitor_notes WHERE status = 'CLOSED' AND num_nonnulls(name, phone, title, body) > 0")).rows[0].n, 0);
    assert.ok(!JSON.stringify((await t.owner.query("SELECT * FROM audit_log")).rows).includes("It went well"));
  });
  it("refuses forms that do not fit, and floods", async () => {
    for (const o of [{ agree: false }, { title: null }, { name: null }, { body: " " }, { phone: "08031234567" }]) assert.equal((await open("/public/notes", testimony(o))).status, 400, JSON.stringify(o));
    assert.equal((await open("/public/notes", prayer({ phone: "12" }))).status, 400);
    const id = await send(testimony()); assert.equal((await open("/public/notes", testimony({ id }))).status, 202); assert.equal((await t.owner.query("SELECT count(*)::int AS n FROM visitor_notes WHERE id = $1", [id])).rows[0].n, 1);
    assert.ok((await Promise.all(Array.from({ length: 14 }, () => open("/public/notes", testimony({ agree: false }), "10.7.7.7")))).filter((r) => r.status === 429).length >= 4);
  });
});
