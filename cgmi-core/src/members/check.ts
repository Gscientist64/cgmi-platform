import { parse } from "csv-parse/sync";
import { parsePhoneNumberFromString } from "libphonenumber-js";

export const COLUMNS = ["first_name", "last_name", "phone", "birth_date", "gender", "marital_status", "membership_status", "family_code", "family_role",
  "consent_storage", "consent_sms", "consent_whatsapp", "consent_date", "guardian_name", "guardian_consent"] as const;
type Column = (typeof COLUMNS)[number];
const REQUIRED: Column[] = ["first_name", "last_name", "consent_storage", "consent_date"];
export const MAX_ROWS = 1000;
const CHOICES = {
  gender: ["Male", "Female"],
  marital_status: ["Single", "Married", "Divorced", "Widowed"],
  membership_status: ["Visitor", "Regular Attendee", "Member", "Staff", "Inactive"],
  family_role: ["Head", "Spouse", "Child", "Other"]
} as const;

export interface MemberRow {
  row: number; firstName: string; lastName: string; phone: string | null; birthDate: string | null; gender: string | null; maritalStatus: string | null;
  membershipStatus: string; familyCode: string | null; familyRole: string; sms: boolean; whatsapp: boolean; consentDate: string; guardianName: string | null;
}
export interface Problem { row: number; field: string; message: string }
export interface ExistingPerson { firstName: string; lastName: string; phones: string[]; birthDate: string | null }
export interface CheckResult { total: number; ready: MemberRow[]; problems: Problem[]; remainingCsv: string }

export const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());

export function normalPhone(value: string): string | null {
  const p = parsePhoneNumberFromString(value, "NG");
  return p?.isValid() ? p.number : null;
}

/** DD/MM/YYYY to YYYY-MM-DD, or null when it is not a real date. */
export function parseDate(value: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (!m) return null;
  const iso = `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  const d = new Date(iso + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(iso) && iso >= "1900-01-01" ? iso : null;
}

export function isUnder18(birthDate: string, on = today()): boolean {
  return `${Number(birthDate.slice(0, 4)) + 18}${birthDate.slice(4)}` > on;
}

const yesNo = (v: string) => (/^(yes|y|true|1)$/i.test(v) ? true : /^(no|n|false|0|)$/i.test(v) ? false : null);
const fold = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const phoneKey = (first: string, phone: string) => `p|${fold(first)}|${phone}`;
const birthKey = (first: string, last: string, birth: string) => `b|${fold(first)}|${fold(last)}|${birth}`;
const quote = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
const keysOf = (r: MemberRow) => [r.phone && phoneKey(r.firstName, r.phone), r.birthDate && birthKey(r.firstName, r.lastName, r.birthDate)].filter((k): k is string => !!k);

export class FileProblem extends Error {}

/** Checks a whole file without saving anything. Row numbers match the spreadsheet: the heading is row 1. */
export function checkFile(csv: string, existing: ExistingPerson[] = [], on = today()): CheckResult {
  let records: string[][];
  try {
    const firstLine = csv.slice(0, csv.indexOf("\n") + 1 || undefined);
    records = parse(csv, { bom: true, relax_column_count: true, trim: true, delimiter: firstLine.split(";").length > firstLine.split(",").length ? ";" : "," });
  } catch { throw new FileProblem("The file could not be read. Save it from Excel as \"CSV UTF-8\" and try again."); }
  const header = (records[0] ?? []).map((h) => fold(h).replaceAll(" ", "_"));
  while (header.at(-1) === "") header.pop();
  const missing = REQUIRED.filter((c) => !header.includes(c)), unknown = header.filter((h) => !(COLUMNS as readonly string[]).includes(h));
  if (missing.length) throw new FileProblem(`These columns are missing: ${missing.join(", ")}. Please use the template.`);
  if (unknown.length) throw new FileProblem(`These columns are not in the template: ${unknown.map((u) => u || "(blank)").join(", ")}. Please remove them.`);
  if (new Set(header).size !== header.length) throw new FileProblem("A column appears twice. Please use the template.");

  const problems: Problem[] = [], rows: { data: MemberRow; raw: string[] }[] = [];
  const bad = (row: number, field: string, message: string) => { problems.push({ row, field, message }); };
  records.slice(1).forEach((raw, i) => {
    if (raw.every((v) => v === "")) return;
    const row = i + 2, get = (c: Column) => raw[header.indexOf(c)] ?? "";
    if (raw.slice(header.length).some((v) => v !== "")) bad(row, "", "There are more values than columns. Check for extra commas.");
    const choice = (c: keyof typeof CHOICES) => {
      const v = get(c), found = CHOICES[c].find((o) => fold(o) === fold(v));
      if (v && !found) bad(row, c, `Use one of: ${CHOICES[c].join(", ")}.`);
      return found ?? null;
    };
    const flag = (c: Column) => { const v = yesNo(get(c)); if (v === null) bad(row, c, "Use yes or no."); return v ?? false; };
    const name = (c: "first_name" | "last_name", label: string) => {
      const v = get(c);
      if (!v) bad(row, c, `${label} is missing.`);
      else if (/[?\uFFFD]/.test(v)) bad(row, c, `${label} has a damaged letter. Save the file as "CSV UTF-8" and type the name again.`);
      else if (v.length > 60) bad(row, c, `${label} is too long.`);
      return v;
    };
    const date = (c: Column, label: string) => {
      const v = get(c); if (!v) return null;
      const d = parseDate(v);
      if (!d) bad(row, c, `${label} must be a real date written DD/MM/YYYY.`);
      else if (d > on) bad(row, c, `${label} is in the future.`);
      return d;
    };

    const firstName = name("first_name", "First name"), lastName = name("last_name", "Last name");
    const phoneText = get("phone"), phone = phoneText ? normalPhone(phoneText) : null;
    if (/^\d(\.\d+)?e\+?\d+$/i.test(phoneText)) bad(row, "phone", "Excel has shortened this phone number. Format the column as Text and type it again.");
    else if (phoneText && !phone) bad(row, "phone", "This is not a valid phone number. Example: 08031234567.");
    const birthDate = date("birth_date", "Birth date"), gender = choice("gender"), maritalStatus = choice("marital_status");
    const membershipStatus = choice("membership_status") ?? "Member", role = choice("family_role"), familyCode = get("family_code") || null;
    if (familyCode && !get("family_role")) bad(row, "family_role", "Give this person's role in the family.");

    const storage = flag("consent_storage"), sms = flag("consent_sms"), whatsapp = flag("consent_whatsapp"), consentDate = date("consent_date", "Consent date");
    if (!storage && yesNo(get("consent_storage")) !== null) bad(row, "consent_storage", "This person has not agreed that we may keep their details, so they cannot be imported.");
    if (!get("consent_date")) bad(row, "consent_date", "The date consent was given is missing.");
    if ((sms || whatsapp) && !phoneText) bad(row, "phone", "They agreed to messages but have no phone number.");
    const isChild = role === "Child" || (!!birthDate && birthDate <= on && isUnder18(birthDate, on)), guardianName = get("guardian_name") || null, guardianConsent = flag("guardian_consent");
    if (isChild && !guardianName) bad(row, "guardian_name", "A child needs a parent or guardian's name.");
    if (isChild && !guardianConsent) bad(row, "guardian_consent", "A child needs a parent or guardian's consent.");

    rows.push({ raw, data: { row, firstName, lastName, phone, birthDate, gender, maritalStatus, membershipStatus, familyCode, familyRole: familyCode ? role ?? "Other" : role === "Child" ? "Child" : "Head", sms, whatsapp, consentDate: consentDate ?? "", guardianName: isChild ? guardianName : null } });
  });
  if (!rows.length) throw new FileProblem("The file has no members in it.");
  if (rows.length > MAX_ROWS) throw new FileProblem(`The file has ${rows.length} members. The most is ${MAX_ROWS} at a time.`);

  const inBranch = new Set(existing.flatMap((p) => [...p.phones.map(normalPhone).filter((x): x is string => !!x).map((x) => phoneKey(p.firstName, x)), ...(p.birthDate ? [birthKey(p.firstName, p.lastName, p.birthDate)] : [])]));
  const seen = new Map<string, number>();
  for (const { data } of rows) {
    const keys = keysOf(data), earlier = keys.map((k) => seen.get(k)).find((n) => n !== undefined);
    if (keys.some((k) => inBranch.has(k))) bad(data.row, "", "This person is already in the branch.");
    else if (earlier !== undefined) bad(data.row, "", `This looks like the same person as row ${earlier}.`);
    keys.forEach((k) => { if (!seen.has(k)) seen.set(k, data.row); });
  }

  const families = Map.groupBy(rows.filter((r) => r.data.familyCode), (r) => fold(r.data.familyCode!));
  for (const members of families.values()) {
    const heads = members.filter((m) => m.data.familyRole === "Head"), code = members[0]!.data.familyCode;
    if (heads.length === 0) bad(members[0]!.data.row, "family_role", `Family ${code} has no Head.`);
    heads.slice(1).forEach((h) => bad(h.data.row, "family_role", `Family ${code} already has a Head in row ${heads[0]!.data.row}.`));
  }
  // A family is imported together or not at all. Otherwise the corrected row would later create the same family twice.
  const wrong = new Set(problems.map((p) => p.row));
  for (const members of families.values()) {
    const first = members.find((m) => wrong.has(m.data.row));
    if (first) members.filter((m) => !wrong.has(m.data.row)).forEach((m) => bad(m.data.row, "family_code", `Waiting for family ${m.data.familyCode}: see row ${first.data.row}.`));
  }
  const held = new Set(problems.map((p) => p.row));
  problems.sort((a, b) => a.row - b.row);
  const left = rows.filter((r) => held.has(r.data.row));
  return {
    total: rows.length, problems, ready: rows.filter((r) => !held.has(r.data.row)).map((r) => r.data),
    remainingCsv: left.length ? "\uFEFF" + [header, ...left.map((r) => r.raw)].map((r) => r.map(quote).join(",")).join("\r\n") + "\r\n" : ""
  };
}
