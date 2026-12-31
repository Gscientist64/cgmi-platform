import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { type MessageProvider, type Outgoing, Refused, Unreachable } from "../src/messages/provider.ts";
import { sendRound } from "../src/messages/sender.ts";
import { fields, fill, WhatsAppCloud } from "../src/messages/whatsapp.ts";
import { ConsoleEmail, type Note, type PushProvider } from "../src/notices/provider.ts";
import { noticeRound } from "../src/notices/sender.ts";
import { fakeChurchApps } from "./fake-churchapps.ts";
import { setup, testSms, token } from "./helpers.ts";

class Fake implements MessageProvider {
  name: string; live = true; sent: Outgoing[] = []; fail: Error | null = null;
  constructor(name: string) { this.name = name; }
  async send(m: Outgoing) { if (this.fail) throw this.fail; this.sent.push(m); return { id: "id" + this.sent.length, costKobo: null }; }
  async status() { return "WAITING" as const; }
}
const wa = new Fake("fake-whatsapp"), text = new Fake("fake"), sms = testSms({ provider: text });
sms.whatsapp = { provider: wa, priceKobo: 8400, dailyLimitKobo: 5_000_000, testNumbers: null };
const pushed: Note[] = [], push: PushProvider = { name: "fake", live: true, publicKey: "k", async send(_to, n) { pushed.push(n); } }, notices = { email: new ConsoleEmail(), push, emailsPerDay: 300 };
let t: Awaited<ReturnType<typeof setup>>, ca: Awaited<ReturnType<typeof fakeChurchApps>>, A: string, B: string, n = 0; const j: Record<string, string> = {};
before(async () => {
  ca = await fakeChurchApps(); t = await setup(ca.url, sms, undefined, notices); A = `/branches/${t.units.a}`; B = `/branches/${t.units.b}`;
  for (const x of ["a", "b"] as const) await t.call("PATCH", "/units/" + t.units[x], t.hqToken, { churchappsChurchId: "ch-" + x });
  for (const r of ["BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"]) { await t.grant(r, t.units.a, r); j[r] = await token(r, { churchId: "ch-a" }); }
  await t.grant("pastor-b", t.units.b, "BRANCH_PASTOR"); j.b = await token("pastor-b", { churchId: "ch-b" }); await t.grant("overseer", t.units.south, "REGIONAL_OVERSEER"); j.overseer = await token("overseer", { churchId: "ch-a" });
  for (const [p, w] of [[A, j.BRANCH_ADMIN], [B, j.b]]) assert.equal((await t.call("POST", p + "/sms-settings", w, { contactPhone: "08099999999" })).status, 200);
});
after(async () => { await t.close(); await ca.close(); });
beforeEach(() => { wa.sent = []; text.sent = []; wa.fail = null; pushed.length = 0; ca.church("ch-a").people = []; ca.church("ch-b").people = []; });
const person = async (o: { sms?: boolean; whatsapp?: boolean; church?: "a" | "b"; [k: string]: unknown } = {}) => {
  const { sms: s = true, whatsapp = true, church = "a", ...rest } = o, id = "p" + randomUUID(), phone = "+234803" + String(3000000 + n++);
  ca.church("ch-" + church).people.push({ id, name: { first: "Ada", last: "Invented", display: "Ada Invented" }, householdId: "h", birthDate: "1985-06-05", contactInfo: { mobilePhone: phone }, ...rest } as any);
  for (const [kind, granted] of [["SMS", s], ["WHATSAPP", whatsapp]]) await t.owner.query("INSERT INTO consents (branch_id, churchapps_person_id, kind, granted, wording_version, obtained_on, recorded_by) SELECT $1, $2, $3, $4, 'DRAFT-2', '2026-01-05', id FROM users LIMIT 1", [t.units[church], id, kind, granted]);
  return { id, phone };
};
const book = async (add: string[], name = "Choir " + n++) => { const id = randomUUID(); assert.equal((await t.call("POST", A + "/phonebooks", j.BRANCH_ADMIN, { id, name, kind: "DEPARTMENT" })).status, 201); if (add.length) assert.equal((await t.call("POST", `${A}/phonebooks/${id}/people`, j.BRANCH_ADMIN, { add, remove: [] })).status, 200); return id; };
const preview = (body: object, who = j.BRANCH_ADMIN) => t.call("POST", A + "/messages/preview", who, { body: "Hello {first_name}", ...body });
const confirm = (id: string) => t.call("POST", `${A}/messages/${id}/confirm`, j.BRANCH_ADMIN);

describe("phonebooks", () => {
  it("can be made, filled, changed and removed, and count their people", async () => {
    const x = await person(), y = await person(), id = await book([x.id, y.id], "Ushers");
    const list = async () => (await t.call("GET", A + "/phonebooks", j.BRANCH_PASTOR)).body as any[];
    assert.deepEqual((({ name, kind, people }) => ({ name, kind, people }))((await list()).find((b) => b.id === id)), { name: "Ushers", kind: "DEPARTMENT", people: 2 });
    assert.equal((await t.call("POST", `${A}/phonebooks/${id}/people`, j.BRANCH_ADMIN, { add: [], remove: [x.id] })).body.people, 1);
    const seen = (await t.call("GET", `${A}/phonebooks/${id}/people`, j.BRANCH_ADMIN)).body.people; assert.deepEqual(seen.map((p: any) => [p.id === y.id, p.on, p.sms, p.whatsapp]).sort(), [[false, false, true, true], [true, true, true, true]]);
    assert.equal((await t.call("POST", `${A}/phonebooks/${id}/remove`, j.BRANCH_ADMIN)).status, 200); assert.ok(!(await list()).some((b) => b.id === id)); assert.equal((await t.owner.query("SELECT 1 FROM phonebook_people WHERE phonebook_id = $1", [id])).rowCount, 0);
    assert.equal((await t.call("POST", A + "/phonebooks", j.BRANCH_ADMIN, { id: randomUUID(), name: "Ushers", kind: "DEPARTMENT" })).status, 201, "the name is free again");
  });
  it("refuses a second one with the same name, but pressing twice makes one", async () => {
    const id = randomUUID(), make = (o: object) => t.call("POST", A + "/phonebooks", j.BRANCH_ADMIN, { id, name: "Pastors", kind: "PASTORS", ...o });
    assert.equal((await make({})).status, 201); assert.equal((await make({})).status, 201); assert.equal((await make({ id: randomUUID(), name: "pastors" })).status, 409);
  });
  it("only leaders of the branch use them, and another branch cannot see, fill or send to one", async () => {
    const x = await person(), id = await book([x.id]);
    for (const r of ["FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER", "overseer"]) { assert.equal((await t.call("GET", A + "/phonebooks", j[r])).status, 403); assert.equal((await t.call("GET", `${A}/phonebooks/${id}/people`, j[r])).status, 403); assert.equal((await t.call("POST", A + "/phonebooks", j[r], { id: randomUUID(), name: "X", kind: "OTHER" })).status, 403); }
    assert.equal((await t.call("GET", A + "/phonebooks", j.b)).status, 404); assert.equal((await t.call("GET", `${B}/phonebooks/${id}/people`, j.b)).status, 404); assert.equal((await t.call("POST", `${B}/phonebooks/${id}/people`, j.b, { add: [], remove: [x.id] })).status, 404); assert.equal((await t.call("POST", `${B}/phonebooks/${id}/remove`, j.b)).status, 404);
    assert.equal((await t.call("POST", B + "/messages/preview", j.b, { kind: "BULK_PHONEBOOK", phonebookId: id, body: "Hi" })).status, 404); assert.equal((await t.call("GET", A + "/phonebooks")).status, 401);
  });
  it("takes only members of the branch, and never shows children", async () => {
    const other = await person({ church: "b" }), id = await book([]); await person({ birthDate: "2016-01-01" }); await person({ householdRole: "Child" });
    assert.equal((await t.call("POST", `${A}/phonebooks/${id}/people`, j.BRANCH_ADMIN, { add: [other.id], remove: [] })).status, 400);
    assert.equal((await t.call("GET", `${A}/phonebooks/${id}/people`, j.BRANCH_ADMIN)).body.people.length, 0);
  });
});

describe("sending to a phonebook", () => {
  it("SMS goes only to people on it who agreed to SMS", async () => {
    const x = await person(), y = await person({ sms: false }); await person(); const p = (await preview({ kind: "BULK_PHONEBOOK", phonebookId: await book([x.id, y.id]) })).body;
    assert.equal(p.people, 1); assert.equal(p.leftOut.noConsent, 1); assert.equal((await confirm(p.id)).status, 200); await sendRound(t.pool, sms); assert.deepEqual(text.sent.map((m) => m.to), [x.phone]); assert.equal(wa.sent.length, 0);
  });
  it("WhatsApp needs its own consent, costs per person, and fills the approved wording", async () => {
    const x = await person({ sms: false }), y = await person({ whatsapp: false }); const p = (await preview({ kind: "BULK_PHONEBOOK", phonebookId: await book([x.id, y.id]), channel: "WHATSAPP", body: "Dear {first_name},\nservice is at 9.\n\n" + "Come early. ".repeat(30) })).body;
    assert.equal(p.people, 1); assert.equal(p.parts, 1); assert.equal(p.estimatedKobo, 8400); assert.match(p.example, /^Hello Ada, this is a message from Branch A: Dear Ada, service is at 9\. Come/);
    assert.equal((await confirm(p.id)).status, 200); await sendRound(t.pool, sms); assert.equal(text.sent.length, 0); assert.equal(wa.sent.length, 1); assert.equal(wa.sent[0]!.to, x.phone); assert.equal(wa.sent[0]!.fields!.length, 4); assert.ok(wa.sent[0]!.fields!.every((f) => f && !/[\n\t]| {4}/.test(f)));
    const item = (await t.call("GET", A + "/messages", j.BRANCH_ADMIN)).body.items.find((m: any) => m.id === p.id); assert.equal(item.channel, "WHATSAPP"); assert.equal(item.live, true);
  });
  it("an opt-out and a changed mind stop WhatsApp too", async () => {
    const x = await person(), y = await person(), id = await book([x.id, y.id]); await t.call("POST", A + "/opt-outs", j.BRANCH_ADMIN, { phone: x.phone });
    const p = (await preview({ kind: "BULK_PHONEBOOK", phonebookId: id, channel: "WHATSAPP" })).body; assert.equal(p.people, 1); assert.equal(p.leftOut.optedOut, 1); await confirm(p.id);
    await t.owner.query("INSERT INTO consents (branch_id, churchapps_person_id, kind, granted, wording_version, obtained_on, recorded_by) SELECT $1, $2, 'WHATSAPP', false, 'DRAFT-2', '2026-01-06', id FROM users LIMIT 1", [t.units.a, y.id]);
    await sendRound(t.pool, sms); assert.equal(wa.sent.length, 0);
  });
  it("one channel being down does not hold up the other, and each has its own daily limit", async () => {
    await person(); wa.fail = new Unreachable("down"); const w = (await preview({ kind: "BULK", to: "EVERYONE", channel: "WHATSAPP" })).body, s = (await preview({ kind: "BULK", to: "EVERYONE" })).body; await confirm(w.id); await confirm(s.id);
    await sendRound(t.pool, sms); assert.equal(text.sent.length, 1); wa.fail = null; await sendRound(t.pool, sms); assert.equal(wa.sent.length, 1);
    sms.whatsapp.dailyLimitKobo = 1; const over = (await preview({ kind: "BULK", to: "EVERYONE", channel: "WHATSAPP" })).body, r = await confirm(over.id); assert.equal(r.status, 409); assert.match(r.body.error, /WhatsApp/); assert.equal((await confirm((await preview({ kind: "BULK", to: "EVERYONE" })).body.id)).status, 200); sms.whatsapp.dailyLimitKobo = 5_000_000;
  });
});

describe("WhatsApp Cloud API", () => {
  let close = async () => {}; after(() => close());
  it("sends the documented form and tells a refusal from an unclear answer", async () => {
    let status = 200, answer: unknown = { messages: [{ id: "wamid.1" }] }; const got: { url: string; auth?: string; body: any }[] = [];
    const server = createServer(async (req, res) => { let s = ""; for await (const c of req) s += c; got.push({ url: req.url!, auth: req.headers.authorization, body: JSON.parse(s) }); res.writeHead(status).end(JSON.stringify(answer)); }).listen(0, "127.0.0.1"); await new Promise((r) => server.once("listening", r));
    close = async () => { if (!server.listening) return; server.closeAllConnections(); await new Promise((r) => server.close(r)); };
    const port = (server.address() as AddressInfo).port, at = (host: string) => new WhatsAppCloud({ token: "test", phoneNumberId: "123", template: "church_message", language: "en", url: `http://${host}:${port}/v1` }), p = at("127.0.0.1"), values = fields("Come at 9", "", "Branch A", "+2348099999999"), m = { from: "", to: "+2348030000001", body: fill(values), unicode: false, fields: values };
    assert.deepEqual(await p.send(m), { id: "wamid.1", costKobo: null }); assert.equal(got[0]!.url, "/v1/123/messages"); assert.equal(got[0]!.auth, "Bearer test");
    assert.deepEqual(got[0]!.body, { messaging_product: "whatsapp", to: "2348030000001", type: "template", template: { name: "church_message", language: { code: "en" }, components: [{ type: "body", parameters: ["friend", "Branch A", "Come at 9", "+2348099999999"].map((text) => ({ type: "text", text })) }] } });
    status = 400; answer = { error: { code: 132001, message: "about +2348030000001" } }; await assert.rejects(p.send(m), (e: Error) => e instanceof Refused && e.message === "WA-132001");
    answer = { error: { code: 130429 } }; await assert.rejects(p.send(m), Unreachable); status = 500; answer = {}; await assert.rejects(p.send(m), (e: Error) => !(e instanceof Refused) && !(e instanceof Unreachable));
    // Another address, so no connection is reused: a reused one that drops is rightly unclear.
    await close(); await assert.rejects(at("127.0.0.2").send(m), Unreachable);
  });
});

describe("in-app notifications", () => {
  const audience = async (to: string, who = j.BRANCH_ADMIN) => (await t.call("GET", `${A}/app-messages/audience?to=${to}`, who)).body;
  const send = (o: object = {}, who = j.BRANCH_ADMIN, at = A) => t.call("POST", at + "/app-messages", who, { id: randomUUID(), to: "EVERYONE", title: "Service moved", body: "We start at 8.", people: 4, ...o });
  it("reaches the people of this branch only, and pops up on phones that turned it on", async () => {
    const id = async (who: string) => (await t.owner.query("SELECT id FROM users WHERE churchapps_user_id = $1", [who])).rows[0].id;
    for (const who of ["MEMBER", "pastor-b"]) await t.owner.query("INSERT INTO push_devices (user_id, endpoint, p256dh, auth, consent_wording) VALUES ($1,$2,'p','a','test')", [await id(who), "https://fcm.googleapis.com/" + who]);
    assert.deepEqual((({ people, push }) => ({ people, push }))(await audience("EVERYONE")), { people: 4, push: 1 }); assert.equal((await audience("WORKERS")).people, 3); assert.equal((await audience("PASTORS")).people, 1);
    const one = randomUUID(); assert.equal((await send({ id: one })).status, 201); assert.equal((await send({ id: one })).status, 201, "pressed twice"); await noticeRound(t.pool, notices);
    assert.deepEqual(pushed.map((x) => x.title), ["Service moved"]); const has = async (who: string) => (await t.call("GET", "/notices", who)).body.filter((x: any) => x.id === one).length; assert.equal(await has(j.MEMBER!), 1); assert.equal(await has(j.b!), 0);
    const item = (await t.call("GET", A + "/app-messages", j.BRANCH_ADMIN)).body.items.find((x: any) => x.id === one); assert.equal(item.people, 4); assert.equal(item.popups, 1); assert.equal(item.to, "EVERYONE");
  });
  it("must be sent to the number of people shown, by the branch's own leaders", async () => {
    assert.equal((await send({ people: 99 })).status, 409); for (const r of ["FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER", "overseer"]) { assert.equal((await send({}, j[r])).status, 403); assert.equal((await t.call("GET", A + "/app-messages", j[r])).status, 403); }
    assert.equal((await send({}, j.b)).status, 404); assert.equal((await t.call("GET", A + "/app-messages/audience?to=EVERYONE", j.b)).status, 404);
    const one = randomUUID(); await send({ id: one }); assert.equal((await send({ id: one, people: 1 }, j.b, B)).status, 404, "another branch's message");
  });
});
