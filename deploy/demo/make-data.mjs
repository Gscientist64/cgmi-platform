// Fills the empty demo with an invented church, through the same front door people use. Every person here is made up.
import { execFileSync } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
const base = process.argv[2];
if (!/^http:\/\/localhost:/.test(base)) throw new Error("Demo on this computer only");
const compose = (args, input) => execFileSync("docker", ["compose", "--env-file", ".env", "-f", "production.yaml", "-f", "demo.yaml", ...args], { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
const call = async (method, path, token, body) => {
  const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined }), text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 200)}`);
  return JSON.parse(text);
};
const CA = "/api/membership", CG = "/cgmi-api";
const words = "palm river cedar mango amber coral maple ivory olive pearl tiger lemon ocean bronze falcon garden velvet copper".split(" "), word = () => words[randomInt(words.length)];
const newPassword = () => `${word()}-${word()}-${word()}-${randomInt(1000, 9999)}`;
// Sign-up is closed at the front door, so accounts are made inside the ChurchApps container.
const account = async (firstName, lastName, email, churchId) => {
  const code = `const r = await fetch("http://127.0.0.1:8084/membership/users/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: ${JSON.stringify(JSON.stringify({ firstName, lastName, email, churchId, appName: "B1Admin" }))} }); console.log(JSON.stringify(await r.json()));`;
  const u = JSON.parse(compose(["exec", "-T", "api", "node", "--input-type=module", "-"], code).trim().split("\n").at(-1)), password = newPassword();
  await call("POST", CA + "/users/setPasswordGuid", null, { authGuid: u.authGuid, newPassword: password });
  return { id: u.id, name: firstName + " " + lastName, email, password };
};
const signIn = async (a) => (await call("POST", CA + "/users/login", null, { email: a.email, password: a.password, appName: "B1Admin" })).user.jwt;
const enter = async (main, churchId) => (await call("POST", CA + "/churches/select", main, { churchId })).jwt;
const day = (back) => new Date(Date.now() + 3_600_000 - back * 86_400_000), iso = (d) => d.toISOString().slice(0, 10), dmy = (d) => iso(d).split("-").reverse().join("/");
const sunday = (weeks) => iso(day(day(0).getUTCDay() + 7 * weeks)), wednesday = (weeks) => iso(day(((day(0).getUTCDay() + 4) % 7) + 7 * weeks));
let n = 0; const phone = () => "+234800000" + String(++n).padStart(4, "0"); // a range that belongs to nobody we know of

const hq = await account("Demo", "Headquarters", "hq@demo.example");
compose(["run", "--rm", "-T", "--no-deps", "migrate", "node", "scripts/bootstrap-admin.ts", hq.id, hq.name], "");
const main = await signIn(hq), places = [["Benin Central", "Edo Region", 310], ["Ikeja", "Lagos Region", 220], ["Enugu", "Edo Region", 140]], churches = [];
for (const [place] of places) churches.push(await call("POST", CA + "/churches/add", main, { name: "CGMI " + place + " (demo)", address1: "1 Demo Road", city: place, state: "NG", zip: "100001", country: "Nigeria", appName: "B1Admin" }));
let token = await enter(main, churches[0].id);
const unit = (parentId, level, name, churchappsChurchId) => call("POST", CG + "/units", token, { parentId, level, name, ...(churchappsChurchId ? { churchappsChurchId } : {}) });
const nigeria = await unit((await call("GET", CG + "/units", token))[0].id, "NATIONAL", "Nigeria"), regions = {};
for (const r of ["Edo Region", "Lagos Region"]) regions[r] = await unit(nigeria.id, "REGION", r);
const first = "Ada Bayo Chidi Dupe Efe Femi Grace Hauwa Ike Joy Kunle Lola Musa Ngozi Osas Peace Rita Sola Tega Uche Victor Wale Yemi Zainab".split(" "), last = "Demo Sample Example Invented Trial".split(" ");
const { version } = await call("GET", CG + "/consent-wording", token), people = [];
for (const [i, [place, region, size]] of places.entries()) {
  token = await enter(main, churches[i].id);
  const at = CG + "/branches/" + (await unit(regions[region].id, "BRANCH", "CGMI " + place, churches[i].id)).id;
  const rows = first.map((f, k) => [f, last[(k + i) % 5], phone(), k === 3 ? dmy(day(0)).replace(/\d{4}$/, "1990") : `${String(1 + ((k * 7 + i) % 28)).padStart(2, "0")}/${String(1 + ((k * 5 + i) % 12)).padStart(2, "0")}/${1960 + ((k * 11) % 40)}`, "", "", k % 4 ? "Member" : "Regular Attendee", "", "", "yes", k % 5 ? "yes" : "no", k % 3 ? "yes" : "no", dmy(day(20)), "", ""]);
  await call("POST", at + "/member-imports", token, { skipProblems: false, csv: ["first_name,last_name,phone,birth_date,gender,marital_status,membership_status,family_code,family_role,consent_storage,consent_sms,consent_whatsapp,consent_date,guardian_name,guardian_consent", ...rows.map((r) => r.join(","))].join("\r\n") });
  for (let w = 9; w >= 0; w--) {
    const total = Math.round(size * (1 + (9 - w) * 0.015 + randomInt(-60, 60) / 1000));
    await call("POST", at + "/headcounts", token, { id: randomUUID(), heldOn: sunday(w), service: "SUNDAY_1", men: Math.round(total * 0.31), women: Math.round(total * 0.44), children: Math.round(total * 0.25) });
    if (!(w === 0 && i === 2)) await call("POST", at + "/headcounts", token, { id: randomUUID(), heldOn: wednesday(w), service: "MIDWEEK", men: Math.round(total * 0.11), women: Math.round(total * 0.17), children: Math.round(total * 0.05) });
  }
  let worker;
  if (i === 0) {
    const roles = await call("GET", CA + "/roles/church/" + churches[i].id, token);
    for (const [f, l, email, churchRole, role] of [["Pastor", "Demo", "pastor@demo.example", "Domain Admins", "BRANCH_PASTOR"], ["Usher", "Demo", "usher@demo.example", "All Members", "FOLLOW_UP_WORKER"]]) {
      await call("POST", CA + "/people", token, [{ name: { first: f, last: l }, contactInfo: { email }, membershipStatus: "Staff" }]);
      const a = await account(f, l, email, churches[i].id);
      await call("POST", CA + "/rolemembers", token, [{ roleId: roles.find((r) => r.name === churchRole).id, userId: a.id }]);
      worker = (await call("POST", CG + "/role-assignments", token, { churchappsUserId: a.id, displayName: a.name, unitId: at.split("/").at(-1), role })).userId;
      people.push({ ...a, does: role === "BRANCH_PASTOR" ? "Pastor of CGMI Benin Central" : "Usher and follow-up worker, CGMI Benin Central" });
    }
  }
  await call("POST", at + "/sms-settings", token, { contactPhone: phone() });
  const states = ["JOINED", "VISITED", "JOINED", "NO_ANSWER", "VISITED", "CONTACTED", null];
  for (const [k, status] of states.entries()) {
    const id = randomUUID();
    await call("POST", at + "/first-timers", token, { id, name: `${first[(k * 5 + i * 3) % 24]} Newcomer`, phone: phone(), visitedOn: sunday(Math.max(0, 5 - k)), invitedBy: first[k] + " " + last[(k + i) % 5], isChild: false, storage: true, sms: true, whatsapp: k % 2 === 0, wordingVersion: version });
    if (worker) await call("POST", `${at}/first-timers/${id}/assign`, token, { userId: worker });
    if (status) await call("POST", `${at}/first-timers/${id}/status`, token, { status });
  }
  console.log("CGMI " + place + ": 24 members, 10 weeks of headcounts, 7 first-timers");
}
writeFileSync("SIGN-INS.txt", ["CGMI demo sign-ins. Invented data only. Share only with people trying the demo.", "", ...[{ ...hq, does: "HQ admin, sees all branches" }, ...people].flatMap((a) => [a.does, "  Email:    " + a.email, "  Password: " + a.password, ""])].join("\r\n"));
console.log("Done. Sign-ins are in SIGN-INS.txt");
