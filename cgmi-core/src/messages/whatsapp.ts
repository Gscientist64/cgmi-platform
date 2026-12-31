import { type Delivery, type MessageProvider, NEVER_LEFT, type Outgoing, Refused, Unreachable } from "./provider.ts";

/**
 * WhatsApp allows a church to start a conversation only with wording that Meta approved beforehand. This is ours; submit it word for word as WHATSAPP_TEMPLATE.
 * {{1}} first name, {{2}} branch, {{3}} the message, {{4}} the number to call.
 */
export const TEMPLATE = "Hello {{1}}, this is a message from {{2}}: {{3}} To stop these messages, call {{4}}.";
/** WhatsApp refuses line breaks, tabs and long gaps inside the parts we fill in, and empty parts. */
export const flat = (s: string) => s.replace(/\s+/g, " ").trim();
export const fields = (body: string, firstName: string, branch: string, contact: string) => [flat(firstName) || "friend", flat(branch), flat(body.replaceAll("{first_name}", () => firstName)), contact];
export const fill = (values: string[]) => TEMPLATE.replace(/\{\{(\d)\}\}/g, (_, n) => values[Number(n) - 1]!);

/** Sends nothing. Never logs a phone number or the text. */
export class ConsoleWhatsApp implements MessageProvider {
  name = "console-whatsapp"; live = false; #n = 0;
  async send(m: Outgoing) { this.#n++; console.log(`Pretend WhatsApp ${this.#n}: ${m.body.length} characters, nothing sent`); return { id: "pretend-" + this.#n, costKobo: 0 }; }
  async status(): Promise<Delivery> { return "DELIVERED"; }
}

/** Meta's official Cloud API, https://developers.facebook.com/docs/whatsapp/cloud-api. Never WhatsApp Web automation: it risks the church's number being banned. */
export class WhatsAppCloud implements MessageProvider {
  name = "whatsapp"; live = true;
  #token: string; #url: string; #template: string; #language: string;
  constructor(o: { token: string; phoneNumberId: string; template: string; language: string; url: string }) { this.#token = o.token; this.#template = o.template; this.#language = o.language; this.#url = `${o.url.replace(/\/$/, "")}/${o.phoneNumberId}/messages`; }
  async send(m: Outgoing) {
    let r: Response;
    try {
      r = await fetch(this.#url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000), headers: { Authorization: "Bearer " + this.#token, "Content-Type": "application/json" }, body: JSON.stringify({
        messaging_product: "whatsapp", to: m.to.replace("+", ""), type: "template",
        template: { name: this.#template, language: { code: this.#language }, components: [{ type: "body", parameters: (m.fields ?? []).map((text) => ({ type: "text", text })) }] }
      }) });
    } catch (e) {
      if (NEVER_LEFT.has((e as { cause?: { code?: string } }).cause?.code ?? "")) throw new Unreachable("WhatsApp cannot be reached.");
      throw new Error("No clear answer from WhatsApp");
    }
    const json = (await r.json().catch(() => null)) as { messages?: { id?: string }[]; error?: { code?: number } } | null;
    if (r.status === 429 || [130429, 131056].includes(json?.error?.code ?? 0)) throw new Unreachable("WhatsApp asked us to slow down.");
    // Only the code is kept. WhatsApp's own words could repeat a phone number.
    if (r.status >= 400 && r.status < 500 && r.status !== 408) throw new Refused("WA-" + (json?.error?.code ?? r.status));
    const id = json?.messages?.[0]?.id;
    if (!r.ok || typeof id !== "string") throw new Error("No clear answer from WhatsApp");
    return { id, costKobo: null };
  }
  /** Meta reports deliveries only by calling us back, which needs a real server. Until then "sent" is all we know. */
  async status(): Promise<Delivery> { return "WAITING"; }
}
