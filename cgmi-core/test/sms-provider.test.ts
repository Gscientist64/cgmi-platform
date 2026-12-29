import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, describe, it } from "node:test";
import { countParts, render, tidy } from "../src/messages/parts.ts";
import { BulkSmsNigeria, Refused, Unreachable } from "../src/messages/provider.ts";
import { sendingHours } from "../src/messages/sender.ts";
import { smsFromEnv } from "../src/messages/setup.ts";

describe("counting SMS parts", () => {
  const parts = (s: string) => { const r = countParts(s); return [r.parts, r.unicode]; };
  it("counts plain text", () => { for (const [n, p] of [[1, 1], [160, 1], [161, 2], [306, 2], [307, 3]]) assert.deepEqual(parts("a".repeat(n!)), [p, false], String(n)); });
  it("counts text with special letters", () => { for (const [n, p] of [[70, 1], [71, 2], [134, 2], [135, 3]]) assert.deepEqual(parts("ọ".repeat(n!)), [p, true], String(n)); assert.deepEqual(parts("a".repeat(70) + "ẹ"), [2, true]); });
  it("counts double characters and never splits them", () => { assert.deepEqual(parts("€".repeat(80)), [1, false]); assert.deepEqual(parts("€".repeat(81)), [2, false]); assert.deepEqual(parts("€".repeat(153)), [3, false]); assert.deepEqual(parts("😀".repeat(35)), [1, true]); assert.deepEqual(parts("😀".repeat(67)), [3, true]); });
  it("tidies curly quotes so they do not cost more", () => assert.equal(countParts(tidy("God’s love – “always”…")).unicode, false));
  it("fills in the name and the number to call", () => assert.equal(render("Hi {first_name}!", "$& Ada", "+2348031234567"), "Hi $& Ada!\nTo stop: call 08031234567"));
});

it("sending hours are 8am to 8pm in Lagos", () => { for (const [t, ok] of [["06:59", false], ["07:00", true], ["18:59", true], ["19:00", false]] as const) assert.equal(sendingHours(new Date(`2026-12-29T${t}:00Z`)), ok, t); });

describe("settings", () => {
  const names = ["MESSAGING_LIVE", "SMS_TEST_NUMBERS", "BULKSMS_API_TOKEN", "BULKSMS_API_URL", "SMS_PRICE_KOBO"], old = names.map((n) => process.env[n]);
  const use = (o: Record<string, string>) => { for (const n of names) delete process.env[n]; Object.assign(process.env, o); return smsFromEnv(); };
  afterEach(() => names.forEach((n, i) => { if (old[i] === undefined) delete process.env[n]; else process.env[n] = old[i]; }));
  const keys = { BULKSMS_API_TOKEN: "invented", BULKSMS_API_URL: "http://127.0.0.1:9" };
  it("pretends unless live is exactly true", () => { for (const v of ["", "TRUE", "1", "yes"]) assert.equal(use({ ...keys, MESSAGING_LIVE: v }).provider.live, false, v); });
  it("live needs a key and a list of who may receive", () => {
    assert.throws(() => use({ ...keys, MESSAGING_LIVE: "true" }), /SMS_TEST_NUMBERS/); assert.throws(() => use({ MESSAGING_LIVE: "true", SMS_TEST_NUMBERS: "ALL" }), /BULKSMS/); assert.throws(() => use({ ...keys, MESSAGING_LIVE: "true", SMS_TEST_NUMBERS: "123" }), /not valid/);
    assert.deepEqual([...use({ ...keys, MESSAGING_LIVE: "true", SMS_TEST_NUMBERS: "08031234567, +2348031234568" }).testNumbers!], ["+2348031234567", "+2348031234568"]);
  });
  it("prices are whole kobo", () => assert.throws(() => use({ SMS_PRICE_KOBO: "6.49" }), /whole number/));
});

describe("BulkSMSNigeria", () => {
  let reply: [number, unknown] = [200, {}], seen: any = null, api: BulkSmsNigeria;
  const server = createServer(async (req, res) => { let t = ""; for await (const c of req) t += c; seen = { method: req.method, url: req.url, auth: req.headers.authorization, body: t ? JSON.parse(t) : null }; res.writeHead(reply[0], { "Content-Type": "application/json" }).end(typeof reply[1] === "string" ? reply[1] : JSON.stringify(reply[1])); });
  before(async () => { server.listen(0, "127.0.0.1"); await new Promise((r) => server.once("listening", r)); api = new BulkSmsNigeria("invented-key", `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v2/`); });
  after(() => { server.closeAllConnections(); server.close(); });
  const m = { from: "CGMI", to: "+2348031234567", body: "Hello", unicode: false };
  it("sends in the documented form and reads the cost as kobo", async () => {
    reply = [200, { status: "success", code: "BSNG-0000", data: { message_id: "abc", cost: 6.49, currency: "NGN", recipients_count: 1, page_count: 1 } }];
    assert.deepEqual(await api.send(m), { id: "abc", costKobo: 649 }); assert.deepEqual(seen, { method: "POST", url: "/api/v2/sms", auth: "Bearer invented-key", body: { from: "CGMI", to: "2348031234567", body: "Hello", unicode: false } });
  });
  it("tells a clear no from an unclear answer", async () => {
    reply = [422, { status: "error", code: "BSNG-2002", error: { message: "about 2348031234567" } }]; await assert.rejects(api.send(m), (e: Error) => e instanceof Refused && e.message === "BSNG-2002");
    for (const r of [[500, {}], [200, "not json"], [200, { status: "success", data: {} }]] as [number, unknown][]) { reply = r; await assert.rejects(api.send(m), (e: Error) => !(e instanceof Refused) && !(e instanceof Unreachable)); }
    await assert.rejects(new BulkSmsNigeria("x", "http://127.0.0.1:59999").send(m), Unreachable);
  });
  it("reads delivery status", async () => { for (const [s, want] of [["delivrd", "DELIVERED"], ["undeliv", "FAILED"], ["sent awaiting status", "WAITING"], ["something new", "WAITING"]]) { reply = [200, { status: "success", data: { reports: [{ delivery_status: s }] } }]; assert.equal(await api.status("a b"), want); } assert.equal(seen.url, "/api/v2/delivery-reports?message_id=a%20b"); });
});
