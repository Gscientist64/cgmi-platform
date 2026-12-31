export interface Outgoing { from: string; to: string; body: string; unicode: boolean; /** WhatsApp: what fills the approved wording. */ fields?: string[] }
export type Delivery = "DELIVERED" | "FAILED" | "WAITING";
/** All sending goes through this, so a provider can be swapped. Any other error than the two below means it may have gone. */
export interface MessageProvider {
  name: string;
  /** False for a pretend sender. */
  live: boolean;
  send(m: Outgoing): Promise<{ id: string; costKobo: number | null }>;
  status(id: string): Promise<Delivery>;
}
/** The provider said no. Nothing went and nothing was charged. */
export class Refused extends Error {}
/** The provider could not be reached at all. Nothing went, so it is safe to try later. */
export class Unreachable extends Error {}

/** Sends nothing. Never logs a phone number or the text. */
export class ConsoleProvider implements MessageProvider {
  name = "console";
  live = false;
  #n = 0;
  async send(m: Outgoing) { this.#n++; console.log(`Pretend SMS ${this.#n}: ${m.body.length} characters, nothing sent`); return { id: "pretend-" + this.#n, costKobo: 0 }; }
  async status(): Promise<Delivery> { return "DELIVERED"; }
}

export const NEVER_LEFT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

/** BulkSMSNigeria API v2, from its public page https://www.bulksmsnigeria.com/api, read 29/12/2026. One person per call, so each has their own status. */
export class BulkSmsNigeria implements MessageProvider {
  name = "bulksmsnigeria";
  live = true;
  #token: string; #url: string; #gateway: string | undefined;
  constructor(token: string, url: string, gateway?: string) { this.#token = token; this.#url = url.replace(/\/$/, ""); this.#gateway = gateway; }

  async #call(path: string, body?: object) {
    let r: Response;
    try {
      r = await fetch(this.#url + path, { method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(30_000), body: body && JSON.stringify(body), headers: { Authorization: "Bearer " + this.#token, "Content-Type": "application/json", Accept: "application/json" } });
    } catch (e) {
      if (NEVER_LEFT.has((e as { cause?: { code?: string } }).cause?.code ?? "")) throw new Unreachable("The SMS provider cannot be reached.");
      throw new Error("No clear answer from the SMS provider");
    }
    const json = (await r.json().catch(() => null)) as { status?: string; code?: string; data?: Record<string, any> } | null;
    // Only the code is kept. The provider's own words could repeat a phone number.
    if (r.status === 429) throw new Unreachable("The SMS provider asked us to slow down.");
    if (r.status >= 400 && r.status < 500 && r.status !== 408) throw new Refused(/^BSNG-\d+$/.test(json?.code ?? "") ? json!.code! : "HTTP " + r.status);
    if (!r.ok || json?.status !== "success" || !json.data) throw new Error("No clear answer from the SMS provider");
    return json.data;
  }
  async send(m: Outgoing) {
    const d = await this.#call("/sms", { from: m.from, to: m.to.replace("+", ""), body: m.body, unicode: m.unicode, ...(this.#gateway ? { gateway: this.#gateway } : {}) });
    if (typeof d.message_id !== "string") throw new Error("No clear answer from the SMS provider");
    return { id: d.message_id, costKobo: typeof d.cost === "number" && d.currency === "NGN" ? Math.round(d.cost * 100) : null };
  }
  async status(id: string): Promise<Delivery> {
    const d = await this.#call("/delivery-reports?message_id=" + encodeURIComponent(id)), s = String(d.reports?.[0]?.delivery_status ?? "").toLowerCase();
    return ["delivrd", "delivered", "success"].includes(s) ? "DELIVERED" : ["undeliv", "expired", "rejectd", "failed"].includes(s) ? "FAILED" : "WAITING";
  }
}

/** What SMS and WhatsApp share. */
export interface Channel {
  provider: MessageProvider; priceKobo: number; dailyLimitKobo: number;
  /** When set, every other number is blocked. Null means anyone. */
  testNumbers: Set<string> | null;
}
export interface SmsSetup {
  provider: MessageProvider; from: string; priceKobo: number; dailyLimitKobo: number;
  /** When set, every other number is blocked. Null means anyone. */
  testNumbers: Set<string> | null;
  now: () => Date;
  whatsapp: Channel;
}
