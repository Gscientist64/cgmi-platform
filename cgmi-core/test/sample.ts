import { COLUMNS } from "../src/members/check.ts";
export type Row = Partial<Record<(typeof COLUMNS)[number], string>>;
export const member = (o: Row = {}): Row => ({ first_name: "Ada", last_name: "Invented", consent_storage: "yes", consent_date: "01/12/2026", ...o });
export const toCsv = (rows: Row[]) => [COLUMNS.join(","), ...rows.map((r) => COLUMNS.map((c) => (/[",]/.test(r[c] ?? "") ? `"${r[c]!.replaceAll('"', '""')}"` : r[c] ?? "")).join(","))].join("\r\n");
/** Invented members in families of four: Head, Spouse and two children who share the Head's phone. */
export const invented = (count: number): Row[] => Array.from({ length: count }, (_, i) => {
  const f = Math.floor(i / 4), role = ["Head", "Spouse", "Child", "Child"][i % 4]!, child = role === "Child";
  return member({ first_name: `Test${i}`, last_name: `Family${f}`, phone: "0803" + String(1000000 + f), birth_date: child ? "05/06/2018" : "05/06/1985", gender: i % 2 ? "Female" : "Male", family_code: "F" + f, family_role: role,
    consent_sms: i % 2 ? "yes" : "no", ...(child ? { guardian_name: `Test${f * 4} Family${f}`, guardian_consent: "yes" } : {}) });
});
