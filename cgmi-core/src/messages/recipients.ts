import type pg from "pg";
import { isUnder18, normalPhone, today } from "../members/check.ts";
import { type ChurchApps, isoDay } from "../members/churchapps.ts";
import { phonebookPeople } from "../phonebooks/routes.ts";

/** Each needs its own consent. */
export type Consent = "SMS" | "WHATSAPP";

export interface Recipient { personId: string | null; firstTimerId: string | null; name: string; firstName: string; phone: string }
export type Reason = "noConsent" | "optedOut" | "under18" | "badPhone" | "samePhone" | "notTestNumber";
export type Audience = { kind: "BULK"; to: "EVERYONE" | "FIRST_TIMERS" } | { kind: "BULK"; to: "GROUP"; groupId: string } | { kind: "BULK"; to: "PHONEBOOK"; phonebookId: string } | { kind: "BIRTHDAY" } | { kind: "WELCOME" };

/** An opt-out covers the phone in every branch. Only this person's own consent, given on or after that day and recorded later, lifts it. $1 phone; c is their newest consent for the channel. */
export const STOPPED = `EXISTS (SELECT 1 FROM opt_outs o WHERE o.phone = $1 AND NOT (c.recorded_at > o.recorded_at AND c.obtained_on >= (o.recorded_at AT TIME ZONE 'Africa/Lagos')::date))`;

interface Candidate { personId: string | null; firstTimerId: string | null; name: string; firstName: string; phone: string | null; under18: boolean; sms: boolean; /** Marked in ChurchApps itself. */ stoppedThere: boolean; consentAt: Date | null; consentOn: string | null }

const hasBirthday = (birth: string, on: string) => birth.slice(5) === on.slice(5) || (birth.endsWith("-02-29") && on.endsWith("-02-28") && new Date(on.slice(0, 4) + "-02-29T00:00:00Z").getUTCMonth() !== 1);

export async function findRecipients(pool: pg.Pool, ca: ChurchApps, branchId: string, a: Audience, testNumbers: Set<string> | null, on = today(), consent: Consent = "SMS"): Promise<{ ready: Recipient[]; leftOut: Record<Reason, number> }> {
  const candidates = a.kind === "WELCOME" || (a.kind === "BULK" && a.to === "FIRST_TIMERS") ? await firstTimers(pool, branchId, a.kind === "WELCOME", on, consent) : await members(pool, ca, branchId, a, on, consent);
  const phones = [...new Set(candidates.map((c) => c.phone).filter((p) => p !== null))];
  const stopped = Map.groupBy((await pool.query("SELECT phone, recorded_at AS at, (recorded_at AT TIME ZONE 'Africa/Lagos')::date::text AS day FROM opt_outs WHERE phone = ANY($1)", [phones])).rows as { phone: string; at: Date; day: string }[], (r) => r.phone);
  const leftOut: Record<Reason, number> = { noConsent: 0, optedOut: 0, under18: 0, badPhone: 0, samePhone: 0, notTestNumber: 0 }, ready = new Map<string, Recipient>();
  for (const c of candidates) {
    const why: Reason | null = c.under18 ? "under18" : !c.sms ? "noConsent" : !c.phone ? "badPhone"
      : c.stoppedThere || stopped.get(c.phone)?.some((o) => !(c.consentAt! > o.at && c.consentOn! >= o.day)) ? "optedOut" : testNumbers && !testNumbers.has(c.phone) ? "notTestNumber" : ready.has(c.phone) ? "samePhone" : null;
    if (why) leftOut[why]++;
    else ready.set(c.phone!, { personId: c.personId, firstTimerId: c.firstTimerId, name: c.name, firstName: c.firstName, phone: c.phone! });
  }
  return { ready: [...ready.values()], leftOut };
}

async function members(pool: pg.Pool, ca: ChurchApps, branchId: string, a: Audience, on: string, kind: Consent): Promise<Candidate[]> {
  let people = (await ca.people()).filter((p) => p.membershipStatus !== "Deceased");
  if (a.kind === "BULK" && a.to === "GROUP") { const inGroup = new Set((await ca.groupMembers(a.groupId)).map((m) => m.personId)); people = people.filter((p) => inGroup.has(p.id)); }
  if (a.kind === "BULK" && a.to === "PHONEBOOK") { const book = await phonebookPeople(pool, branchId, a.phonebookId); people = people.filter((p) => book.people.has(p.id)); }
  if (a.kind === "BIRTHDAY") {
    const had = new Set((await pool.query(`SELECT r.churchapps_person_id AS id FROM message_recipients r JOIN messages m ON m.id = r.message_id WHERE m.branch_id = $1 AND m.kind = 'BIRTHDAY' AND m.status NOT IN ('DRAFT','EXPIRED') AND r.status NOT IN ('SKIPPED','FAILED') AND (m.confirmed_at AT TIME ZONE 'Africa/Lagos')::date = $2`, [branchId, on])).rows.map((r) => r.id));
    people = people.filter((p) => { const b = isoDay(p.birthDate); return !!b && hasBirthday(b, on) && !had.has(p.id); });
  }
  const consent = new Map((await pool.query("SELECT DISTINCT ON (churchapps_person_id) churchapps_person_id AS id, granted, recorded_at AS at, obtained_on::text AS day FROM consents WHERE branch_id = $1 AND kind = $2 AND churchapps_person_id IS NOT NULL ORDER BY churchapps_person_id, consents.id DESC", [branchId, kind])).rows.map((r) => [r.id, r]));
  return people.map((p) => {
    const c = consent.get(p.id), birth = isoDay(p.birthDate);
    return { personId: p.id, firstTimerId: null, name: p.name?.display ?? "", firstName: p.name?.first ?? "", phone: normalPhone(p.contactInfo?.mobilePhone ?? ""), under18: p.householdRole === "Child" || (!!birth && isUnder18(birth, on)), sms: c?.granted === true, stoppedThere: !!p.smsOptedOut, consentAt: c?.at ?? null, consentOn: c?.day ?? null };
  });
}

async function firstTimers(pool: pg.Pool, branchId: string, welcome: boolean, on: string, kind: Consent): Promise<Candidate[]> {
  const { rows } = await pool.query(
    `SELECT f.id, f.name, f.phone, f.is_child, c.granted, c.recorded_at AS at, c.obtained_on::text AS day FROM first_timers f
     LEFT JOIN LATERAL (SELECT granted, recorded_at, obtained_on FROM consents WHERE first_timer_id = f.id AND kind = $4 ORDER BY id DESC LIMIT 1) c ON true
     WHERE f.branch_id = $1 AND f.removed_at IS NULL AND f.status <> 'NOT_INTERESTED'
       AND (NOT $2 OR (f.visited_on > $3::date - 14 AND NOT EXISTS (SELECT 1 FROM message_recipients r JOIN messages m ON m.id = r.message_id WHERE r.first_timer_id = f.id AND m.kind = 'WELCOME' AND m.status NOT IN ('DRAFT','EXPIRED') AND r.status NOT IN ('SKIPPED','FAILED'))))
     ORDER BY f.visited_on DESC, f.recorded_at DESC`, [branchId, welcome, on, kind]);
  return rows.map((r) => ({ personId: null, firstTimerId: r.id, name: r.name, firstName: r.name.split(/\s+/)[0], phone: r.phone, under18: r.is_child, sms: r.granted === true, stoppedThere: false, consentAt: r.at, consentOn: r.day }));
}
