import { HttpError } from "../access.ts";

export interface CaPerson { id: string; name?: { first?: string; last?: string; display?: string }; contactInfo?: { homePhone?: string; mobilePhone?: string; workPhone?: string }; birthDate?: string; householdId?: string; householdRole?: string; importKey?: string }

/** Calls ChurchApps with the user's own login, so its permissions apply as well as ours. */
export class ChurchApps {
  #url: string; #token: string;
  constructor(url: string, token: string) { this.#url = url; this.#token = token; }

  async #call<T>(method: string, path: string, body?: unknown, batchId?: string): Promise<T> {
    let r: Response;
    try {
      r = await fetch(this.#url + path, {
        method, signal: AbortSignal.timeout(30_000), body: body === undefined ? undefined : JSON.stringify(body),
        headers: { Authorization: "Bearer " + this.#token, "Content-Type": "application/json", ...(batchId ? { "X-Batch-Id": batchId } : {}) }
      });
    } catch { throw new HttpError(502, "ChurchApps is not answering. Please try again."); }
    if (r.status === 401) throw new HttpError(403, "Your ChurchApps role in this branch does not allow this. Ask your admin for permission to edit people.");
    if (!r.ok) throw new HttpError(502, "ChurchApps could not finish this. Please try again.");
    return (await r.json()) as T;
  }

  people() { return this.#call<CaPerson[]>("GET", "/membership/people"); }
  async person(id: string) { const p = await this.#call<Partial<CaPerson>>("GET", "/membership/people/" + encodeURIComponent(id)); return p?.id === id ? (p as CaPerson) : null; }
  async startBatch(label: string) { return (await this.#call<{ id: string }>("POST", "/membership/batches", { label, source: "cgmi-core" })).id; }
  finishBatch(id: string) { return this.#call("POST", `/membership/batches/${id}/complete`, {}); }
  undoBatch(id: string) { return this.#call<{ status: string }>("POST", `/membership/batches/${id}/undo`, {}); }
  saveHouseholds(items: { name: string }[], batchId: string) { return this.#call<{ id: string }[]>("POST", "/membership/households", items, batchId); }
  savePeople(items: object[], batchId: string) { return this.#call<CaPerson[]>("POST", "/membership/people", items, batchId); }
}

export const isoDay = (v?: string | null) => (v ? String(v).slice(0, 10) : null);
