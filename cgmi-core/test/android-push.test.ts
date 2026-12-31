import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { decodeJwt } from "jose";
import { Firebase, firebaseAccount } from "../src/notices/firebase.ts";
import { Gone, type Note, Refused, Unreachable } from "../src/notices/provider.ts";
import { noticeRound } from "../src/notices/sender.ts";
import { noticesFromEnv } from "../src/notices/setup.ts";
import { newPushKeys } from "../src/notices/push.ts";
import { setup, testSms, token } from "./helpers.ts";

const web: string[] = [], android: string[] = []; let androidFails: Error | null = null;
const fake = (list: string[], fails: () => Error | null) => ({ name: "fake", live: true, publicKey: "k", send: async (to: { endpoint: string }) => { const e = fails(); if (e) throw e; list.push(to.endpoint); } });
const notices = { email: { name: "fake", live: true, send: async () => {} }, push: fake(web, () => null), android: fake(android, () => androidFails), emailsPerDay: 300 };
const phone = (n: number) => "invented-phone-" + "x".repeat(30) + ":" + n, browser = { endpoint: "https://fcm.googleapis.com/fcm/send/1", p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 7).toString("base64url") };
let t: Awaited<ReturnType<typeof setup>>, admin: string, member: string, other: string;
before(async () => {
  t = await setup(undefined, testSms(), undefined, notices);
  await t.grant("admin", t.units.a, "BRANCH_ADMIN"); admin = await token("admin"); await t.grant("member", t.units.a, "MEMBER"); member = await token("member"); await t.grant("other", t.units.b, "MEMBER"); other = await token("other");
});
after(() => t.close()); beforeEach(() => { web.length = 0; android.length = 0; androidFails = null; });
const add = (who: string, body: object) => t.call("POST", "/notice-settings/devices", who, body);
const send = () => t.call("POST", `/branches/${t.units.a}/app-messages`, admin, { id: randomUUID(), to: "EVERYONE", title: "Invented news", body: "Words", people: 1 });

describe("pop-ups in the Android app", () => {
  it("reach the phone, next to the browser, and never another branch's phone", async () => {
    assert.equal((await add(member, { phoneToken: phone(1) })).status, 201); assert.equal((await add(member, browser)).status, 201); assert.equal((await add(other, { phoneToken: phone(2) })).status, 201);
    assert.equal((await send()).status, 201); await noticeRound(t.pool, notices); assert.deepEqual(android, [phone(1)]); assert.deepEqual(web, [browser.endpoint]);
  });
  it("wait while Firebase is down without holding up browsers, and are sent once", async () => {
    androidFails = new Unreachable("down"); await send(); await send(); await noticeRound(t.pool, notices); assert.equal(web.length, 2); assert.equal(android.length, 0);
    androidFails = null; await noticeRound(t.pool, notices); await noticeRound(t.pool, notices); assert.equal(android.length, 2); assert.equal(web.length, 2);
  });
  it("a phone belongs to whoever turned it on last, and only they can turn it off", async () => {
    await add(other, { phoneToken: phone(1) }); await send(); await noticeRound(t.pool, notices); assert.deepEqual(android, []);
    await add(member, { phoneToken: phone(1) }); await t.call("POST", "/notice-settings/devices/remove", other, { endpoint: phone(1) }); await send(); await noticeRound(t.pool, notices); assert.deepEqual(android, [phone(1)]);
  });
  it("a phone without the app any more is forgotten", async () => {
    androidFails = new Gone("HTTP 404"); await send(); await noticeRound(t.pool, notices); assert.equal((await t.owner.query("SELECT count(*)::int AS n FROM push_devices WHERE endpoint = $1", [phone(1)])).rows[0].n, 0);
  });
  it("odd tokens, mixed entries and people who are not signed in are refused", async () => {
    for (const body of [{ phoneToken: "short" }, { phoneToken: "https://evil.example/" + "x".repeat(40) }, { ...browser, phoneToken: phone(3) }]) assert.equal((await add(member, body)).status, 400);
    assert.equal((await t.call("POST", "/notice-settings/devices", "", { phoneToken: phone(3) })).status, 401);
  });
});

describe("Firebase", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const account = { type: "service_account" as const, project_id: "invented", client_email: "test@invented.example", private_key: privateKey }, key = Buffer.from(JSON.stringify(account)).toString("base64"), note: Note = { title: "T", body: "B", link: "cgmi/notices" };
  let close = async () => {}; after(() => close());
  it("signs in once, sends the documented form, and tells the answers apart", async () => {
    let status = 200, login = 200; const got: { url: string; auth?: string; body: string }[] = [];
    const server = createServer(async (req, res) => { let s = ""; for await (const c of req) s += c; got.push({ url: req.url!, auth: req.headers.authorization, body: s }); if (req.url === "/login") res.writeHead(login).end(JSON.stringify({ access_token: "pass", expires_in: 3599 })); else res.writeHead(status).end("{}"); }).listen(0, "127.0.0.1"); await new Promise((r) => server.once("listening", r));
    close = async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); };
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, make = () => new Firebase(account, { login: at + "/login", send: at }), f = make(), to = { endpoint: phone(1), p256dh: "", auth: "" };
    await f.send(to, note); await f.send(to, note); assert.deepEqual(got.map((g) => g.url), ["/login", "/v1/projects/invented/messages:send", "/v1/projects/invented/messages:send"]);
    const claims = decodeJwt(new URLSearchParams(got[0]!.body).get("assertion")!); assert.equal(claims.iss, "test@invented.example"); assert.equal(claims.aud, "https://oauth2.googleapis.com/token"); assert.equal(got[1]!.auth, "Bearer pass");
    assert.deepEqual(JSON.parse(got[1]!.body), { message: { token: phone(1), notification: { title: "T", body: "B" }, data: { link: "cgmi/notices" }, android: { priority: "HIGH", ttl: "86400s", notification: { channel_id: "church" } } } });
    for (const [s, kind] of [[404, Gone], [400, Refused], [403, Refused], [429, Unreachable]] as const) { status = s; await assert.rejects(f.send(to, note), kind); }
    status = 500; await assert.rejects(f.send(to, note), (e: Error) => ![Gone, Refused, Unreachable].some((k) => e instanceof k));
    status = 200; login = 400; await assert.rejects(make().send(to, note), Unreachable);
  });
  it("is off unless pop-ups are live and the key is there, and never repeats a bad key", () => {
    const k = newPushKeys(), old = { ...process.env }, on = { MESSAGING_LIVE: "true", MESSAGING_CHANNELS: "push", VAPID_PUBLIC_KEY: k.publicKey, VAPID_PRIVATE_KEY: k.privateKey, VAPID_SUBJECT: "https://church.example" };
    try {
      Object.assign(process.env, on, { FIREBASE_KEY: "" }); assert.equal(noticesFromEnv().android, undefined);
      Object.assign(process.env, { FIREBASE_KEY: key }); assert.equal(noticesFromEnv().android?.live, true);
      process.env.MESSAGING_CHANNELS = "sms"; assert.equal(noticesFromEnv().android, undefined);
    } finally { process.env = old; }
    assert.throws(() => firebaseAccount(Buffer.from('{"private_key":"SECRET"}').toString("base64")), (e: Error) => !e.message.includes("SECRET"));
  });
});
