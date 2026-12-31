import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { mondayOf, weekFor } from "../src/reports/routes.ts";
import { setup, token } from "./helpers.ts";

const WEEK = "2026-11-02"; // a Monday
let t: Awaited<ReturnType<typeof setup>>, jwt: Record<string, string> = {}, user: string;
const day = (n: number) => { const d = new Date(WEEK + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const headcount = (branch: string, on: string, men: number, women: number, children: number, service = "SUNDAY_1") => t.owner.query("INSERT INTO headcounts (id, branch_id, held_on, service, men, women, children, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [randomUUID(), branch, on, service, men, women, children, user]);
const firstTimer = async (branch: string, on: string, status = "NEW", o: { assigned?: boolean; removed?: boolean } = {}) => t.owner.query("INSERT INTO first_timers (id, branch_id, name, phone, visited_on, is_child, status, assigned_to, recorded_by, removed_at) VALUES ($1,$2,$3,$4,$5,false,$6,$7,$8,$9)",
  [randomUUID(), branch, o.removed ? null : "Zebedee Invented", o.removed ? null : "+2348031234567", on, status, o.assigned ? user : null, user, o.removed ? new Date() : null]);
const sms = async (branch: string, on: string, provider: string, rows: [string, number | null][]) => {
  const { id } = (await t.owner.query("INSERT INTO messages (branch_id, kind, audience, body, status, people, parts, price_kobo, estimated_kobo, left_out, provider, created_by, confirmed_by, confirmed_at) VALUES ($1,'BULK','EVERYONE','Secret words','DONE',$2,$2,649,0,'{}',$3,$4,$4,$5) RETURNING id", [branch, rows.length, provider, user, on])).rows[0];
  for (const [status, cost] of rows) await t.owner.query("INSERT INTO message_recipients (message_id, branch_id, churchapps_person_id, phone, parts, status, cost_kobo, sent_at) VALUES ($1,$2,'p',$3,2,$4,$5,$6)", [id, branch, "+23480" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0"), status, cost, ["SENT", "DELIVERED"].includes(status) ? on : null]);
};
const report = async (branch: string, who = "hq", week = WEEK) => (await t.call("GET", `/branches/${branch}/report?week=${week}`, jwt[who])).body;
const dashboard = async (who = "hq", week = WEEK) => (await t.call("GET", `/reports/week?week=${week}`, jwt[who])).body;

before(async () => {
  t = await setup(); jwt.hq = t.hqToken; const u = t.units; user = (await t.owner.query("SELECT id FROM users LIMIT 1")).rows[0].id;
  for (const r of ["BRANCH_PASTOR", "BRANCH_ADMIN", "FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"]) { await t.grant(r, u.a, r); jwt[r] = await token(r); }
  await t.grant("south", u.south, "REGIONAL_OVERSEER"); jwt.south = await token("south");
  // The days just outside the week are there to be left out.
  await headcount(u.a, day(-1), 1000, 0, 0); await headcount(u.a, day(-8), 7000, 0, 0); await headcount(u.a, day(0), 1, 2, 3, "MIDWEEK"); await headcount(u.a, day(6), 40, 65, 30); await headcount(u.a, day(6), 10, 10, 10, "SUNDAY_2"); await headcount(u.a, day(7), 9000, 0, 0);
  await headcount(u.b, day(6), 5, 6, 7);
  await headcount(u.c, day(6), 0, 0, 0); await headcount(u.c, day(-1), 8, 0, 0);
  for (const [s, o] of [["NEW", {}], ["NEW", { assigned: true }], ["CONTACTED", {}], ["JOINED", {}], ["NOT_INTERESTED", {}], ["NEW", { removed: true }]] as const) await firstTimer(u.a, day(6), s, o);
  await firstTimer(u.a, day(7)); await firstTimer(u.b, day(3), "VISITED", { assigned: true });
  await sms(u.a, day(2) + "T12:00:00Z", "bulksmsnigeria", [["DELIVERED", 700], ["SENT", null], ["FAILED", null], ["UNKNOWN", null]]); await sms(u.a, day(2) + "T12:00:00Z", "console", [["SENT", 0]]);
  await sms(u.b, day(6) + "T23:30:00Z", "bulksmsnigeria", [["SENT", 649]]); // already Monday in Lagos
});
after(() => t.close());

describe("weeks", () => {
  it("run Monday to Sunday, across New Year too", () => { for (const [d, m] of [["2026-11-02", "2026-11-02"], ["2026-11-08", "2026-11-02"], ["2026-11-09", "2026-11-09"], ["2027-01-01", "2026-12-28"], ["2027-01-03", "2026-12-28"]]) assert.equal(mondayOf(d!), m); });
  it("open on the week of the latest Sunday", () => { for (const [d, m] of [["2026-12-27", "2026-12-21"], ["2026-12-28", "2026-12-21"], ["2027-01-02", "2026-12-21"], ["2027-01-03", "2026-12-28"]]) assert.equal(weekFor(undefined, d), m, d); });
});

describe("branch report", () => {
  it("has the right figures and only that week's", async () => {
    const r = await report(t.units.a); assert.equal(r.start, WEEK); assert.equal(r.end, "2026-11-08"); assert.deepEqual(r.services.map((s: any) => [s.service, s.total]), [["MIDWEEK", 6], ["SUNDAY_1", 135], ["SUNDAY_2", 30]]);
    assert.deepEqual(r.figures, { services: 3, men: 51, women: 77, children: 43, attendance: 171, attendanceBefore: 1000, firstTimers: 6, NEW: 2, CONTACTED: 1, NO_ANSWER: 0, VISITED: 0, JOINED: 1, NOT_INTERESTED: 1, detailsRemoved: 1, unassigned: 2, sms: 2, smsKobo: 700 + 1298 });
  });
  it("counts SMS by the day in Lagos", async () => { assert.equal((await report(t.units.b)).figures.sms, 0); assert.equal((await report(t.units.b, "hq", day(7))).figures.sms, 1); });
  it("follows a corrected headcount", async () => {
    const id = (await t.owner.query("SELECT id FROM headcounts WHERE branch_id = $1 AND held_on = $2", [t.units.b, day(6)])).rows[0].id; await t.call("PATCH", `/branches/${t.units.b}/headcounts/${id}`, jwt.hq, { version: 1, men: 50, women: 6, children: 7 });
    assert.equal((await report(t.units.b)).figures.attendance, 63); assert.equal((await dashboard()).branches.find((x: any) => x.id === t.units.b).figures.attendance, 63);
  });
  it("tells no headcount from a headcount of zero", async () => { assert.equal((await report(t.units.c)).figures.services, 1); assert.equal((await report(t.units.c, "hq", day(14))).figures.services, 0); });
});

describe("dashboard", () => {
  it("every total equals the sum of the separate branch reports", async () => {
    for (const week of [day(-7), WEEK, day(7), day(70)]) {
      const d = await dashboard("hq", week), each = await Promise.all([t.units.a, t.units.b, t.units.c].map((id) => report(id, "hq", week)));
      for (const k of Object.keys(d.total)) assert.equal(d.total[k], each.reduce((n, r) => n + r.figures[k], 0), week + " " + k);
    }
    const raw = (await t.owner.query("SELECT sum(men + women + children)::int AS n FROM headcounts WHERE held_on BETWEEN $1 AND $2", [WEEK, day(6)])).rows[0].n; assert.equal((await dashboard()).total.attendance, raw);
  });
  it("an overseer sees only their area", async () => { const d = await dashboard("south"); assert.deepEqual(d.branches.map((x: any) => x.name), ["Branch A", "Branch B"]); assert.equal(d.total.attendance, d.branches[0].figures.attendance + d.branches[1].figures.attendance); assert.equal((await t.call("GET", `/branches/${t.units.c}/report`, jwt.south)).status, 404); });
  it("a second role elsewhere does not widen it", async () => { await t.grant("south", t.units.c, "BRANCH_PASTOR"); assert.equal((await dashboard("south")).branches.length, 2); assert.equal((await report(t.units.c, "south")).name, "Branch C"); });
  it("a closed branch stays in the weeks it was active", async () => { await t.call("PATCH", "/units/" + t.units.c, jwt.hq, { active: false }); assert.ok((await dashboard()).branches.some((x: any) => x.id === t.units.c)); assert.ok(!(await dashboard("hq", day(70))).branches.some((x: any) => x.id === t.units.c)); });
  it("refuses a date that is not real", async () => assert.equal((await t.call("GET", "/reports/week?week=2026-02-30", jwt.hq)).status, 400));
});

describe("who may see it", () => {
  for (const who of ["BRANCH_PASTOR", "BRANCH_ADMIN"]) it(`${who} sees their own branch only`, async () => { assert.equal((await report(t.units.a, who)).figures.attendance, 171); assert.equal((await t.call("GET", `/branches/${t.units.b}/report`, jwt[who])).status, 404); assert.equal((await t.call("GET", "/reports/week", jwt[who])).status, 403); });
  for (const who of ["FINANCE_OFFICER", "FOLLOW_UP_WORKER", "MEMBER"]) it(`${who} is refused`, async () => { for (const p of [`/branches/${t.units.a}/report`, "/reports/week"]) assert.equal((await t.call("GET", p, jwt[who])).status, 403); });
  it("no names, phones or message text", async () => assert.doesNotMatch(JSON.stringify([await dashboard(), await report(t.units.a)]), /Zebedee|\+234|Secret/));
  it("tells the screens what each role may open", async () => { const can = async (w: string) => (await t.call("GET", "/me", jwt[w])).body.can; assert.ok((await can("hq")).includes("readDashboard")); assert.deepEqual(await can("MEMBER"), ["readUnits", "usePrayer", "useChat"]); assert.ok(!(await can("BRANCH_PASTOR")).includes("readDashboard")); });
});

it("stays quick with 200 branches", async () => {
  await t.owner.query("WITH b AS (INSERT INTO units (parent_id, level, name) SELECT $1, 'BRANCH', 'Invented ' || g FROM generate_series(1, 200) g RETURNING id), h AS (INSERT INTO headcounts (id, branch_id, held_on, service, men, women, children, recorded_by) SELECT gen_random_uuid(), id, $2::date + 7 * w, 'SUNDAY_1', 1, 2, 3, $3 FROM b, generate_series(-50, 1) w) INSERT INTO first_timers (id, branch_id, name, visited_on, is_child, recorded_by) SELECT gen_random_uuid(), id, 'X', $2::date + g % 7, false, $3 FROM b, generate_series(1, 50) g", [t.units.north, day(6), user]);
  const s = Date.now(), d = await dashboard(), ms = Date.now() - s; console.log(`200 branches, 10,400 headcounts, 10,000 first-timers: ${ms} ms, ${JSON.stringify(d).length} bytes`);
  assert.ok(d.branches.length >= 200); assert.ok(ms < 2000, ms + " ms");
});
