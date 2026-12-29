// Tries to reach Branch B's records in ChurchApps as a full admin of Branch A.
// Local development server and invented data only.
//   node leak-test.mjs <path to the ChurchApps Api checkout> [http://127.0.0.1:18084]
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [src, API = "http://127.0.0.1:18084"] = process.argv.slice(2);
if (!["127.0.0.1", "localhost"].includes(new URL(API).hostname)) throw new Error("Local servers only");
const run = Date.now().toString(36), MARK = "ZQLEAK" + run, COUNT = 987654, GIFT = 765432.5;
const call = async (method, path, token, body) => {
  const r = await fetch(API + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000), redirect: "manual" });
  const text = await r.text(); let json; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, text, json };
};
const post = async (path, token, body) => { const r = await call("POST", path, token, body); if (r.status >= 300) throw new Error(`setup ${path}: ${r.status} ${r.text.slice(0, 200)}`); return r.json; };
const login = (email) => post("/membership/users/login", null, { email, password: "password", appName: "B1Admin" });
const enter = async (l, churchId) => (await post("/membership/churches/select", l.user.jwt, { churchId })).jwt;
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  " + detail}`); };

// ---- two branches
const demo = await login("demo@b1.church");
const add = (name) => post("/membership/churches/add", demo.user.jwt, { name, address1: "1 Invented Road", city: "Lagos", state: "LA", zip: "100001", country: "Nigeria", appName: "B1Admin" });
const A = await add("Leak test A " + run), B = await add("Leak test B " + run);
const ownerA = await enter(demo, A.id), adminB = await enter(demo, B.id);
const domainRole = (await call("GET", "/membership/roles/church/" + A.id, ownerA)).json.find((r) => r.name === "Domain Admins");
await post("/membership/rolemembers", ownerA, [{ roleId: domainRole.id, user: { email: "volunteer@b1.church" } }]);
const attacker = await login("volunteer@b1.church"); // full admin of A, no server-wide rights
const tokenA = await enter(attacker, A.id);

const one = async (path, body) => (await post(path, adminB, [body]))[0];
const rec = {};
rec.campus = await one("/membership/campuses", { name: MARK + " campus" });
rec.person = await one("/membership/people", { name: { first: MARK, last: "Person" }, campusId: rec.campus.id, membershipStatus: "Member", contactInfo: { email: MARK.toLowerCase() + "@invented.example" } });
rec.person = (await call("GET", "/membership/people/" + rec.person.id, adminB)).json;
rec.group = await one("/membership/groups", { name: MARK + " group", categoryName: "Test" });
rec.groupMember = await one("/membership/groupmembers", { groupId: rec.group.id, personId: rec.person.id });
rec.role = await one("/membership/roles", { name: MARK + " role" });
rec.form = await one("/membership/forms", { name: MARK + " form", contentType: "person" });
rec.service = await one("/attendance/services", { name: MARK + " service", campusId: rec.campus.id });
rec.serviceTime = await one("/attendance/servicetimes", { name: MARK + " time", serviceId: rec.service.id });
rec.headcount = await one("/attendance/headcounts", { serviceId: rec.service.id, serviceTimeId: rec.serviceTime.id, headcountDate: "2026-12-27", value: COUNT });
rec.fund = await one("/giving/funds", { name: MARK + " fund" });
rec.batch = await one("/giving/donationbatches", { name: MARK + " batch", batchDate: "2026-12-27" });
rec.donation = await one("/giving/donations", { batchId: rec.batch.id, personId: rec.person.id, donationDate: "2026-12-27", amount: GIFT, currency: "NGN", method: "Cash", notes: MARK + " gift", fundDonations: [{ fundId: rec.fund.id, amount: GIFT }] });
const ids = [...new Set([B.id, rec.person.householdId, ...Object.values(rec).map((r) => r.id)])].filter(Boolean);
const leaked = (r) => r.status < 400 && [MARK, String(COUNT), String(GIFT)].some((m) => r.text.includes(m));

// ---- entering B
for (const [name, r] of [["select B", await call("POST", "/membership/churches/select", attacker.user.jwt, { churchId: B.id })], ["claim B with the main login", await call("GET", "/membership/people/claim/" + B.id, attacker.user.jwt)], ["claim B with A's token", await call("GET", "/membership/people/claim/" + B.id, tokenA)]])
  check("Branch A admin cannot " + name, r.status === 403, `${r.status} ${r.text.slice(0, 120)}`);

// ---- every GET route in the source
const files = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "__tests__" ? [] : files(join(d, e.name))) : e.name.endsWith("Controller.ts") ? [join(d, e.name)] : []));
const EXTERNAL = /praisecharts|stock|bible|commons|lessons|mcp|sso|oauth|exchange|youtube|vimeo|podcast|provider/i; // call outside services or hold no branch data
const routes = new Set(); let skipped = 0;
for (const f of files(join(src, "src"))) {
  const s = readFileSync(f, "utf8"), base = /@controller\("([^"]+)"/.exec(s)?.[1];
  if (base) for (const m of s.matchAll(/@httpGet\("([^"]*)"/g)) { const p = (base + (m[1] === "/" ? "" : m[1])).replace(/\([^)]*\)/g, ""); if (EXTERNAL.test(p)) skipped++; else routes.add(p); }
}
const query = "?" + new URLSearchParams({ churchId: B.id, campusId: rec.campus.id, personId: rec.person.id, personIds: rec.person.id, ids: ids.join(","), groupId: rec.group.id, groupIds: rec.group.id, serviceId: rec.service.id, serviceTimeId: rec.serviceTime.id, batchId: rec.batch.id, fundId: rec.fund.id, householdId: rec.person.householdId, term: MARK, startDate: "2026-01-01", endDate: "2026-12-31" });
const urls = [...routes].flatMap((p) => (p.includes(":") ? ids.map((id) => ({ route: p, url: p.replace(/:[A-Za-z]+/g, id) })) : [{ route: p, url: p }])).flatMap((u) => [u, { ...u, url: u.url + query }]);
const scan = async (token, list) => {
  const hits = new Map(), broken = new Map(); let errors = 0, done = 0; const queue = [...list];
  await Promise.all(Array.from({ length: 16 }, async () => { for (let u; (u = queue.shift()); ) { try { const r = await call("GET", u.url, token); if (r.status >= 500 || r.status === 429) { errors++; broken.set(u.route, r.status); } if (leaked(r)) hits.set(u.route, u.url); } catch { errors++; broken.set(u.route, "timeout"); } done++; } }));
  return { hits, broken, errors, done };
};
const started = Date.now();
const asB = await scan(adminB, urls);
check(`the scan can see Branch B when signed in as Branch B (${asB.hits.size} routes show it)`, asB.hits.size >= 15);
const asA = await scan(tokenA, urls);
const anon = await scan(null, [...asA.hits].map(([route, url]) => ({ route, url })));
const isPublic = [...asA.hits.keys()].filter((r) => anon.hits.has(r)), priv = [...asA.hits.keys()].filter((r) => !anon.hits.has(r));
console.log(`      ${routes.size} routes, ${asA.done} requests as Branch A, ${skipped} external routes skipped, ${asA.errors} server errors or timeouts, ${Math.round((Date.now() - started) / 1000)}s`);
check("no route shows Branch B's private data to a Branch A admin", priv.length === 0, priv.map((r) => asA.hits.get(r).slice(0, 160)).join("\n      "));
console.log("NOTE  gave errors for some requests, so not fully tested: " + ([...asA.broken].map(([r, w]) => `${r} (${w})`).join(", ") || "none"));
console.log("NOTE  open to anyone without signing in: " + (isPublic.join(", ") || "none"));

// ---- changing or deleting B's records
const target = { campus: "/membership/campuses", person: "/membership/people", group: "/membership/groups", role: "/membership/roles", form: "/membership/forms", service: "/attendance/services", serviceTime: "/attendance/servicetimes", headcount: "/attendance/headcounts", fund: "/giving/funds", batch: "/giving/donationbatches", donation: "/giving/donations" };
const snapshot = async () => Object.fromEntries(await Promise.all(Object.entries(target).map(async ([k, p]) => { const r = await call("GET", `${p}/${rec[k].id}`, adminB); return [k, r.status + JSON.stringify(r.json, (key, v) => (/^(lastAccessed|modified)/i.test(key) ? undefined : v))]; })));
const before = await snapshot();
for (const [k, p] of Object.entries(target)) {
  await call("POST", p, tokenA, [{ ...rec[k], churchId: B.id, ...(k === "person" ? { name: { first: "Hacked", last: "x" } } : { name: "Hacked", value: 1, amount: 1 }) }]);
  await call("DELETE", `${p}/${rec[k].id}`, tokenA);
}
const after = await snapshot();
for (const k of Object.keys(target)) check(`Branch A admin cannot change or delete Branch B's ${k}`, before[k] === after[k] && before[k].startsWith("200"), `\n      before ${before[k].slice(0, 200)}\n      after  ${after[k].slice(0, 200)}`);
console.log(failures ? `${failures} FAILED` : "ALL PASSED");
process.exit(failures ? 1 : 0);
