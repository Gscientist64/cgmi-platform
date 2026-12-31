import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { wayBetween } from "../src/chat/routes.ts";
import { fakeChurchApps } from "./fake-churchapps.ts";
import { setup, token } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>, ca: Awaited<ReturnType<typeof fakeChurchApps>>, A: string, B: string;
const j: Record<string, string> = {}, ids: Record<string, string> = {};
before(async () => {
  ca = await fakeChurchApps(); t = await setup(ca.url); A = `/branches/${t.units.a}/chat`; B = `/branches/${t.units.b}/chat`;
  for (const [u, c] of [[t.units.a, "church-a"], [t.units.b, "church-b"]]) await t.owner.query("UPDATE units SET churchapps_church_id = $2 WHERE id = $1", [u, c]);
  ca.church("church-a").people.push({ id: "p-child", name: { first: "Invented", last: "Child" }, householdId: "h", birthDate: `${new Date().getFullYear() - 12}-01-01` }, { id: "p-member", name: { first: "Invented", last: "Adult" }, householdId: "h", birthDate: "1990-01-01" });
  const people: [string, string, string, string, string?][] = [["pastor", "a", "BRANCH_PASTOR", "church-a"], ["admin", "a", "BRANCH_ADMIN", "church-a"], ["admin2", "a", "BRANCH_ADMIN", "church-a"], ["member", "a", "MEMBER", "church-a", "p-member"], ["member2", "a", "MEMBER", "church-a"], ["finance", "a", "FINANCE_OFFICER", "church-a"], ["child", "a", "MEMBER", "church-a", "p-child"], ["pastorB", "b", "BRANCH_PASTOR", "church-b"], ["memberB", "b", "MEMBER", "church-b"]];
  for (const [who, unit, role, churchId, personId] of people) {
    await t.grant(who, t.units[unit as "a"], role); j[who] = await token(who, { churchId, ...(personId ? { personId } : {}) });
    ids[who] = (await t.owner.query("SELECT id FROM users WHERE churchapps_user_id = $1", [who])).rows[0].id;
  }
  await t.grant("overseer", t.units.south, "REGIONAL_OVERSEER"); j.overseer = await token("overseer", { churchId: "church-a" });
  for (const who of ["pastor", "admin", "member", "finance", "pastorB", "memberB"]) assert.equal((await t.call("POST", (who.endsWith("B") ? B : A) + "/agree", j[who], { adult: true })).status, 200);
});
after(async () => { await t.close(); await ca.close(); });
const write = (from: string, to: string, body = "Invented words", id = randomUUID(), at = A) => t.call("POST", `${at}/${ids[to]}/messages`, j[from], { id, body });
const act = (from: string, to: string, what: string, body: object = {}) => t.call("POST", `${A}/${ids[to]}/${what}`, j[from], body);
const ask = (from: string, to = "pastor", id = randomUUID()) => act(from, to, "request", { id, note: "About a visit" });
const read = async (who: string, other: string, q = "") => t.call("GET", `${A}/${ids[other]}${q}`, j[who]);
const notices = async (who: string) => (await t.owner.query("SELECT n.title, n.body FROM notices n JOIN notice_readers r ON r.notice_id = n.id WHERE r.user_id = $1 ORDER BY n.created_at", [ids[who]])).rows;

describe("who may chat with whom", () => {
  it("follows the roles both hold", () => {
    const [P, S, M, F] = [["BRANCH_PASTOR"], ["BRANCH_ADMIN"], ["MEMBER"], ["FINANCE_OFFICER"]];
    for (const [mine, theirs, way] of [[M, S, "DIRECT"], [S, M, "DIRECT"], [S, P, "DIRECT"], [P, S, "DIRECT"], [M, P, "ASK"], [F, P, "ASK"], [P, M, "DECIDE"], [M, M, null], [M, F, null], [P, [], null], [S, [], null], [[], S, null], [M, ["BRANCH_ADMIN", "BRANCH_PASTOR"], "ASK"]] as const) assert.equal(wayBetween(mine, theirs), way);
  });
  it("lists only the people one may chat with", async () => {
    const names = async (who: string) => (await t.call("GET", A, j[who])).body.people.map((p: any) => p.id).sort();
    assert.deepEqual(await names("member"), [ids.pastor, ids.admin, ids.admin2].sort()); assert.equal((await names("admin")).length, 6);
  });
});

describe("member and church admin", () => {
  it("write to each other directly, and nobody else can read it", async () => {
    const id = randomUUID(); assert.equal((await write("member", "admin", "Good morning", id)).status, 201); assert.equal((await write("member", "admin", "Good morning", id)).status, 201, "pressed twice");
    assert.equal((await t.call("GET", "/chat/unread", j.admin)).body.unread, 1); const r = (await read("admin", "member")).body; assert.deepEqual(r.messages.map((m: any) => [m.body, m.mine]), [["Good morning", false]]);
    assert.equal((await t.call("GET", "/chat/unread", j.admin)).body.unread, 0); assert.equal((await write("admin", "member", "Welcome")).status, 201); assert.equal((await read("member", "admin", "?after=" + r.messages[0].seq)).body.messages.length, 1);
    await t.call("POST", A + "/agree", j.admin2, { adult: true }); assert.equal((await read("admin2", "member")).body.messages.length, 0); assert.equal((await read("pastor", "member")).body.messages.length, 0);
    for (const who of ["overseer", "hq"]) for (const path of [A, `${A}/${ids.member}`]) assert.equal((await t.call("GET", path, who === "hq" ? t.hqToken : j[who])).status, 403);
  });
  it("one notice until it is read, without names or words", async () => {
    await read("admin", "member"); const old = (await notices("admin")).length; await write("member", "admin", "SECRET one"); await write("member", "admin", "SECRET two"); const now = await notices("admin"); assert.equal(now.length, old + 1); assert.ok(!JSON.stringify(now).match(/SECRET|Invented/));
  });
  it("ticks: sent, delivered when their app fetches it, read when they open the chat", async () => {
    const tick = async () => { const r = (await read("member", "admin")).body, m = r.messages.at(-1), row = (await t.call("GET", A, j.member)).body.people.find((p: any) => p.id === ids.admin).lastTick; assert.equal(m.mine, true); const state = m.seq <= r.seen ? "READ" : m.seq <= r.delivered ? "DELIVERED" : "SENT"; assert.equal(row, state); return state; };
    await write("member", "admin", "Tick"); assert.equal(await tick(), "SENT"); await t.call("GET", "/chat/unread", j.pastor); assert.equal(await tick(), "SENT", "someone else's app");
    await t.call("GET", "/chat/unread", j.admin); assert.equal(await tick(), "DELIVERED"); await read("admin", "member"); assert.equal(await tick(), "READ");
    await write("member", "admin", "Tock"); assert.equal(await tick(), "SENT"); await t.call("GET", A, j.admin); assert.equal(await tick(), "DELIVERED"); await read("admin", "member");
  });
  it("nothing counts as delivered to someone who has not agreed to chat", async () => {
    await write("admin", "admin2", "Hello"); await t.owner.query("UPDATE chat_people SET agreed_at = NULL, wording = NULL WHERE user_id = $1", [ids.admin2]); await t.call("GET", "/chat/unread", j.admin2); assert.equal((await read("admin", "admin2")).body.delivered, 0);
    await t.call("POST", A + "/agree", j.admin2, { adult: true }); await t.call("GET", "/chat/unread", j.admin2); assert.ok((await read("admin", "admin2")).body.delivered > 0);
  });
  it("an admin writes to the pastor and any member without asking", async () => { for (const to of ["pastor", "member2", "finance"]) assert.equal((await write("admin", to)).status, 201); assert.equal((await ask("admin")).status, 409); });
});

describe("member and pastor", () => {
  it("needs a request, the pastor's approval, and a new request after closing", async () => {
    assert.equal((await write("member", "pastor")).status, 409); const id = randomUUID(); assert.equal((await ask("member", "pastor", id)).status, 201); assert.equal((await ask("member", "pastor", id)).status, 201, "pressed twice"); assert.equal((await ask("member")).status, 409, "one at a time");
    assert.equal((await write("member", "pastor")).status, 409); assert.equal((await read("pastor", "member")).body.request.note, "About a visit"); assert.equal((await t.call("GET", "/chat/unread", j.pastor)).body.unread, 2);
    assert.equal((await act("pastor", "member", "decide", { approve: true })).status, 200); assert.equal((await write("member", "pastor", "Thank you")).status, 201); assert.equal((await write("pastor", "member", "You are welcome")).status, 201);
    assert.equal((await act("pastor", "member", "close")).status, 200); assert.equal((await write("member", "pastor", "More")).status, 409); const r = (await read("member", "pastor")).body; assert.equal(r.status, "CLOSED"); assert.equal(r.mayWrite, false); assert.equal(r.messages.length, 2, "old messages stay");
    assert.equal((await ask("member")).status, 201); assert.equal((await act("pastor", "member", "decide", { approve: false })).status, 200); assert.equal((await write("member", "pastor")).status, 409);
    assert.equal((await act("pastor", "member", "decide", { approve: true })).status, 409, "already answered"); assert.equal((await ask("member")).status, 201); assert.equal((await act("pastor", "member", "decide", { approve: false })).status, 200); assert.equal((await ask("member")).status, 429, "not without end");
    const log = (await t.owner.query("SELECT action, before, after FROM audit_log WHERE entity = 'chat'")).rows; assert.ok(log.some((l) => l.action === "chat.closed")); assert.ok(!JSON.stringify(log).includes("visit"));
  });
  it("only the pastor approves and closes", async () => {
    await ask("finance"); for (const [who, to] of [["finance", "pastor"], ["admin", "finance"], ["admin", "pastor"]]) for (const [what, body] of [["decide", { approve: true }], ["close", {}]] as const) assert.equal((await act(who!, to!, what, body)).status, 403);
    assert.equal((await write("finance", "pastor")).status, 409);
  });
  it("the pastor writing first opens it", async () => { assert.equal((await write("pastor", "finance")).status, 201); assert.equal((await write("finance", "pastor")).status, 201); });
});

describe("chat keeps people apart who should be", () => {
  it("members do not chat with each other, and another branch is not found", async () => {
    assert.equal((await write("member", "finance")).status, 404); assert.equal((await write("member", "member")).status, 404); assert.equal((await write("member", "memberB")).status, 404); assert.equal((await write("pastorB", "member")).status, 404); assert.equal((await read("pastorB", "member")).status, 404);
    assert.equal((await write("pastorB", "member", "x", randomUUID(), B)).status, 404); assert.equal((await t.call("GET", A)).status, 401);
  });
  it("nobody writes or reads before agreeing, and a child is refused whatever they say", async () => {
    assert.deepEqual((await t.call("GET", A, j.member2)).body.people, []); assert.equal((await read("member2", "admin")).status, 403); assert.equal((await write("member2", "admin")).status, 403); assert.equal((await t.call("POST", A + "/agree", j.member2, { adult: false })).status, 400);
    assert.equal((await t.call("POST", A + "/agree", j.child, { adult: true })).status, 403); assert.equal((await read("child", "admin")).status, 403); assert.equal((await write("child", "admin")).status, 403);
    for (const who of ["admin", "pastor"]) assert.equal((await write(who, "child")).status, 404); assert.ok(!(await t.call("GET", A, j.admin)).body.people.some((p: any) => p.id === ids.child));
  });
  it("someone who loses their role is out at once", async () => {
    await t.owner.query("UPDATE role_assignments SET revoked_at = now(), revoked_by = user_id WHERE user_id = $1", [ids.finance]); assert.equal((await write("pastor", "finance")).status, 404); assert.equal((await t.call("GET", A, j.finance)).status, 403);
  });
  it("stops a flood", async () => { let last = 201; for (let i = 0; i < 25 && last === 201; i++) last = (await write("admin", "member", "n" + i)).status; assert.equal(last, 429); });
});
