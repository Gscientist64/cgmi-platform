// Fills the empty demo with an invented church, through the same front door people use. Every person here is made up.
// With "empty" at the end: only the HQ sign-in and three branches without people, for testers who enter everything themselves.
import { execFileSync } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
const base = process.argv[2], empty = process.argv[3] === "empty";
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
const main = await signIn(hq), places = [["Benin Central", "Edo Region", 310], ["Ikeja", "Lagos Region", 220], ["Enugu", "Edo Region", 140]], churches = [], branches = [];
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
  branches.push(at);
  if (empty) { console.log("CGMI " + place + ": no people yet"); continue; }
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
    for (const [f, l, email, churchRole, role] of [["Pastor", "Demo", "pastor@demo.example", "Domain Admins", "BRANCH_PASTOR"], ["Church Admin", "Demo", "admin@demo.example", "Domain Admins", "BRANCH_ADMIN"], ["Finance", "Demo", "finance@demo.example", "All Members", "FINANCE_OFFICER"], ["Member", "Demo", "member@demo.example", "All Members", "MEMBER"], ["Usher", "Demo", "usher@demo.example", "All Members", "FOLLOW_UP_WORKER"]]) {
      await call("POST", CA + "/people", token, [{ name: { first: f, last: l }, contactInfo: { email }, membershipStatus: "Staff" }]);
      const a = await account(f, l, email, churches[i].id);
      await call("POST", CA + "/rolemembers", token, [{ roleId: roles.find((r) => r.name === churchRole).id, userId: a.id }]);
      worker = (await call("POST", CG + "/role-assignments", token, { churchappsUserId: a.id, displayName: a.name, unitId: at.split("/").at(-1), role })).userId;
      people.push({ ...a, does: { BRANCH_PASTOR: "Church pastor, CGMI Benin Central", BRANCH_ADMIN: "Church admin, CGMI Benin Central: runs almost everything", FINANCE_OFFICER: "Finance officer, CGMI Benin Central", MEMBER: "Ordinary member, CGMI Benin Central", FOLLOW_UP_WORKER: "Usher and follow-up worker, CGMI Benin Central" }[role] });
    }
  }
  await call("POST", at + "/sms-settings", token, { contactPhone: phone() });
  for (const [name, kind, from, to] of [["Pastors", "PASTORS", 0, 3], ["Church workers", "WORKERS", 0, 12], ["Choir", "DEPARTMENT", 4, 14], ["Ushers", "DEPARTMENT", 12, 20]]) {
    const book = randomUUID(); await call("POST", at + "/phonebooks", token, { id: book, name, kind });
    const { people } = await call("GET", `${at}/phonebooks/${book}/people`, token);
    await call("POST", `${at}/phonebooks/${book}/people`, token, { add: people.filter((p) => p.phone).slice(from, to).map((p) => p.id), remove: [] });
  }
  const states = ["JOINED", "VISITED", "JOINED", "NO_ANSWER", "VISITED", "CONTACTED", null];
  for (const [k, status] of states.entries()) {
    const id = randomUUID();
    await call("POST", at + "/first-timers", token, { id, name: `${first[(k * 5 + i * 3) % 24]} Newcomer`, phone: phone(), visitedOn: sunday(Math.max(0, 5 - k)), invitedBy: first[k] + " " + last[(k + i) % 5], isChild: false, storage: true, sms: true, whatsapp: k % 2 === 0, wordingVersion: version });
    if (worker) await call("POST", `${at}/first-timers/${id}/assign`, token, { userId: worker });
    if (status) await call("POST", `${at}/first-timers/${id}/status`, token, { status });
  }
  console.log("CGMI " + place + ": 24 members, 10 weeks of headcounts, 7 first-timers");
}
const saveSignIns = () => writeFileSync("SIGN-INS.txt", ["CGMI demo sign-ins. Invented data only. Share only with people trying the demo.", "", ...[{ ...hq, does: "HQ admin, sees all branches" }, ...people].flatMap((a) => [a.does, "  Email:    " + a.email, "  Password: " + a.password, ...(a.pin ? ["  Phone:    " + a.phone, "  PIN:      " + a.pin] : []), ""])].join("\r\n"));
if (empty) { saveSignIns(); console.log("Done. The HQ sign-in is in SIGN-INS.txt"); process.exit(0); }
// Church life and money. Each person does their own part, because the system lets nobody approve their own spending.
const id = randomUUID, naira = (n) => Math.round(n) * 100, unitId = (at) => at.split("/").at(-1);
const as = Object.fromEntries(await Promise.all(people.map(async (p) => [p.email.split("@")[0], await enter(await signIn(p), churches[0].id)])));
// Everyone but HQ also gets a phone number and a PIN: HQ gives a starting PIN, and they choose their own.
for (const { id: assignment, name } of (await call("GET", branches[0] + "/team", token)).people) {
  const p = people.find((x) => x.name === name), given = await call("POST", `${branches[0]}/team/${assignment}/pin`, token, { phone: phone() });
  p.phone = given.phone.replace("+234", "0");
  for (let i = 0; !p.pin; i++) { const pin = String(randomInt(10 ** given.digits)).padStart(given.digits, "0"); await call("POST", CG + "/signin", null, { phone: p.phone, pin: given.startPin, newPin: pin, remember: false }).then(() => { p.pin = pin; }, (e) => { if (i > 9) throw e; }); }
}
// Two people without an account ask to join.
const joinWords = (await call("GET", CG + "/public/join-wording")).version;
for (const [firstName, lastName, note] of [["Blessing", "Newcomer", "I moved to Benin City in November. Grace from the choir invited me."], ["Tunde", "Visitor", ""]]) await call("POST", CG + "/public/join", null, { id: randomUUID(), branchId: branches[0].split("/").at(-1), firstName, lastName, phone: phone(), note, pin: "4827", agree: true, sms: true, whatsapp: false, wordingVersion: joinWords });
// Chats at Benin Central: one with the church admin, one the pastor approved, and one request still waiting.
const chatAt = branches[0] + "/chat", chatIds = {};
for (const who of ["pastor", "admin", "finance", "member", "usher"]) await call("POST", chatAt + "/agree", as[who], { adult: true });
for (const p of [...(await call("GET", chatAt, as.admin)).people, ...(await call("GET", chatAt, as.member)).people]) chatIds[p.name.split(" ")[0].toLowerCase()] = p.id;
const say = (from, to, body) => call("POST", `${chatAt}/${chatIds[to]}/messages`, as[from], { id: id(), body });
await say("member", "church", "Good morning. What time is the choir rehearsal this week?"); await say("admin", "member", "Good morning! It is on Saturday at 4pm."); await say("member", "church", "Thank you.");
await say("admin", "pastor", "The hall is booked for the visitors' lunch, Pastor.");
await call("POST", `${chatAt}/${chatIds.pastor}/request`, as.member, { id: id(), note: "I would like to talk about joining the workers' class." }); await call("POST", `${chatAt}/${chatIds.member}/decide`, as.pastor, { approve: true }); await say("pastor", "member", "You are welcome. The next class starts on Sunday after service.");
await call("POST", `${chatAt}/${chatIds.pastor}/request`, as.usher, { id: id(), note: "A question about the ushers' rota." });
// These two only fill the other branches with figures. They are not in the list of sign-ins.
const helpers = [], second = await enter(main, churches[1].id), plainRole = (await call("GET", CA + "/roles/church/" + churches[1].id, second)).find((r) => r.name === "All Members").id;
for (const [name, role] of [["Treasurer", "FINANCE_OFFICER"], ["Elder", "BRANCH_ADMIN"]]) {
  await call("POST", CA + "/people", second, [{ name: { first: name, last: "Demo" }, contactInfo: { email: name.toLowerCase() + "@demo.example" }, membershipStatus: "Staff" }]);
  const a = await account(name, "Demo", name.toLowerCase() + "@demo.example", churches[1].id);
  await call("POST", CA + "/rolemembers", second, [{ roleId: plainRole, userId: a.id }]);
  for (const at of branches.slice(1)) await call("POST", CG + "/role-assignments", token, { churchappsUserId: a.id, displayName: a.name, unitId: unitId(at), role });
  helpers.push(await enter(await signIn(a), churches[1].id));
}
const [home] = branches, year = iso(day(0)).slice(0, 4), inYear = (d) => (d < year + "-01-01" ? year + "-01-01" : d);
for (const [i, at] of branches.entries()) {
  const [asks, approves] = i ? helpers : [as.finance, as.pastor], size = places[i][2] / 300;
  await call("POST", at + "/journals", asks, { id: id(), heldOn: year + "-01-01", fund: "GENERAL", description: "Opening balances", lines: [{ account: "1000", side: "DEBIT", amountKobo: naira(150000 * size) }, { account: "1010", side: "DEBIT", amountKobo: naira(2400000 * size) }, { account: "3000", side: "CREDIT", amountKobo: naira(150000 * size) + naira(2400000 * size) }] });
  for (let w = 9; w >= 0; w--) await call("POST", at + "/income", asks, { id: id(), heldOn: inYear(sunday(w)), into: "1000", fund: "GENERAL", description: "Sunday services", lines: [{ account: "4000", amountKobo: naira(size * randomInt(420, 560) * 1000) }, { account: "4010", amountKobo: naira(size * randomInt(160, 230) * 1000) }] });
  await call("POST", at + "/income", asks, { id: id(), heldOn: inYear(sunday(3)), into: "1010", fund: "BUILDING", description: "Building thanksgiving", lines: [{ account: "4030", amountKobo: naira(size * 850000) }] });
  await call("POST", at + "/transfers", asks, { id: id(), heldOn: iso(day(2)), from: "1000", to: "1010", fund: "GENERAL", amountKobo: naira(size * 5000000), description: "Paid into the bank" });
  for (const [back, code, amount, payee, what, from] of [[50, "5010", 600000, "Demo Property", "Hall rent", "1010"], [36, "5020", 185000, "Demo Fuel Station", "Diesel for the generator", "1000"], [22, "5050", 240000, "Sample Sound Shop", "Two microphones", "1010"], [15, "5030", 120000, "Welfare team", "Food parcels", "1000"], [8, "5000", 450000, "Church staff", "Monthly allowances", "1010"]]) {
    const x = id(); await call("POST", at + "/expenses", asks, { id: x, spentOn: inYear(iso(day(back))), account: code, paidFrom: from, fund: "GENERAL", amountKobo: naira(amount * size), payee, description: what, receiptNo: "D-" + randomInt(100, 999) }); await call("POST", `${at}/expenses/${x}/decide`, approves, { approve: true });
  }
  for (const [code, amount] of [["4000", 26000000], ["4010", 10000000], ["4030", 5000000], ["5000", 5400000], ["5010", 600000], ["5020", 1800000], ["5030", 1500000], ["5050", 200000], ["5040", 2000000]]) await call("POST", at + "/budget", asks, { year: Number(year), account: code, amountKobo: naira(amount * size), was: null });
  const [city, state, address, latitude, longitude] = [["Benin City", "Edo", "1 Demo Road", 6.335, 5.6037], ["Ikeja", "Lagos", "1 Demo Avenue", 6.6018, 3.3515], ["Enugu", "Enugu", "1 Demo Street", 6.4584, 7.5464]][i];
  await call("POST", at + "/place", token, { listed: false, address, city, state, phone: phone(), services: "Sundays 8:00 and 10:30\nWednesdays 18:00", latitude, longitude });
}
for (const [who, code, amount, payee, what] of [["finance", "5060", 95000, "Demo Electrician", "Repair of the hall lights"], ["admin", "5080", 42000, "Sample Printers", "Programmes for New Year service"]]) await call("POST", home + "/expenses", as[who], { id: id(), spentOn: iso(day(1)), account: code, paidFrom: "1000", fund: "GENERAL", amountKobo: naira(amount), payee, description: what, receiptNo: null });

const post = (who, at, o, tell = false) => (async () => call("POST", `${CG}/units/${at}/posts`, who, { id: id(), kind: "ANNOUNCEMENT", startsAt: null, endsAt: null, place: null, ...o, tellPeople: tell ? (await call("GET", `${CG}/units/${at}/notice-audience`, who)).people : null }))();
const event = (ahead, from, to, o) => ({ kind: "EVENT", startsAt: `${iso(day(-ahead))}T${from}:00+01:00`, endsAt: `${iso(day(-ahead))}T${to}:00+01:00`, ...o });
const hqUnit = (await call("GET", CG + "/units", token)).find((u) => u.level === "HQ").id, benin = unitId(home);
await post(token, hqUnit, { title: "Welcome to the CGMI app", body: "One place for news, sermons, prayer and giving thanks, for every branch." }, true);
await post(token, hqUnit, event(9, "17:00", "20:00", { title: "National night of worship", body: "All branches together. Come with your family and friends.", place: "National headquarters" }));
await post(as.admin, benin, event(5, "09:00", "11:30", { title: "Youth breakfast", body: "Food, games and a short talk for ages 13 to 25.", place: "Church hall" }), true);
await post(as.pastor, benin, event(16, "10:00", "13:00", { title: "Free health check", body: "Doctors from our church will check blood pressure and blood sugar.", place: "Church car park" }));
await post(as.admin, benin, { title: "New service times", body: "From next Sunday, the first service starts at 8:00 and the second at 10:30." });
// A few quiet notes stand in for a recording, so that there is something to play.
const tune = () => {
  const rate = 8000, seconds = 30, b = Buffer.alloc(44 + rate * seconds * 2), notes = [262, 330, 392, 523, 392, 330];
  b.write("RIFF", 0); b.writeUInt32LE(b.length - 8, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(b.length - 44, 40);
  for (let i = 0; i < rate * seconds; i++) { const at = (i / rate) % 1; b.writeInt16LE(Math.round(6000 * Math.sin((2 * Math.PI * notes[Math.floor(i / rate) % 6] * i) / rate) * Math.sin(Math.PI * at)), 44 + i * 2); }
  return b;
};
const record = async (who, at) => {
  const file = id(), data = tune();
  await call("POST", `${CG}/units/${at}/sermon-files`, who, { id: file, kind: "AUDIO", bytes: data.length });
  const r = await fetch(`${base}${CG}/sermon-files/${file}/pieces/0`, { method: "POST", headers: { Authorization: "Bearer " + who, "Content-Type": "application/octet-stream" }, body: data });
  if (!r.ok) throw new Error("recording: " + r.status);
  return file;
};
for (const [weeks, at, who, title, preacher, scripture, notes] of [[1, benin, as.admin, "Hope that holds", "Pastor Demo", "Hebrews 6:19", "1. Hope is an anchor, not a wish.\n2. It holds when we cannot see.\n3. We hold on together."], [2, benin, as.admin, "Good neighbours", "Pastor Demo", "Luke 10:25-37", "Who needed you this week? Choose one person and call them today."], [3, hqUnit, token, "One church, many places", "Guest Speaker", "Ephesians 4:4-6", "A message for every branch about unity."]]) await call("POST", `${CG}/units/${at}/sermons`, who, { id: id(), title, preacher, preachedOn: sunday(weeks), scripture, notes, videoUrl: null, audioUrl: null, audioFile: await record(who, at), everyone: weeks !== 2, tellPeople: null });
const noteWords = (await call("GET", CG + "/public/note-wording")).version, visitorSays = (o) => call("POST", CG + "/public/notes", null, { id: id(), branchId: benin, name: "Invented Visitor", phone: null, title: null, showName: false, agree: true, wordingVersion: noteWords, ...o });
await visitorSays({ kind: "PRAYER", phone: phone(), body: "I am new in the city and looking for work. Please pray for me." });
await visitorSays({ kind: "TESTIMONY", title: "Thank you for the welcome", body: "I visited last Sunday and three people greeted me by name.", showName: true });
await call("POST", home + "/prayers", as.member, { id: id(), body: "Please pray for my exams next month.", circle: "BRANCH" });
await call("POST", home + "/prayers", as.member, { id: id(), body: "Please pray with me about a family matter.", circle: "PASTOR" });
await call("POST", home + "/prayers", as.usher, { id: id(), body: "Please pray for safe travel for our visiting team.", circle: "TEAM" });
for (const [who, title, body, showName, show] of [["usher", "A new job", "After eight months of waiting, I start work on Monday. Thank you for praying with me.", true, true], ["member", "My mother is well again", "She came home from hospital this week.", false, true], ["member", "Safe journey", "We had a long trip and arrived safely.", true, false]]) { const x = id(); await call("POST", home + "/testimonies", as[who], { id: x, title, body, showName, agree: true }); if (show) await call("POST", `${home}/testimonies/${x}/decide`, as.pastor, { publish: true }); }
console.log("News, events, sermons, prayer, testimonies, branch finder, accounts and budgets");
saveSignIns();
console.log("Done. Sign-ins are in SIGN-INS.txt");
