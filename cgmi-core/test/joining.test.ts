import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { fakeChurchApps } from "./fake-churchapps.ts";
import { setup, token } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>, ca: Awaited<ReturnType<typeof fakeChurchApps>>, admin: string, adminB: string, member: string, finance: string, hq: string, place = 0;
const open = async (method: string, path: string, body?: object, from = "10.1.0." + ++place) => { const r = await t.fetch(path, { method, headers: { "Content-Type": "application/json", "X-Forwarded-For": from }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: (await r.json()) as any }; };
let n = 0;
const request = (o: object = {}) => ({ id: randomUUID(), branchId: t.units.a, firstName: "Invented", lastName: "Newcomer", phone: "0803222" + String(++n).padStart(4, "0"), note: "I moved here.", pin: "4827", agree: true, sms: true, whatsapp: false, wordingVersion: "JOIN-DRAFT-1", ...o });
const ask = async (o: object = {}) => { const b = request(o), r = await open("POST", "/public/join", b); assert.equal(r.status, 202, JSON.stringify(r.body)); return b; };
const decide = (id: string, approve: boolean, who = admin, personId: string | null = null, branch = t.units.a) => t.call("POST", `/branches/${branch}/join-requests/${id}/decide`, who, { approve, personId });
const signIn = (phone: string, pin = "4827") => open("POST", "/signin", { phone, pin });

before(async () => {
  ca = await fakeChurchApps(); t = await setup(ca.url);
  for (const [u, c] of [[t.units.a, "church-a"], [t.units.b, "church-b"]]) await t.owner.query("UPDATE units SET churchapps_church_id = $2 WHERE id = $1", [u, c]);
  await t.grant("ca-admin", t.units.a, "BRANCH_ADMIN"); await t.grant("ca-admin-b", t.units.b, "BRANCH_ADMIN"); await t.grant("ca-member", t.units.a, "MEMBER"); await t.grant("ca-finance", t.units.a, "FINANCE_OFFICER");
  [admin, adminB, member, finance, hq] = await Promise.all([token("ca-admin", { churchId: "church-a" }), token("ca-admin-b", { churchId: "church-b" }), token("ca-member", { churchId: "church-a" }), token("ca-finance", { churchId: "church-a" }), token("ca-hq", { churchId: "church-a" })]);
});
after(async () => { await t.close(); await ca.close(); });

describe("asking to become a member", () => {
  it("shows visitors only branches that are open", async () => {
    const r = await open("GET", "/public/branches");
    assert.deepEqual(r.body.map((b: any) => Object.keys(b).sort()), [["area", "id", "name", "pastor"], ["area", "id", "name", "pastor"]]);
    assert.equal((await open("GET", "/public/branch-finder")).status, 200);
    assert.equal((await open("GET", "/units")).status, 401);
    assert.equal((await open("POST", "/public/join", request({ branchId: t.units.c }))).status, 404, "a branch without ChurchApps");
    assert.equal((await open("POST", "/public/join", request({ branchId: t.units.south }))).status, 404);
  });
  it("needs consent, a real number and a PIN that is not easy", async () => {
    for (const o of [{ agree: false }, { phone: "12" }, { pin: "1234" }, { pin: "482719" }, { firstName: " " }, { wordingVersion: "OLD" }]) assert.equal((await open("POST", "/public/join", request(o))).status, 400, JSON.stringify(o));
  });
  it("gives no access before the branch approves, and works at once after", async () => {
    const b = await ask();
    assert.equal((await open("POST", "/public/join", b)).status, 202, "sent twice");
    assert.deepEqual((await open("GET", "/public/join/" + b.id)).body, { status: "WAITING", branch: "Branch A" });
    assert.equal((await signIn(b.phone)).status, 401);
    const list = (await t.call("GET", `/branches/${t.units.a}/join-requests`, admin)).body;
    assert.deepEqual([list.length, list[0].name, list[0].note, list[0].matches], [1, "Invented Newcomer", "I moved here.", []]);
    assert.ok(!JSON.stringify(list).includes("pin"));
    assert.equal((await decide(b.id, true)).status, 200);
    assert.equal((await open("GET", "/public/join/" + b.id)).body.status, "APPROVED");
    const { pass, ...rest } = (await signIn(b.phone)).body; assert.ok(pass); assert.deepEqual(rest, { name: "Invented Newcomer", churchId: "church-a" });
    const church = ca.church("church-a"), person = church.people.at(-1)!, account = church.accounts.at(-1)!;
    assert.equal(person.contactInfo!.email, undefined); assert.equal(account.personId, person.id); assert.ok(account.email.endsWith(".invalid"));
    const me = await t.call("GET", "/me", await token(account.id, { churchId: "church-a" }));
    assert.deepEqual(me.body.roles.map((r: any) => r.role), ["MEMBER"]);
    const consents = (await t.owner.query("SELECT kind, granted, wording_version AS w FROM consents WHERE churchapps_person_id = $1 ORDER BY id", [person.id])).rows;
    assert.deepEqual(consents, [["STORAGE", true], ["SMS", true], ["WHATSAPP", false]].map(([kind, granted]) => ({ kind, granted, w: "JOIN-DRAFT-1" })));
    assert.deepEqual((await t.owner.query("SELECT first_name, last_name, phone, note, pin_hash FROM join_requests WHERE id = $1", [b.id])).rows[0], { first_name: null, last_name: null, phone: null, note: null, pin_hash: null });
    assert.equal((await decide(b.id, true)).status, 409);
  });
  it("tells the leaders of that branch only, without the name", async () => {
    await t.owner.query("DELETE FROM notice_readers"); const b = await ask({ firstName: "Secretname" });
    const got = (await t.owner.query("SELECT u.churchapps_user_id AS who, n.title || n.body AS words FROM notice_readers r JOIN notices n ON n.id = r.notice_id JOIN users u ON u.id = r.user_id")).rows;
    assert.deepEqual(got.map((g) => g.who), ["ca-admin"]); assert.ok(!got[0].words.includes("Secretname"));
    await decide(b.id, false);
  });
  it("forgets the details of someone who is declined or takes it back", async () => {
    const b = await ask(); assert.equal((await decide(b.id, false)).status, 200);
    assert.equal((await open("GET", "/public/join/" + b.id)).body.status, "DECLINED"); assert.equal((await signIn(b.phone)).status, 401);
    const c = await ask(); assert.equal((await open("POST", `/public/join/${c.id}/withdraw`, {})).status, 200); assert.equal((await decide(c.id, true)).status, 409);
    assert.equal((await t.owner.query("SELECT count(*)::int AS n FROM join_requests WHERE id = ANY($1) AND num_nonnulls(first_name, last_name, phone, note, pin_hash) > 0", [[b.id, c.id]])).rows[0].n, 0);
    assert.equal((await open("POST", `/public/join/${b.id}/withdraw`, {})).status, 409);
  });
  it("refuses everyone but this branch's leaders and HQ", async () => {
    const b = await ask();
    for (const who of [member, finance]) { assert.equal((await t.call("GET", `/branches/${t.units.a}/join-requests`, who)).status, 403); assert.equal((await decide(b.id, true, who)).status, 403); }
    assert.equal((await decide(b.id, true, adminB)).status, 404); assert.equal((await decide(b.id, true, adminB, null, t.units.b)).status, 404);
    assert.deepEqual((await t.call("GET", `/branches/${t.units.b}/join-requests`, adminB)).body, []);
    assert.equal((await t.call("GET", `/branches/${t.units.a}/join-requests`)).status, 401);
    assert.equal((await decide(b.id, true, hq)).status, 200);
  });
  it("uses the record the branch already has, but never a child's, nor one that can sign in", async () => {
    const people = ca.church("church-a").people, add = (id: string, phone: string, o: object = {}) => people.push({ id, name: { first: "Old", last: "Member", display: "Old Member" }, householdId: "h", contactInfo: { mobilePhone: phone }, ...o });
    const b = await ask(); add("old1", b.phone); const count = people.length;
    assert.deepEqual((await t.call("GET", `/branches/${t.units.a}/join-requests`, admin)).body[0].matches, [{ id: "old1", name: "Old Member" }]);
    assert.equal((await decide(b.id, true, admin, "old1")).status, 200); assert.equal(people.length, count);
    const c = await ask(); assert.equal((await decide(c.id, true, admin, "old1")).status, 409, "already has a sign-in");
    add("kid", c.phone, { birthDate: "2020-01-01" }); assert.equal((await decide(c.id, true, admin, "kid")).status, 409);
    assert.equal((await decide(c.id, true, admin, "nobody")).status, 404); await decide(c.id, false);
  });
  it("does not tell a visitor that a number is known, but stops the approval", async () => {
    const b = await ask(); await decide(b.id, true);
    const again = await ask({ phone: b.phone }), r = await decide(again.id, true);
    assert.equal(r.status, 409); assert.match(r.body.error, /already signs in/); await decide(again.id, false);
  });
  it("can be pressed again after ChurchApps failed, and only once at the same moment", async () => {
    const b = await ask(), before = ca.church("church-a").people.length;
    ca.state.failAfterSaves = ca.state.saves; assert.equal((await decide(b.id, true)).status, 502); ca.state.failAfterSaves = Infinity;
    assert.equal((await signIn(b.phone)).status, 401);
    const both = await Promise.all([decide(b.id, true), decide(b.id, true)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]); assert.equal(ca.church("church-a").people.length, before + 1);
  });
  it("limits how many one place can send", async () => {
    const all = await Promise.all(Array.from({ length: 14 }, () => open("POST", "/public/join", request({ agree: false }), "10.8.8.8")));
    assert.ok(all.filter((r) => r.status === 429).length >= 4);
  });
  it("lets a member without email get another role, and then a longer PIN", async () => {
    const b = await ask(); await decide(b.id, true);
    const row = (await t.owner.query("SELECT ra.id FROM role_assignments ra JOIN pin_sign_ins p ON p.user_id = ra.user_id WHERE p.phone LIKE '%' || $1", [b.phone.slice(1)])).rows[0].id, path = `/branches/${t.units.a}/team/${row}`;
    assert.equal((await t.call("POST", path + "/role", admin, { role: "BRANCH_ADMIN" })).status, 403);
    assert.equal((await t.call("POST", path + "/role", member, { role: "FOLLOW_UP_WORKER" })).status, 403);
    assert.equal((await t.call("POST", path + "/role", adminB, { role: "FOLLOW_UP_WORKER" })).status, 404);
    assert.equal((await t.call("POST", path + "/role", admin, { role: "FOLLOW_UP_WORKER" })).status, 201);
    assert.equal((await signIn(b.phone)).status, 403);
    const pin = await t.call("POST", path + "/pin", admin, { phone: null }); assert.equal(pin.body.digits, 6);
  });
});
