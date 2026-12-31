import type { Request } from "express";
import type pg from "pg";
import { z } from "zod";
import { HttpError, requireOpenBranch, type Role } from "../access.ts";

export interface CaPerson { id: string; name?: { first?: string; last?: string; display?: string }; contactInfo?: { homePhone?: string; mobilePhone?: string; workPhone?: string; email?: string }; birthDate?: string; householdId?: string; householdRole?: string; membershipStatus?: string; smsOptedOut?: boolean; importKey?: string }

/** Calls ChurchApps with the user's own login, so its permissions apply as well as ours. */
export class ChurchApps {
  #url: string; #token: string;
  constructor(url: string, token: string) { this.#url = url; this.#token = token; }

  async #call<T>(method: string, path: string, body?: unknown, batchId?: string, need = "edit people"): Promise<T> {
    let r: Response;
    try {
      r = await fetch(this.#url + path, {
        method, signal: AbortSignal.timeout(30_000), body: body === undefined ? undefined : JSON.stringify(body),
        headers: { Authorization: "Bearer " + this.#token, "Content-Type": "application/json", ...(batchId ? { "X-Batch-Id": batchId } : {}) }
      });
    } catch { throw new HttpError(502, "ChurchApps is not answering. Please try again."); }
    if (r.status === 401) throw new HttpError(403, `Your ChurchApps role in this branch does not allow this. Ask your admin for permission to ${need}.`);
    if (!r.ok) throw new HttpError(502, "ChurchApps could not finish this. Please try again.");
    return (await r.json()) as T;
  }

  people() { return this.#call<CaPerson[]>("GET", "/membership/people"); }
  groups() { return this.#call<{ id: string; name?: string }[]>("GET", "/membership/groups", undefined, undefined, "see groups"); }
  groupMembers(groupId: string) { return this.#call<{ personId?: string }[]>("GET", "/membership/groupmembers?groupId=" + encodeURIComponent(groupId), undefined, undefined, "see group members"); }
  async person(id: string) { const p = await this.#call<Partial<CaPerson>>("GET", "/membership/people/" + encodeURIComponent(id)); return p?.id === id ? (p as CaPerson) : null; }
  addPerson(person: object) { return this.#call<CaPerson[]>("POST", "/membership/people", [person]); }
  account(userEmail: string, firstName: string, lastName: string) { return this.#call<{ id: string; isNewUser?: boolean }>("POST", "/membership/users/loadOrCreate", { userEmail, firstName, lastName }); }
  /** The sign-in already tied to this person, if any. */
  signInOf(personId: string) { return this.#call<{ email?: string } | null>("GET", "/membership/userchurch/personid/" + encodeURIComponent(personId)); }
  linkPerson(userId: string, personId: string) { return this.#call("POST", "/membership/userchurch?userId=" + encodeURIComponent(userId), { personId }); }
  invite(email: string, personName: string) { return this.#call("POST", "/membership/users/sendInviteEmail", { email, personName, contextName: "CGMI", churchName: "" }); }
  roles(churchId: string) { return this.#call<{ id: string; name?: string }[]>("GET", "/membership/roles/church/" + encodeURIComponent(churchId), undefined, undefined, "manage roles"); }
  roleMembers(roleId: string) { return this.#call<{ id: string; userId?: string }[]>("GET", "/membership/rolemembers/roles/" + encodeURIComponent(roleId), undefined, undefined, "manage roles"); }
  addToRole(roleId: string, userId: string) { return this.#call("POST", "/membership/rolemembers", [{ roleId, userId }], undefined, "manage roles"); }
  removeFromRole(id: string) { return this.#call("DELETE", "/membership/rolemembers/" + encodeURIComponent(id), undefined, undefined, "manage roles"); }
  async startBatch(label: string) { return (await this.#call<{ id: string }>("POST", "/membership/batches", { label, source: "cgmi-core" })).id; }
  finishBatch(id: string) { return this.#call("POST", `/membership/batches/${id}/complete`, {}); }
  undoBatch(id: string) { return this.#call<{ status: string }>("POST", `/membership/batches/${id}/undo`, {}); }
  saveHouseholds(items: { name: string }[], batchId: string) { return this.#call<{ id: string }[]>("POST", "/membership/households", items, batchId); }
  savePeople(items: object[], batchId: string) { return this.#call<CaPerson[]>("POST", "/membership/people", items, batchId); }
}

export const isoDay = (v?: string | null) => (v ? String(v).slice(0, 10) : null);

/** The branch must be open, within the user's reach for this job, and the one they are signed in to in ChurchApps. */
export async function openInChurchApps(pool: pg.Pool, req: Request, churchAppsUrl: string, roles: Role[]): Promise<{ branchId: string; ca: ChurchApps }> {
  const branchId = z.uuid().parse(req.params.branchId), unit = await requireOpenBranch(pool, req.user, branchId, roles);
  if (!unit.church) throw new HttpError(409, "This branch is not linked to ChurchApps yet. Ask your HQ admin.");
  if (req.churchApps.churchId !== unit.church) throw new HttpError(409, "Switch to this branch first, then try again.");
  return { branchId, ca: new ChurchApps(churchAppsUrl, req.churchApps.token) };
}
