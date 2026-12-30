import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomUUID, verify } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { Brevo, Gone, type Note, Refused, Unreachable } from "../src/notices/provider.ts";
import { encrypt, knownPushService, newPushKeys, signedHeader } from "../src/notices/push.ts";
import { noticeRound } from "../src/notices/sender.ts";
import { noticesFromEnv } from "../src/notices/setup.ts";
import { fakeChurchApps } from "./fake-churchapps.ts";
import { setup, testSms, token } from "./helpers.ts";

const sent: { channel: string; to: string; note: Note }[] = []; let failWith: Error | null = null;
const notices = {
  email: { name: "fake", live: true, send: async (to: string, note: Note) => { if (failWith) throw failWith; sent.push({ channel: "EMAIL", to, note }); } },
  push: { name: "fake", live: true, publicKey: "k", send: async (to: { endpoint: string }, note: Note) => { if (failWith) throw failWith; sent.push({ channel: "PUSH", to: to.endpoint, note }); } }, emailsPerDay: 300
};
let t: Awaited<ReturnType<typeof setup>>, admin: string, member: string, other: string;
before(async () => {
  t = await setup(undefined, testSms(), undefined, notices);
  await t.grant("admin", t.units.a, "BRANCH_ADMIN"); admin = await token("admin", { email: "admin@invented.example" });
  await t.grant("member", t.units.a, "MEMBER"); member = await token("member", { email: "member@invented.example" });
  await t.grant("other", t.units.b, "MEMBER"); other = await token("other", { email: "other@invented.example" });
});
after(() => t.close()); beforeEach(() => { sent.length = 0; failWith = null; });
const e = createECDH("prime256v1"); e.generateKeys();
const device = (n: string | number) => ({ endpoint: "https://fcm.googleapis.com/fcm/send/" + n, p256dh: e.getPublicKey("base64url"), auth: Buffer.alloc(16, 7).toString("base64url") });
const publish = (tellPeople: number | null, id = randomUUID()) => t.call("POST", `/units/${t.units.a}/posts`, admin, { id, kind: "ANNOUNCEMENT", title: "Invented news", body: "Words", startsAt: null, endsAt: null, place: null, tellPeople });
const round = () => noticeRound(t.pool, notices);

describe("notices", () => {
  it("shows in the app to everyone it is for, and sends nothing to people who did not ask", async () => {
    assert.equal((await publish(1)).status, 201); await round(); assert.equal(sent.length, 0);
    assert.equal((await t.call("GET", "/notices/unread", member)).body.unread, 1); assert.equal((await t.call("GET", "/notices/unread", other)).body.unread, 0); assert.equal((await t.call("GET", "/notices/unread", admin)).body.unread, 0);
    await t.call("POST", "/notices/read", member); assert.equal((await t.call("GET", "/notices/unread", member)).body.unread, 0); assert.equal((await t.call("GET", "/notices", member)).body[0].title, "Invented news");
  });
  it("refuses to publish when the number of people is not the one shown, and publishes nothing", async () => {
    const id = randomUUID(); assert.equal((await publish(99, id)).status, 409); assert.equal((await t.owner.query("SELECT 1 FROM posts WHERE id = $1", [id])).rowCount, 0);
    assert.equal((await t.call("GET", `/units/${t.units.a}/notice-audience`, member)).status, 403); assert.equal((await t.call("GET", `/units/${t.units.b}/notice-audience`, admin)).status, 404);
  });
  it("emails only the address the person signs in with, once, after they turn it on; off erases it", async () => {
    assert.equal((await t.call("POST", "/notice-settings/email", member, { wanted: true, email: "stranger@invented.example" })).status, 400);
    await t.call("POST", "/notice-settings/email", member, { wanted: true }); await publish(1); await Promise.all([round(), round()]); await round();
    assert.deepEqual(sent.map((s) => [s.channel, s.to]), [["EMAIL", "member@invented.example"]]);
    await publish(1); await t.call("POST", "/notice-settings/email", member, { wanted: false }); sent.length = 0; await round(); assert.equal(sent.length, 0); assert.equal((await t.owner.query("SELECT email FROM email_settings")).rows[0].email, null);
  });
  it("sends pop-ups to each device, forgets one that is gone, and a shared phone belongs to the last person", async () => {
    for (const n of [1, 2]) assert.equal((await t.call("POST", "/notice-settings/devices", member, device(n))).status, 201);
    await publish(1); await round(); assert.equal(sent.length, 2);
    await t.call("POST", "/notice-settings/devices", other, device(1)); sent.length = 0; await publish(1); await round(); assert.deepEqual(sent.map((s) => s.to), [device(2).endpoint]);
    failWith = new Gone("HTTP 410"); await publish(1); await round(); assert.equal((await t.call("GET", "/notice-settings", member)).body.push.devices, 0);
  });
  it("keeps no more than five devices, and removes only the person's own", async () => {
    for (let n = 10; n < 17; n++) await t.call("POST", "/notice-settings/devices", member, device(n)); const count = async () => (await t.call("GET", "/notice-settings", member)).body.push.devices; assert.equal(await count(), 5);
    await t.call("POST", "/notice-settings/devices/remove", other, { endpoint: device(16).endpoint }); assert.equal(await count(), 5); await t.call("POST", "/notice-settings/devices/remove", member, { endpoint: device(16).endpoint }); assert.equal(await count(), 4);
    for (let n = 11; n < 16; n++) await t.call("POST", "/notice-settings/devices/remove", member, { endpoint: device(n).endpoint });
  });
  it("waits when the service cannot be reached, but never repeats one that may have gone", async () => {
    await t.call("POST", "/notice-settings/email", member, { wanted: true }); await publish(1);
    failWith = new Unreachable("down"); await round(); failWith = new Error("unclear"); await round(); failWith = null; await round(); assert.equal(sent.length, 0);
    await publish(1); failWith = new Refused("HTTP 400"); await round(); failWith = null; await round(); assert.equal(sent.length, 0);
    assert.deepEqual((await t.owner.query("SELECT status FROM notice_sends WHERE channel = 'EMAIL' ORDER BY id DESC LIMIT 2")).rows.map((r) => r.status), ["FAILED", "UNKNOWN"]);
  });
  it("stops at the daily number of emails", async () => { await publish(1); await noticeRound(t.pool, { ...notices, emailsPerDay: 0 }); assert.equal(sent.length, 0); await round(); assert.equal(sent.length, 1); });
});

describe("pop-up encryption", () => {
  it("matches the worked example in RFC 8291", () => {
    const b = (s: string) => Buffer.from(s, "base64url");
    const out = encrypt("When I grow up, I want to be a watermelon", { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" }, b("DGv6ra1nlYgDCS1FRnbzlw"), b("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"));
    assert.equal(out.toString("base64url"), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
  });
  it("the phone can read what was encrypted for it", () => {
    const auth = Buffer.alloc(16, 9), out = encrypt("Ẹ káàbọ̀", { p256dh: e.getPublicKey("base64url"), auth: auth.toString("base64url") }), salt = out.subarray(0, 16), theirs = out.subarray(21, 86), body = out.subarray(86);
    const secret = Buffer.from(hkdfSync("sha256", e.computeSecret(theirs), auth, Buffer.concat([Buffer.from("WebPush: info\0"), e.getPublicKey(), theirs]), 32)), d = createDecipheriv("aes-128-gcm", Buffer.from(hkdfSync("sha256", secret, salt, "Content-Encoding: aes128gcm\0", 16)), Buffer.from(hkdfSync("sha256", secret, salt, "Content-Encoding: nonce\0", 12)));
    d.setAuthTag(body.subarray(-16)); assert.equal(Buffer.concat([d.update(body.subarray(0, -16)), d.final()]).subarray(0, -1).toString(), "Ẹ káàbọ̀");
  });
  it("signs for the push service with our key", async () => {
    const keys = newPushKeys(), h = await signedHeader({ ...keys, subject: "https://church.example" }, "https://fcm.googleapis.com/fcm/send/x"), [, jwt] = /^vapid t=([^,]+), k=/.exec(h)!, [head, body, sig] = jwt!.split("."), p = Buffer.from(keys.publicKey, "base64url");
    assert.equal(JSON.parse(Buffer.from(body!, "base64url").toString()).aud, "https://fcm.googleapis.com");
    assert.ok(verify("sha256", Buffer.from(head + "." + body), { key: createPublicKey({ key: { kty: "EC", crv: "P-256", x: p.subarray(1, 33).toString("base64url"), y: p.subarray(33).toString("base64url") }, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url")));
  });
  it("our server is never sent to an address that is not a known push service", async () => {
    for (const u of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://localhost/x", "https://169.254.169.254/x", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x", "nonsense"]) assert.equal(knownPushService(u), false, u);
    assert.equal(knownPushService("https://web.push.apple.com/x"), true); assert.equal((await t.call("POST", "/notice-settings/devices", member, { ...device(1), endpoint: "https://evil.example/x" })).status, 400);
  });
});

describe("real sending is off unless switched on", () => {
  const withEnv = (env: Record<string, string>, work: () => void) => { const old = { ...process.env }; Object.assign(process.env, env); try { work(); } finally { process.env = old; } };
  it("needs MESSAGING_LIVE and the channel by name", () => {
    for (const env of [{ MESSAGING_LIVE: "" }, { MESSAGING_LIVE: "true", MESSAGING_CHANNELS: "" }, { MESSAGING_LIVE: "TRUE", MESSAGING_CHANNELS: "email,push" }] as Record<string, string>[]) withEnv(env, () => { const n = noticesFromEnv(); assert.equal(n.email.live, false); assert.equal(n.push.live, false); });
    const k = newPushKeys(); withEnv({ MESSAGING_LIVE: "true", MESSAGING_CHANNELS: "push", VAPID_PUBLIC_KEY: k.publicKey, VAPID_PRIVATE_KEY: k.privateKey, VAPID_SUBJECT: "https://church.example" }, () => { const n = noticesFromEnv(); assert.equal(n.push.live, true); assert.equal(n.email.live, false); });
    withEnv({ MESSAGING_LIVE: "true", MESSAGING_CHANNELS: "email", BREVO_API_KEY: "" }, () => assert.throws(noticesFromEnv));
  });
  it("Brevo: a refusal and an unreachable server are told apart", async () => {
    let answer = 400;
    const s = createServer((_q, r) => r.writeHead(answer).end("{}")).listen(0, "127.0.0.1"); await new Promise((r) => s.once("listening", r));
    const { port } = s.address() as AddressInfo;
    const send = () => new Brevo("k", "a@church.example", "https://church.example", `http://127.0.0.1:${port}`).send("x@invented.example", { title: "t", body: "b", link: "cgmi" });
    try {
      await assert.rejects(send(), Refused); answer = 429; await assert.rejects(send(), Unreachable); answer = 201; await send();
      answer = 500; await assert.rejects(send(), (e: Error) => !(e instanceof Refused) && !(e instanceof Unreachable));
    } finally { s.closeAllConnections(); await new Promise((r) => s.close(r)); }
    await assert.rejects(new Brevo("k", "a@church.example", "https://church.example", "http://127.0.0.1:59998").send("x@invented.example", { title: "t", body: "b", link: "cgmi" }), Unreachable);
  });
});

describe("team", () => {
  let ca: Awaited<ReturnType<typeof fakeChurchApps>>, u: Awaited<ReturnType<typeof setup>>, A: string; const jwt: Record<string, string> = {};
  before(async () => {
    ca = await fakeChurchApps(); u = await setup(ca.url); A = `/branches/${u.units.a}/team`;
    for (const x of ["a", "b"] as const) await u.call("PATCH", "/units/" + u.units[x], u.hqToken, { churchappsChurchId: "church-" + x });
    for (const r of ["BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER", "MEMBER"]) { await u.grant(r, u.units.a, r); jwt[r] = await token(r, { churchId: "church-a" }); }
    await u.grant("b", u.units.b, "BRANCH_ADMIN"); jwt.b = await token("b", { churchId: "church-b" }); jwt.hq = await token("ca-hq", { churchId: "church-a" });
  });
  after(async () => { await u.close(); await ca.close(); });
  const add = (who: string | undefined, role: string, email = randomUUID() + "@invented.example", at = A) => u.call("POST", at, who, { firstName: "Demo", lastName: "Person", email, role });
  const full = () => ca.church("church-a").roles.find((r) => r.name === "Domain Admins")!.members;
  it("HQ appoints a church admin, who gets full rights in ChurchApps too, and loses them again", async () => {
    const before = full().length, r = await add(jwt.hq, "BRANCH_ADMIN", "New.Admin@invented.example"); assert.equal(r.status, 201); assert.equal(r.body.newAccount, true); assert.equal(full().length, before + 1);
    assert.equal((await add(jwt.hq, "BRANCH_ADMIN", "new.admin@invented.example")).status, 200, "again changes nothing"); assert.equal(full().length, before + 1);
    const p = (await u.call("GET", A, jwt.hq)).body.people.find((x: any) => x.name === "Demo Person" && x.role === "BRANCH_ADMIN"); assert.equal((await u.call("POST", `${A}/${p.id}/remove`, jwt.BRANCH_PASTOR)).status, 403);
    assert.equal((await u.call("POST", `${A}/${p.id}/remove`, jwt.hq)).status, 200); assert.equal(full().length, before);
  });
  it("a church admin or pastor fills working roles but appoints no leaders, not even themselves", async () => {
    for (const w of ["BRANCH_ADMIN", "BRANCH_PASTOR"]) { for (const r of ["FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"]) assert.equal((await add(jwt[w], r)).status, 201); for (const r of ["BRANCH_ADMIN", "BRANCH_PASTOR"]) assert.equal((await add(jwt[w], r)).status, 403); assert.equal((await add(jwt[w], "HQ_ADMIN")).status, 400); }
    ca.church("church-a").accounts.push({ id: "BRANCH_ADMIN", email: "me@invented.example" }); assert.equal((await add(jwt.BRANCH_ADMIN, "FINANCE_OFFICER", "me@invented.example")).status, 403);
  });
  it("everyone else, and other branches, are refused", async () => {
    for (const r of ["FINANCE_OFFICER", "MEMBER"]) { assert.equal((await u.call("GET", A, jwt[r])).status, 403); assert.equal((await add(jwt[r], "MEMBER")).status, 403); }
    assert.equal((await u.call("GET", A, jwt.b)).status, 404); assert.equal((await add(jwt.b, "MEMBER")).status, 404);
    const p = (await u.call("GET", A, jwt.hq)).body.people[0]; assert.equal((await u.call("POST", `/branches/${u.units.b}/team/${p.id}/remove`, jwt.b)).status, 404);
  });
  it("if ChurchApps refuses, nothing is given here", async () => {
    const n = (await u.owner.query("SELECT count(*) FROM role_assignments")).rows[0].count, bad = await token("BRANCH_ADMIN", { churchId: "church-a", noPeople: true }); assert.equal((await add(bad, "MEMBER")).status, 403); assert.equal((await u.owner.query("SELECT count(*) FROM role_assignments")).rows[0].count, n);
  });
});
