import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import { today } from "../src/members/check.ts";
import { type MessageProvider, type Outgoing, Refused, Unreachable } from "../src/messages/provider.ts";
import { sendRound } from "../src/messages/sender.ts";
import { fakeChurchApps } from "./fake-churchapps.ts";
import { noon, setup, testSms, token } from "./helpers.ts";

class Fake implements MessageProvider {
  name = "fake"; live = true; sent: Outgoing[] = []; fail: ((m: Outgoing) => Error | null) | null = null; state: "DELIVERED" | "FAILED" | "WAITING" = "WAITING"; delayMs = 0;
  async send(m: Outgoing) { if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs)); const e = this.fail?.(m); if (e) throw e; this.sent.push(m); return { id: "id" + this.sent.length, costKobo: 700 }; }
  async status() { return this.state; }
}
const fake = new Fake(), sms = testSms({ provider: fake });
let t: Awaited<ReturnType<typeof setup>>, ca: Awaited<ReturnType<typeof fakeChurchApps>>, a: string, b: string, A: string, B: string, n = 0;
before(async () => {
  ca = await fakeChurchApps(); t = await setup(ca.url, sms); A = `/branches/${t.units.a}`; B = `/branches/${t.units.b}`;
  for (const x of ["a", "b"] as const) await t.call("PATCH", "/units/" + t.units[x], t.hqToken, { churchappsChurchId: "ch-" + x });
  await t.grant("admin-a", t.units.a, "BRANCH_ADMIN"); await t.grant("pastor-a", t.units.a, "BRANCH_PASTOR"); await t.grant("pastor-b", t.units.b, "BRANCH_PASTOR"); await t.grant("overseer", t.units.south, "REGIONAL_OVERSEER");
  for (const r of ["FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"]) await t.grant(r, t.units.a, r);
  a = await token("admin-a", { churchId: "ch-a" }); b = await token("pastor-b", { churchId: "ch-b" });
  assert.equal((await t.call("POST", A + "/messages/preview", a, bulk())).status, 409, "needs a number to call first");
  for (const [p, j] of [[A, a], [B, b]] as const) assert.equal((await t.call("POST", p + "/sms-settings", j, { contactPhone: "08099999999" })).status, 200);
});
after(async () => { await t.close(); await ca.close(); });
beforeEach(async () => {
  Object.assign(fake, { sent: [], fail: null, state: "WAITING", delayMs: 0 }); Object.assign(sms, { now: noon, testNumbers: null, dailyLimitKobo: 1_000_000 });
  ca.church("ch-a").people = []; ca.church("ch-b").people = [];
  await t.owner.query("UPDATE messages SET status = 'STOPPED' WHERE status = 'QUEUED'"); await t.owner.query("UPDATE first_timers SET status = 'NOT_INTERESTED'");
});
const bulk = (body = "Hello {first_name}") => ({ kind: "BULK", to: "EVERYONE", body });
const phoneNo = () => "+234803" + String(2000000 + n++);
const person = async (o: { sms?: boolean | null; phone?: string; [k: string]: unknown } = {}, church = "ch-a") => {
  const { sms: agreed = true, phone = phoneNo(), ...rest } = o, id = "p" + randomUUID();
  ca.church(church).people.push({ id, name: { first: "Ada", last: "Invented", display: "Ada Invented" }, householdId: "h", birthDate: "1985-06-05", contactInfo: { mobilePhone: phone }, ...rest } as any);
  if (agreed !== null) await consent(id, agreed, church);
  return { id, phone };
};
const consent = (id: string, granted: boolean, church = "ch-a", on = "2026-01-05") => t.owner.query("INSERT INTO consents (branch_id, churchapps_person_id, kind, granted, wording_version, obtained_on, recorded_by) SELECT $1, $2, 'SMS', $3, 'DRAFT-2', $4, id FROM users LIMIT 1", [church === "ch-a" ? t.units.a : t.units.b, id, granted, on]);
const preview = async (body: object = bulk()) => { const r = await t.call("POST", A + "/messages/preview", a, body); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const confirm = (id: string, jwt = a) => t.call("POST", `${A}/messages/${id}/confirm`, jwt);
const round = () => sendRound(t.pool, sms);
const get = async (id: string) => (await t.call("GET", A + "/messages", a)).body.items.find((m: any) => m.id === id);
const firstTimer = async (o: object = {}) => { const e = { id: randomUUID(), name: "Bola Invented", phone: phoneNo(), visitedOn: today(), isChild: false, storage: true, sms: true, whatsapp: false, wordingVersion: "DRAFT-2", ...o }; assert.equal((await t.call("POST", A + "/first-timers", a, e)).status, 201); return e; };

describe("preview", () => {
  it("shows people and cost in whole kobo, and sends nothing", async () => {
    await person(); await person({ name: { first: "Ọlá", last: "X", display: "Ọlá X" } });
    const p = await preview(bulk("Hello {first_name}" + "a".repeat(50)));
    assert.equal(p.people, 2); assert.equal(p.parts, 3); assert.equal(p.shortParts, true); assert.equal(p.estimatedKobo, 3 * 649);
    await round(); assert.equal(fake.sent.length, 0); assert.equal((await t.call("GET", A + "/messages", a)).body.items.some((m: any) => m.id === p.id), false);
  });
  it("leaves out everyone who must be left out, and says why", async () => {
    const ok = await person(); await person({ phone: ok.phone }); await person({ sms: false }); await person({ sms: null }); await person({ phone: "12" }); await person({ birthDate: "2015-01-01" }); await person({ birthDate: undefined, householdRole: "Child" }); await person({ membershipStatus: "Deceased" }); await person({ smsOptedOut: true });
    const out = await person(); await t.call("POST", B + "/opt-outs", b, { phone: out.phone });
    const p = await preview(); assert.equal(p.people, 1); assert.deepEqual(p.leftOut, { noConsent: 2, optedOut: 2, under18: 2, badPhone: 1, samePhone: 1, notTestNumber: 0 });
  });
  it("only a newer consent lifts an opt-out", async () => {
    const x = await person(); await t.call("POST", A + "/opt-outs", a, { phone: x.phone }); assert.equal((await preview()).people, 0);
    await consent(x.id, true); assert.equal((await preview()).people, 0, "an old paper form entered later does not count");
    await consent(x.id, true, "ch-a", today()); assert.equal((await preview()).people, 1);
  });
  it("can send to one group or to first-timers", async () => {
    const x = await person(); await person(); ca.church("ch-a").groups = [{ id: "g1", name: "Choir", members: [x.id] }];
    assert.equal((await preview({ kind: "BULK_GROUP", groupId: "g1", body: "Hi" })).people, 1); assert.equal((await t.call("POST", A + "/messages/preview", a, { kind: "BULK_GROUP", groupId: "zz", body: "Hi" })).status, 404);
    await firstTimer(); await firstTimer({ sms: false }); const p = await preview({ kind: "BULK", to: "FIRST_TIMERS", body: "Hi {first_name}" }); assert.equal(p.people, 1); assert.match(p.example, /^Hi Bola\nTo stop: call 08099999999$/);
  });
  it("refuses a very long message", async () => { await person(); assert.equal((await t.call("POST", A + "/messages/preview", a, bulk("ọ".repeat(400)))).status, 400); assert.equal((await t.call("POST", A + "/messages/preview", a, bulk("a".repeat(601)))).status, 400); });
});

describe("sending", () => {
  it("sends once to each person after confirming, and shows delivery", async () => {
    await person(); await person(); const p = await preview(), r = await Promise.all([confirm(p.id), confirm(p.id)]);
    assert.deepEqual(r.map((x) => x.status), [200, 200]); await Promise.all([round(), round()]); await round();
    assert.equal(fake.sent.length, 2); assert.equal(fake.sent[0]!.body, "Hello Ada\nTo stop: call 08099999999"); assert.equal((await t.owner.query("SELECT 1 FROM audit_log WHERE entity_id = $1", [p.id])).rowCount, 1);
    let m = await get(p.id); assert.equal(m.status, "DONE"); assert.deepEqual(m.counts, { SENT: 2 }); assert.equal(m.costKobo, 1400);
    fake.state = "DELIVERED"; await t.owner.query("UPDATE message_recipients SET check_after = now() WHERE message_id = $1", [p.id]); await round(); m = await get(p.id); assert.deepEqual(m.counts, { DELIVERED: 2 });
  });
  it("after a crash midway, carries on without sending to anyone twice", async () => {
    await person(); await person(); await person(); const p = await preview(); await confirm(p.id);
    await t.owner.query("UPDATE message_recipients SET status = 'SENDING' WHERE id = (SELECT min(id) FROM message_recipients WHERE message_id = $1)", [p.id]);
    await round(); assert.equal(fake.sent.length, 2); assert.deepEqual((await get(p.id)).counts, { UNKNOWN: 1, SENT: 2 });
  });
  it("two senders at once never send the same one twice", async () => { for (let i = 0; i < 6; i++) await person(); fake.delayMs = 15; const p = await preview(); await confirm(p.id); await Promise.all([round(), round(), round()]); assert.equal(new Set(fake.sent.map((m) => m.to)).size, 6); assert.equal(fake.sent.length, 6); });
  it("an unclear answer is not retried", async () => { await person(); fake.fail = () => new Error("timeout"); const p = await preview(); await confirm(p.id); await round(); fake.fail = null; await round(); assert.equal(fake.sent.length, 0); assert.deepEqual((await get(p.id)).counts, { UNKNOWN: 1 }); });
  it("waits while the provider cannot be reached", async () => { await person(); fake.fail = () => new Unreachable("x"); const p = await preview(); await confirm(p.id); await round(); assert.deepEqual((await get(p.id)).counts, { QUEUED: 1 }); fake.fail = null; await round(); assert.deepEqual((await get(p.id)).counts, { SENT: 1 }); });
  it("stops after five refusals in a row", async () => { for (let i = 0; i < 8; i++) await person(); let calls = 0; fake.fail = () => { calls++; return new Refused("BSNG-1"); }; const p = await preview(); await confirm(p.id); await round(); const m = await get(p.id); assert.equal(calls, 5); assert.equal(m.status, "STOPPED"); assert.deepEqual(m.counts, { FAILED: 5, SKIPPED: 3 }); });
  it("respects an opt-out or withdrawn consent after the preview", async () => {
    const x = await person(), y = await person(); await person(); const p = await preview(); await confirm(p.id); await t.call("POST", A + "/opt-outs", a, { phone: x.phone }); await consent(y.id, false);
    await round(); assert.equal(fake.sent.length, 1); assert.deepEqual((await get(p.id)).counts, { SKIPPED: 2, SENT: 1 });
  });
  it("test numbers block everyone else, at preview and at sending", async () => {
    const x = await person(), y = await person(); sms.testNumbers = new Set([x.phone]); assert.equal((await preview()).leftOut.notTestNumber, 1);
    sms.testNumbers = null; const p = await preview(); await confirm(p.id); sms.testNumbers = new Set([y.phone]); await round(); assert.deepEqual(fake.sent.map((m) => m.to), [y.phone]);
  });
  it("only between 8am and 8pm, and never the next day", async () => {
    await person(); const p = await preview(), night = () => new Date(noon().getTime() + 9 * 3600_000); sms.now = night; assert.equal((await confirm(p.id)).status, 409);
    sms.now = noon; await confirm(p.id); sms.now = night; await round(); assert.equal(fake.sent.length, 0); assert.equal((await get(p.id)).status, "QUEUED");
    sms.now = () => new Date(noon().getTime() + 24 * 3600_000); await round(); assert.equal(fake.sent.length, 0); assert.equal((await get(p.id)).status, "STOPPED");
  });
  it("old previews and the daily limit are refused", async () => {
    await person(); const p = await preview(); await t.owner.query("UPDATE messages SET created_at = now() - interval '16 minutes' WHERE id = $1", [p.id]); assert.equal((await confirm(p.id)).status, 409);
    const spent = (await t.owner.query("SELECT sum(estimated_kobo)::int AS n FROM messages WHERE branch_id = $1 AND confirmed_at IS NOT NULL", [t.units.a])).rows[0].n; sms.dailyLimitKobo = spent + 649;
    const two = [(await preview()).id, (await preview()).id]; assert.deepEqual((await Promise.all(two.map((id) => confirm(id)))).map((r) => r.status).sort(), [200, 409]);
  });
});

describe("birthday and welcome", () => {
  it("birthdays: adults today, once", async () => {
    const day = today().slice(4); await person({ birthDate: "1980" + day }); await person({ birthDate: "2020" + day }); await person({ birthDate: "1980-" + (day === "-01-02" ? "01-03" : "01-02") });
    assert.deepEqual((await t.call("GET", A + "/message-suggestions", a)).body.birthdays, ["Ada Invented"]);
    const x = { kind: "BIRTHDAY", body: "Happy birthday {first_name}" }, [p, q] = [await preview(x), await preview(x)]; assert.equal(p.people, 1); assert.equal((await confirm(p.id)).status, 200); assert.equal((await confirm(q.id)).status, 409, "a second preview cannot repeat it"); await round(); assert.equal((await preview(x)).people, 0);
  });
  it("welcome: recent first-timers, once", async () => {
    await firstTimer(); await firstTimer({ visitedOn: "2020-01-05" }); const x = { kind: "WELCOME", body: "Welcome {first_name}" }, p = await preview(x); assert.equal(p.people, 1); await confirm(p.id); await round(); assert.equal(fake.sent.length, 1); assert.equal((await preview(x)).people, 0);
  });
});

describe("privacy", () => {
  it("removing a first-timer's details also clears message history and stops a waiting SMS", async () => { const f = await firstTimer(), p = await preview({ kind: "WELCOME", body: "Hi" }); await confirm(p.id); await t.call("POST", `${A}/first-timers/${f.id}/remove-details`, a); await round(); assert.equal(fake.sent.length, 0); assert.equal((await t.owner.query("SELECT 1 FROM message_recipients WHERE phone = $1", [f.phone])).rowCount, 0); });
  it("numbers are erased after 90 days, and from unused previews after an hour", async () => {
    await person(); const [p, q] = [await preview(), await preview()]; await confirm(p.id); await round();
    await t.owner.query("UPDATE messages SET created_at = now() - CASE WHEN id = $1 THEN interval '91 days' ELSE interval '2 hours' END WHERE id IN ($1,$2)", [p.id, q.id]); await round();
    assert.equal((await t.owner.query("SELECT 1 FROM message_recipients WHERE message_id IN ($1,$2) AND (phone IS NOT NULL OR first_name IS NOT NULL)", [p.id, q.id])).rowCount, 0); assert.equal((await get(p.id)).people, 1);
  });
  it("no phones in the audit log or in answers", async () => { await person(); await preview(); assert.doesNotMatch(JSON.stringify([(await t.owner.query("SELECT * FROM audit_log")).rows, (await t.call("GET", A + "/messages", a)).body.items]), /\+234/); });
  it("the service cannot change or delete opt-outs", async () => { for (const q of ["DELETE FROM opt_outs", "UPDATE opt_outs SET phone = '+2348031111111'", "DELETE FROM messages"]) await assert.rejects(t.pool.query(q), /permission denied/); });
});

describe("who may do it", () => {
  const all = (base: string, id: string) => [["GET", base + "/messages"], ["POST", base + "/sms-settings", { contactPhone: "08031234567" }], ["POST", base + "/opt-outs", { phone: "08031234567" }], ["GET", base + "/message-groups"], ["GET", base + "/message-suggestions"], ["POST", base + "/messages/preview", bulk()], ["POST", `${base}/messages/${id}/confirm`]] as [string, string, unknown?][];
  for (const who of ["FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER", "overseer"]) it(`${who} is refused`, async () => { await person(); const p = await preview(), j = await token(who, { churchId: "ch-a" }); for (const [m, u, x] of all(A, p.id)) assert.equal((await t.call(m, u, j, x)).status, 403, u); });
  it("Branch B can do nothing in Branch A, whichever church the login names", async () => { await person(); const p = await preview(); for (const j of [b, await token("pastor-b", { churchId: "ch-a" })]) for (const [m, u, x] of all(A, p.id)) assert.equal((await t.call(m, u, j, x)).status, 404, u); });
  it("a message cannot be confirmed through another branch or by someone who did not see the price", async () => { await person(); const p = await preview(); assert.equal((await t.call("POST", `${B}/messages/${p.id}/confirm`, b)).status, 404); assert.equal((await confirm(p.id, await token("pastor-a", { churchId: "ch-a" }))).status, 404); });
  it("the login must be for the same branch", async () => assert.equal((await t.call("POST", A + "/messages/preview", await token("ca-hq", { churchId: "ch-b" }), bulk())).status, 409));
});
