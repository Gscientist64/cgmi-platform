import { churches } from "../src/places/directory.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { setup, token } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>, A: string, B: string, jwt: Record<string, string> = {};
const ROLES = ["BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"];
before(async () => {
  t = await setup(); A = `/branches/${t.units.a}`; B = `/branches/${t.units.b}`;
  for (const r of ROLES) { await t.grant(r, t.units.a, r); jwt[r] = await token(r); }
  await t.grant("member2", t.units.a, "MEMBER"); jwt.member2 = await token("member2");
  await t.grant("pastor-b", t.units.b, "BRANCH_PASTOR"); jwt.pastorB = await token("pastor-b");
  await t.grant("overseer", t.units.south, "REGIONAL_OVERSEER"); jwt.overseer = await token("overseer");
  await t.grant("c", t.units.c, "MEMBER"); jwt.c = await token("c");
});
after(() => t.close());
const post = (o: object = {}) => ({ id: randomUUID(), kind: "ANNOUNCEMENT", title: "Invented news", body: "Words", startsAt: null, endsAt: null, place: null, tellPeople: null, ...o });
const event = (o: object = {}) => post({ kind: "EVENT", startsAt: "2099-01-03T09:00:00+01:00", endsAt: "2099-01-03T12:00:00+01:00", place: "Hall", ...o });
const sermon = (o: object = {}) => ({ id: randomUUID(), title: "Invented hope", preacher: "Pastor Demo", preachedOn: "2026-11-01", scripture: "John 3:16", notes: "Notes", videoUrl: "https://video.example.com/1", audioUrl: null, tellPeople: null, ...o });
const feed = async (who: string) => { const f = (await t.call("GET", "/feed", who)).body; return [...f.events, ...f.announcements].map((x: any) => x.id); };

describe("announcements, events and sermons", () => {
  it("a branch's news stays in the branch; HQ and region news goes down to every branch below", async () => {
    const [own, region, all] = [post(), event(), post()];
    assert.equal((await t.call("POST", `/units/${t.units.a}/posts`, jwt.BRANCH_ADMIN, own)).status, 201);
    assert.equal((await t.call("POST", `/units/${t.units.south}/posts`, jwt.overseer, region)).status, 201);
    assert.equal((await t.call("POST", `/units/${t.units.hq}/posts`, t.hqToken, all)).status, 201);
    const sees = async (w: string) => { const f = await feed(w); return [own, region, all].map((p) => f.includes(p.id)); };
    assert.deepEqual(await sees(jwt.MEMBER!), [true, true, true]); assert.deepEqual(await sees(jwt.pastorB!), [false, true, true]);
    assert.deepEqual(await sees(jwt.c!), [false, false, true]); assert.deepEqual(await sees(t.hqToken), [true, true, true]);
  });
  it("only publishers write, and only for units they lead", async () => {
    for (const r of ["FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"]) for (const [p, b] of [["posts", post()], ["sermons", sermon()]] as const) assert.equal((await t.call("POST", `/units/${t.units.a}/${p}`, jwt[r], b)).status, 403, r + p);
    for (const u of [t.units.b, t.units.south, t.units.hq]) assert.equal((await t.call("POST", `/units/${u}/posts`, jwt.BRANCH_ADMIN, post())).status, 404);
  });
  it("nobody changes or removes what they may only read, or cannot see", async () => {
    const p = post(), s = sermon(), edit = { version: 1, title: "X", body: "", startsAt: null, endsAt: null, place: null };
    await t.call("POST", `/units/${t.units.hq}/posts`, t.hqToken, p); await t.call("POST", `/units/${t.units.b}/sermons`, jwt.pastorB, s);
    assert.equal((await t.call("PATCH", "/posts/" + p.id, jwt.BRANCH_PASTOR, edit)).status, 403); assert.equal((await t.call("POST", `/posts/${p.id}/remove`, jwt.BRANCH_PASTOR)).status, 403);
    assert.equal((await t.call("POST", `/sermons/${s.id}/remove`, jwt.BRANCH_PASTOR)).status, 404);
    const { id, tellPeople, ...body } = s; assert.equal((await t.call("PATCH", "/sermons/" + s.id, jwt.BRANCH_PASTOR, { version: 1, ...body })).status, 404);
    assert.ok(!(await t.call("GET", "/sermons", jwt.MEMBER)).body.items.some((x: any) => x.id === s.id));
  });
  it("the same post sent twice is published once; a change needs the latest version; a removed one is gone", async () => {
    const p = event(), at = `/units/${t.units.a}/posts`;
    assert.deepEqual((await Promise.all([1, 2].map(() => t.call("POST", at, jwt.BRANCH_ADMIN, p)))).map((r) => r.status).sort(), [200, 201]);
    const edit = (version: number) => t.call("PATCH", "/posts/" + p.id, jwt.BRANCH_PASTOR, { version, title: "New", body: "", startsAt: p.startsAt, endsAt: null, place: null });
    assert.equal((await edit(1)).status, 200); assert.equal((await edit(1)).status, 409);
    assert.equal((await t.call("POST", `/posts/${p.id}/remove`, jwt.BRANCH_ADMIN)).status, 200); assert.ok(!(await feed(jwt.MEMBER!)).includes(p.id));
    assert.equal((await t.owner.query("SELECT 1 FROM audit_log WHERE entity_id = $1", [p.id])).rowCount, 3);
  });
  it("counts who is coming, for people who can see the event only", async () => {
    const p = event(); await t.call("POST", `/units/${t.units.a}/posts`, jwt.BRANCH_ADMIN, p);
    const say = (who: string, coming: boolean) => t.call("POST", `/events/${p.id}/coming`, who, { coming });
    await say(jwt.MEMBER!, true); await say(jwt.MEMBER!, true); await say(jwt.member2!, true); await say(jwt.member2!, false);
    const e = (await t.call("GET", "/feed", jwt.MEMBER)).body.events.find((x: any) => x.id === p.id); assert.equal(e.coming, 1); assert.equal(e.iAmComing, true);
    assert.equal((await say(jwt.pastorB!, true)).status, 404);
  });
  it("refuses bad events and links that are not https", async () => {
    for (const o of [{ startsAt: null }, { endsAt: "2099-01-03T08:00:00+01:00" }, { title: " " }]) assert.equal((await t.call("POST", `/units/${t.units.a}/posts`, jwt.BRANCH_ADMIN, event(o))).status, 400);
    for (const o of [{ videoUrl: "javascript:alert(1)" }, { audioUrl: "http://a.example.com/x" }, { preachedOn: "2999-01-01" }]) assert.equal((await t.call("POST", `/units/${t.units.a}/sermons`, jwt.BRANCH_ADMIN, sermon(o))).status, 400);
  });
  it("finds sermons by words, and treats % as an ordinary letter", async () => {
    await t.call("POST", `/units/${t.units.a}/sermons`, jwt.BRANCH_ADMIN, sermon({ title: "The Rare Word" }));
    const find = async (q: string) => (await t.call("GET", "/sermons?q=" + encodeURIComponent(q), jwt.MEMBER)).body.items.length;
    assert.equal(await find("rare w"), 1); assert.equal(await find("%"), 0);
  });
});

describe("prayer requests", () => {
  const ask = async (circle: string, who = jwt.MEMBER!) => { const id = randomUUID(); assert.equal((await t.call("POST", A + "/prayers", who, { id, body: "Private words", circle })).status, 201); return id; };
  const reads = async (who: string, id: string) => { const r = await t.call("GET", A + "/prayers", who); return r.status === 200 && r.body.some((p: any) => p.id === id); };
  it("only the roles named on a request, and the person who asked, can read it", async () => {
    const may: Record<string, string[]> = { PASTOR: ["BRANCH_PASTOR"], LEADERS: ["BRANCH_PASTOR", "BRANCH_ADMIN"], TEAM: ["BRANCH_PASTOR", "BRANCH_ADMIN", "FOLLOW_UP_WORKER"], BRANCH: ["BRANCH_PASTOR", "BRANCH_ADMIN", "FOLLOW_UP_WORKER", "FINANCE_OFFICER", "member2"] };
    for (const [circle, readers] of Object.entries(may)) {
      const id = await ask(circle);
      for (const w of ["BRANCH_PASTOR", "BRANCH_ADMIN", "FOLLOW_UP_WORKER", "FINANCE_OFFICER", "member2"]) assert.equal(await reads(jwt[w]!, id), readers.includes(w), circle + " " + w);
      assert.equal(await reads(jwt.MEMBER!, id), true); assert.equal((await t.call("GET", A + "/prayers", jwt.overseer)).status, 403); assert.equal((await t.call("GET", A + "/prayers", t.hqToken)).status, 403);
      assert.equal((await t.call("GET", A + "/prayers", jwt.pastorB)).status, 404);
      assert.equal((await t.call("POST", `/prayers/${id}/prayed`, jwt.pastorB)).status, 404);
      if (circle !== "BRANCH") assert.equal((await t.call("POST", `/prayers/${id}/prayed`, jwt.member2)).status, 404);
    }
  });
  it("the words are never in the audit log or in a notice, and taking it back erases them", async () => {
    const id = await ask("TEAM");
    assert.equal((await t.owner.query("SELECT 1 FROM audit_log WHERE after::text LIKE '%Private words%'")).rowCount, 0); assert.equal((await t.owner.query("SELECT 1 FROM notices WHERE title || body LIKE '%Private words%'")).rowCount, 0);
    assert.equal((await t.call("POST", `/prayers/${id}/withdraw`, jwt.BRANCH_PASTOR)).status, 403);
    assert.equal((await t.call("POST", `/prayers/${id}/withdraw`, jwt.MEMBER)).status, 200);
    assert.equal((await t.owner.query("SELECT body FROM prayer_requests WHERE id = $1", [id])).rows[0].body, null); assert.equal(await reads(jwt.BRANCH_PASTOR!, id), false);
  });
  it("counts each person who prayed once, and only the asker marks it answered", async () => {
    const id = await ask("PASTOR"); await t.call("POST", `/prayers/${id}/prayed`, jwt.BRANCH_PASTOR); await t.call("POST", `/prayers/${id}/prayed`, jwt.BRANCH_PASTOR);
    assert.equal((await t.call("GET", A + "/prayers", jwt.MEMBER)).body.find((p: any) => p.id === id).praying, 1);
    assert.equal((await t.call("POST", `/prayers/${id}/answered`, jwt.BRANCH_PASTOR, { answered: true })).status, 403); assert.equal((await t.call("POST", `/prayers/${id}/answered`, jwt.MEMBER, { answered: true })).status, 200);
  });
});

describe("testimonies", () => {
  const share = async (o: object = {}) => { const id = randomUUID(), r = await t.call("POST", A + "/testimonies", jwt.MEMBER, { id, title: "Good news", body: "Invented", showName: false, agree: true, ...o }); return { id, status: r.status }; };
  const list = async (who: string) => (await t.call("GET", A + "/testimonies", who)).body.items as any[];
  const decide = (id: string, who: string, publish: boolean, at = A) => t.call("POST", `${at}/testimonies/${id}/decide`, who, { publish });
  it("nobody else sees one until a leader has approved it, and a hidden name stays hidden", async () => {
    const { id } = await share(); const seen = async (w: string) => (await list(w)).find((x) => x.id === id);
    assert.equal(await seen(jwt.member2!), undefined); assert.equal(await seen(jwt.FOLLOW_UP_WORKER!), undefined); assert.equal((await seen(jwt.BRANCH_ADMIN!)).from, "Invented MEMBER");
    for (const r of ["MEMBER", "FOLLOW_UP_WORKER", "FINANCE_OFFICER"]) assert.equal((await decide(id, jwt[r]!, true)).status, 403);
    assert.equal((await decide(id, jwt.pastorB!, true)).status, 404); assert.equal((await decide(id, jwt.pastorB!, true, B)).status, 404); assert.equal((await decide(id, t.hqToken, true)).status, 403);
    assert.equal((await decide(id, jwt.BRANCH_ADMIN!, true)).status, 200); assert.equal((await seen(jwt.member2!)).from, null);
    assert.equal((await decide(id, jwt.BRANCH_PASTOR!, false)).status, 200); assert.equal(await seen(jwt.member2!), undefined);
  });
  it("needs agreement, keeps its wording, and can be taken back by its author only", async () => {
    assert.equal((await share({ agree: false })).status, 400); const { id } = await share({ showName: true }); await decide(id, jwt.BRANCH_ADMIN!, true);
    assert.equal((await t.call("POST", `/testimonies/${id}/withdraw`, jwt.BRANCH_ADMIN)).status, 404); assert.equal((await t.call("POST", `/testimonies/${id}/withdraw`, jwt.MEMBER)).status, 200);
    const row = (await t.owner.query("SELECT title, body, consent_wording FROM testimonies WHERE id = $1", [id])).rows[0]; assert.equal(row.title, null); assert.equal(row.body, null); assert.match(row.consent_wording, /I agree/);
  });
});

describe("branch finder", () => {
  const place = (o: object = {}) => ({ listed: true, address: "1 Demo Road", city: "Benin City", state: "Edo", phone: "0803 000 0001", services: "Sunday 9:00", latitude: 6.335, longitude: 5.6037, ...o });
  it("shows a branch in every branch only when it chose to be listed, and gives no ids", async () => {
    const find = async () => ((await t.call("GET", "/branch-finder", jwt.c)).body as any[]).filter((x) => x.confirmed);
    assert.equal((await t.call("POST", A + "/place", jwt.BRANCH_ADMIN, place({ listed: false }))).status, 200); assert.equal((await find()).length, 0);
    await t.call("POST", A + "/place", jwt.BRANCH_ADMIN, place()); const [b] = await find(); assert.equal(b.name, "Branch A"); assert.equal(b.phone, "+2348030000001"); assert.ok(!JSON.stringify(b).includes(t.units.a));
    assert.equal((await t.call("GET", "/branch-finder")).status, 401);
  });
  it("adds churches from public maps, marked as not confirmed, until the branch lists itself there", async () => {
    const all = async () => (await t.call("GET", "/branch-finder", jwt.MEMBER)).body as any[]; const known = churches.find((c) => c.position === "good")!;
    const shows = (l: any[]) => l.some((x) => !x.confirmed && x.name === known.name && x.address === known.address);
    const before = await all(); assert.ok(shows(before)); assert.ok(before.filter((x) => !x.confirmed).every((x) => x.phone === null && x.services === ""));
    await t.call("POST", A + "/place", jwt.BRANCH_ADMIN, place({ latitude: known.latitude, longitude: known.longitude })); assert.ok(!shows(await all()));
    await t.call("POST", A + "/place", jwt.BRANCH_ADMIN, place({ listed: false, latitude: known.latitude, longitude: known.longitude })); assert.ok(shows(await all()));
  });
  it("has only sound entries in the public list", () => {
    assert.ok(churches.length > 100); assert.equal(new Set(churches.map((c) => c.name + c.address + c.city)).size, churches.length);
    for (const c of churches) {
      assert.equal(c.position === null, c.latitude === null, c.name); assert.equal(c.latitude === null, c.longitude === null, c.name); assert.ok(c.position || c.address, c.name);
      if (c.latitude !== null) assert.ok(c.latitude > 4 && c.latitude < 14 && c.longitude! > 2.6 && c.longitude! < 14.7, c.name);
      assert.ok(!/christ apostolic|grace of god/i.test(c.name), c.name);
    }
  });
  it("only the branch's leaders and HQ change its details", async () => {
    for (const r of ["FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"]) assert.equal((await t.call("POST", A + "/place", jwt[r], place())).status, 403);
    assert.equal((await t.call("POST", A + "/place", jwt.overseer, place())).status, 403); assert.equal((await t.call("POST", A + "/place", jwt.pastorB, place())).status, 404);
    assert.equal((await t.call("POST", A + "/place", jwt.BRANCH_ADMIN, place({ longitude: null }))).status, 400); assert.equal((await t.call("POST", A + "/place", jwt.BRANCH_ADMIN, place({ phone: "12" }))).status, 400);
  });
});
