import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkFile, FileProblem, isUnder18, normalPhone, parseDate } from "../src/members/check.ts";
import { invented, member, type Row, toCsv } from "./sample.ts";

const ON = "2026-12-29";
const check = (rows: Row[], existing: Parameters<typeof checkFile>[1] = []) => checkFile(toCsv(rows), existing, ON);
const fields = (rows: Row[]) => check(rows).problems.map((p) => `${p.row}:${p.field}`);

describe("checking a file", () => {
  it("accepts 200 invented members in families", () => { const r = check(invented(200)); assert.deepEqual(r.problems, []); assert.equal(r.ready.length, 200); assert.equal(r.remainingCsv, ""); });
  it("reads phone numbers however they are written", () => {
    for (const p of ["08031234567", "8031234567", "+234 803 123 4567", "2348031234567", "0803-123-4567"]) assert.equal(normalPhone(p), "+2348031234567", p);
    for (const p of ["0803123", "abc", "12345678901234567"]) assert.equal(normalPhone(p), null, p);
  });
  it("reads dates as day first and refuses unreal ones", () => {
    assert.equal(parseDate("03/04/1990"), "1990-04-03"); assert.equal(parseDate("29/02/2024"), "2024-02-29");
    for (const d of ["31/02/2020", "29/02/2023", "1990-04-03", "12/25/1990", "1/1/90"]) assert.equal(parseDate(d), null, d);
  });
  it("knows who is under 18 on the day", () => { assert.equal(isUnder18("2008-12-29", ON), false); assert.equal(isUnder18("2008-12-30", ON), true); });
  it("names the row and column of each mistake", () => {
    const bad: [Row, string][] = [
      [{ first_name: "" }, "first_name"], [{ last_name: "Ad?" }, "last_name"], [{ phone: "123" }, "phone"], [{ phone: "2.34803E+12" }, "phone"], [{ birth_date: "31/02/2000" }, "birth_date"], [{ birth_date: "01/01/2030" }, "birth_date"],
      [{ gender: "X" }, "gender"], [{ consent_storage: "" }, "consent_storage"], [{ consent_storage: "maybe" }, "consent_storage"], [{ consent_date: "" }, "consent_date"], [{ consent_date: "01/01/2027" }, "consent_date"], [{ consent_sms: "yes" }, "phone"]];
    for (const [change, field] of bad) assert.deepEqual(fields([member({ first_name: "Good" }), member(change)]), ["3:" + field], JSON.stringify(change));
  });
  it("needs a guardian for a child, by age or by role", () => {
    assert.deepEqual(fields([member({ birth_date: "01/01/2015" })]), ["2:guardian_name", "2:guardian_consent"]);
    assert.deepEqual(fields([member({ family_role: "Child", guardian_name: "A Parent" })]), ["2:guardian_consent"]);
    assert.deepEqual(fields([member({ birth_date: "01/01/2015", guardian_name: "A Parent", guardian_consent: "yes" })]), []);
  });
  it("blank message consent means no", () => { const r = check([member()]).ready[0]!; assert.equal(r.sms, false); assert.equal(r.whatsapp, false); });
  it("flags duplicates but allows a shared family phone", () => {
    assert.deepEqual(fields([member({ phone: "08031234567" }), member({ first_name: "Bola", phone: "08031234567" }), member({ first_name: "ADA ", last_name: "Other", phone: "+2348031234567" })]), ["4:"]);
    const r = check([member({ phone: "08031234567" })], [{ firstName: "ada", lastName: "x", phones: ["0803 123 4567"], birthDate: null }]);
    assert.match(r.problems[0]!.message, /already in the branch/);
  });
  it("holds back a whole family when one row is wrong", () => {
    const rows = invented(8); rows[1]!.phone = "1";
    const r = check(rows);
    assert.deepEqual(r.problems.map((p) => p.row), [2, 3, 4, 5]); assert.deepEqual(r.ready.map((x) => x.row), [6, 7, 8, 9]);
    assert.equal(checkFile(r.remainingCsv, [], ON).total, 4, "the leftover file can be corrected and used again");
  });
  it("wants exactly one head per family", () => {
    const f = (first_name: string, family_role: string) => member({ first_name, family_code: "K", family_role });
    assert.ok(fields([f("A", "Spouse"), f("B", "Other")]).includes("2:family_role")); assert.ok(fields([f("A", "Head"), f("B", "Head")]).includes("3:family_role"));
  });
  it("keeps spreadsheet row numbers when rows are blank", () => assert.deepEqual(fields([member(), {}, member({ first_name: "" })]), ["4:first_name"]));
  it("reads semicolon files and quoted commas", () => {
    assert.equal(checkFile(toCsv([member()]).replaceAll(",", ";"), [], ON).ready.length, 1);
    assert.equal(check([member({ last_name: 'Ade, "Jr"' })]).ready[0]!.lastName, 'Ade, "Jr"');
  });
  it("refuses unusable files with a plain message", () => {
    for (const f of ["", "first_name,last_name\r\nA,B", toCsv([]), toCsv([member()]).replace("gender", "religion"), toCsv(Array.from({ length: 1001 }, (_, i) => member({ first_name: "N" + i })))]) assert.throws(() => checkFile(f, [], ON), FileProblem);
  });
});
