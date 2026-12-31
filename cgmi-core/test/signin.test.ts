import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { decodeJwt } from "jose";
import { easyPin } from "../src/signin/pin.ts";
import { setup, token } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>;
const ids: Record<string, string> = {}, tokens: Record<string, string> = {}, PHONE: Record<string, string> = { member: "08031110001", worker: "08031110002", admin: "08031110003", pastor: "08031110004" };
// Each caller counts as a different place, so that the limit on requests is tested only where that is the point.
let place = 0;
const send = async (body: object | null, cookie = "", from = "10.0.0." + ++place, path = "/signin") => {
  const r = await t.fetch(path, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", "X-Forwarded-For": from, ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const set = r.headers.get("set-cookie");
  return { status: r.status, body: (await r.json()) as any, set, cookie: set?.split(";")[0] ?? "" };
};
const give = (by: string, who: string, phone: string | null = PHONE[who]!, branch = t.units.a) => t.call("POST", `/branches/${branch}/team/${ids[who]}/pin`, by === "hq" ? t.hqToken : tokens[by], { phone });
const NEW: Record<number, string> = { 4: "4827", 6: "482719" };
/** A starting PIN, then their own. */
const ready = async (who: string, by = "hq") => { const g = await give(by, who); assert.equal(g.status, 201, JSON.stringify(g.body)); const r = await send({ phone: PHONE[who], pin: g.body.startPin, newPin: NEW[g.body.digits] }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.cookie; };

before(async () => {
  t = await setup();
  for (const [who, role, unit] of [["member", "MEMBER", t.units.a], ["worker", "FOLLOW_UP_WORKER", t.units.a], ["admin", "BRANCH_ADMIN", t.units.a], ["pastor", "BRANCH_PASTOR", t.units.a], ["adminB", "BRANCH_ADMIN", t.units.b], ["overseer", "REGIONAL_OVERSEER", t.units.south]] as const) {
    ids[who] = await t.grant("ca-" + who, unit, role); tokens[who] = await token("ca-" + who);
  }
});
after(() => t.close());

describe("signing in with a phone number and PIN", () => {
  it("knows an easy PIN", () => {
    for (const p of ["1111", "1234", "4321", "1212", "123123", "654321", "0001"]) assert.equal(easyPin(p, "+2348031110001"), true, p);
    for (const p of ["4827", "482719", "1235"]) assert.equal(easyPin(p, "+2348031110001"), false, p);
  });
  it("makes the person choose their own PIN first, then remembers the phone", async () => {
    const g = await give("admin", "member");
    assert.equal(g.status, 201); assert.match(g.body.startPin, /^\d{4}$/);
    const first = await send({ phone: PHONE.member, pin: g.body.startPin });
    assert.deepEqual(first.body, { choose: true, digits: 4 }); assert.equal(first.set, null);
    for (const newPin of ["1234", "0001", g.body.startPin, "482719", "4321", "7777", "1212"]) assert.equal((await send({ phone: PHONE.member, pin: g.body.startPin, newPin })).status, 400, newPin);
    const done = await send({ phone: "+234 803 111 0001", pin: g.body.startPin, newPin: "4827" });
    assert.equal(done.status, 200);
    assert.equal(decodeJwt(done.body.pass).id, "ca-member");
    for (const word of ["HttpOnly", "Secure", "SameSite=Strict"]) assert.ok(done.set!.includes(word));
    assert.deepEqual((await send(null, done.cookie)).body, { name: "Invented", digits: 4 });
    const again = await send({ pin: "4827" }, done.cookie);
    assert.equal(again.status, 200); assert.ok(again.body.pass); assert.equal(again.set, null);
    assert.equal((await send({ phone: PHONE.member, pin: g.body.startPin })).status, 401, "the starting PIN is dead");
  });
  it("gives a pass that ChurchApps takes, but not our own service", async () => {
    const r = await send({ phone: PHONE.member, pin: "4827" });
    assert.equal((await t.call("GET", "/me", r.body.pass)).status, 401);
    const { id, exp, iat, ...rest } = decodeJwt(r.body.pass);
    assert.deepEqual(rest, {}); assert.equal(id, "ca-member"); assert.equal(exp! - iat!, 300);
  });
  it("does not show whether a number is known", async () => {
    const a = await send({ phone: PHONE.member, pin: "9041" }), b = await send({ phone: "08039998888", pin: "9041" }), c = await send({ phone: "not a phone", pin: "9041" });
    assert.deepEqual([a.status, a.body], [b.status, b.body]); assert.deepEqual([c.status, c.body], [b.status, b.body]);
    assert.equal((await send({ pin: "4827" })).status, 401);
    assert.deepEqual((await send(null, "cgmi_phone=" + "x".repeat(43))).body, { name: null });
  });
  it("locks after five wrong tries, even all at once, while the owner's own phone still works", async () => {
    const cookie = await ready("member");
    const tries = await Promise.all(Array.from({ length: 12 }, () => send({ phone: PHONE.member, pin: "9041" })));
    assert.equal(tries.filter((r) => r.status === 401).length, 5); assert.equal(tries.filter((r) => r.status === 429).length, 7);
    const right = await send({ phone: PHONE.member, pin: "4827" });
    assert.equal(right.status, 429); assert.match(right.body.error, /15 minutes/);
    assert.equal((await send({ pin: "4827" }, cookie)).status, 200);
    // The second time is longer, the third a day.
    for (const [hours, words] of [[1, /1 hour,/], [24, /24 hours/]] as const) {
      await t.owner.query("UPDATE pin_sign_ins SET locked_until = now() - interval '1 second'");
      for (let i = 0; i < 5; i++) assert.equal((await send({ phone: PHONE.member, pin: "9041" })).status, 401, String(hours));
      assert.match((await send({ phone: PHONE.member, pin: "4827" })).body.error, words);
    }
    assert.equal((await t.owner.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'pin.locked'")).rows[0].n, 3);
  });
  it("locks a remembered phone too", async () => {
    const cookie = await ready("member");
    for (let i = 0; i < 5; i++) assert.equal((await send({ pin: "9041" }, cookie)).status, 401);
    assert.equal((await send({ pin: "4827" }, cookie)).status, 429);
  });
  it("asks leaders and workers for six digits", async () => {
    for (const who of ["worker", "admin", "pastor"]) { await ready(who); assert.equal((await send({ phone: PHONE[who], pin: "482719" })).status, 200); }
  });
  it("forgets every phone when a new PIN is given or chosen", async () => {
    const cookie = await ready("member"), other = (await send({ phone: PHONE.member, pin: "4827" })).cookie;
    assert.equal((await send({ pin: "4827", newPin: "7305" }, cookie)).status, 200);
    assert.deepEqual((await send(null, other)).body, { name: null }); assert.equal((await send(null, cookie)).body.digits, 4);
    assert.equal((await give("admin", "member", null)).status, 201, "the number is kept");
    assert.deepEqual((await send(null, cookie)).body, { name: null }); assert.equal((await send({ phone: PHONE.member, pin: "7305" })).status, 401);
  });
  it("forgets a phone when asked, and does not remember one unless wanted", async () => {
    const cookie = await ready("member");
    assert.equal((await send({}, cookie, undefined, "/signin/forget")).status, 200);
    assert.deepEqual((await send(null, cookie)).body, { name: null });
    assert.equal((await send({ phone: PHONE.member, pin: "4827", remember: false })).set, null);
  });
  it("refuses an old starting PIN", async () => {
    const g = await give("hq", "member");
    await t.owner.query("UPDATE pin_sign_ins SET start_until = now() - interval '1 minute'");
    assert.equal((await send({ phone: PHONE.member, pin: g.body.startPin, newPin: "4827" })).status, 403);
    await ready("member");
  });
  it("stops people whose role ended, who moved up, or who joined headquarters", async () => {
    const more = await t.grant("ca-member", t.units.a, "FINANCE_OFFICER");
    assert.match((await send({ phone: PHONE.member, pin: "4827" })).body.error, /6 digits/);
    await t.call("POST", `/role-assignments/${more}/revoke`, t.hqToken);
    ids.riser = await t.grant("ca-riser", t.units.a, "MEMBER"); PHONE.riser = "08031110005"; await ready("riser");
    const up = await t.grant("ca-riser", t.units.south, "REGIONAL_OVERSEER");
    assert.equal((await send({ phone: PHONE.riser, pin: "4827" })).status, 403);
    await t.call("POST", `/role-assignments/${up}/revoke`, t.hqToken);
    assert.equal((await give("admin", "riser")).status, 403, "their account may still reach further");
    assert.equal((await send({ phone: PHONE.member, pin: "4827" })).status, 200);
    await t.owner.query("UPDATE users SET disabled = true WHERE churchapps_user_id = 'ca-member'");
    assert.equal((await send({ phone: PHONE.member, pin: "4827" })).status, 403);
    await t.owner.query("UPDATE users SET disabled = false WHERE churchapps_user_id = 'ca-member'");
  });
  it("limits requests from one place", async () => {
    const all = await Promise.all(Array.from({ length: 70 }, () => send(null, "", "10.9.9.9")));
    assert.ok(all.some((r) => r.status === 429));
    assert.equal((await send(null)).status, 200);
  });
});

describe("giving PINs", () => {
  it("lets only HQ do it for pastors and church admins", async () => {
    for (const who of ["admin", "pastor"]) assert.equal((await give("admin", who)).status, 403, who);
    assert.equal((await give("pastor", "admin")).status, 403);
    assert.equal((await give("hq", "admin")).status, 201);
    assert.equal((await give("pastor", "worker")).status, 201);
  });
  it("refuses members, workers, other branches and strangers", async () => {
    for (const who of ["member", "worker"]) assert.equal((await give(who, "member")).status, 403, who);
    assert.equal((await give("overseer", "member")).status, 403);
    assert.equal((await give("adminB", "member")).status, 404);
    assert.equal((await give("adminB", "member", PHONE.member, t.units.b)).status, 404);
    assert.equal((await t.call("POST", `/branches/${t.units.a}/team/${ids.member}/pin`, undefined, { phone: null })).status, 401);
  });
  it("does not let a church admin reset someone who also works in another branch", async () => {
    const x = await t.grant("ca-member", t.units.b, "FINANCE_OFFICER");
    assert.equal((await give("admin", "member")).status, 403);
    await t.call("POST", `/role-assignments/${x}/revoke`, t.hqToken);
  });
  it("keeps one number for one person, until they leave", async () => {
    await ready("worker");
    assert.equal((await give("admin", "member", PHONE.worker)).status, 409);
    assert.equal((await give("admin", "member", "12")).status, 400);
    await t.owner.query("UPDATE role_assignments SET revoked_at = now() WHERE id = $1", [ids.worker]);
    assert.equal((await give("admin", "member", PHONE.worker)).status, 201);
  });
  it("shows only the end of the number, and keeps PINs out of the record of changes", async () => {
    const g = await give("admin", "member", PHONE.member), team = await t.call("GET", `/branches/${t.units.a}/team`, tokens.admin);
    const row = team.body.people.find((p: any) => p.id === ids.member);
    assert.deepEqual([row.phoneEnds, row.pinWaiting], ["0001", true]);
    const log = JSON.stringify((await t.owner.query("SELECT before, after FROM audit_log WHERE action LIKE 'pin.%'")).rows);
    assert.ok(!log.includes(g.body.startPin + '"') && !log.includes("8031110001"));
    assert.ok(!(await t.owner.query("SELECT pin_hash FROM pin_sign_ins")).rows.some((r) => r.pin_hash.includes(g.body.startPin + ":")));
  });
});
