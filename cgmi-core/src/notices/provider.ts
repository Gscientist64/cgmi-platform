import { Refused, Unreachable } from "../messages/provider.ts";
import { type Device, encrypt, type PushKeys, signedHeader } from "./push.ts";

export { Refused, Unreachable };
/** The phone no longer wants our pop-ups, for example because the app was removed. */
export class Gone extends Error {}
export interface Note { title: string; body: string; link: string }
export interface EmailProvider { name: string; live: boolean; send(to: string, note: Note): Promise<void> }
export interface PushProvider { name: string; live: boolean; publicKey: string | null; send(to: Device, note: Note): Promise<void> }

/** Send nothing. Never log an address or the text. */
export class ConsoleEmail implements EmailProvider { name = "console"; live = false; async send() { console.log("Pretend email, nothing sent"); } }
export class ConsolePush implements PushProvider { name = "console"; live = false; publicKey = null; async send() { console.log("Pretend pop-up, nothing sent"); } }

const NEVER_LEFT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
export async function post(url: string, headers: Record<string, string>, body: string | Uint8Array<ArrayBuffer>): Promise<Response> {
  let r: Response;
  try { r = await fetch(url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000), headers, body }); } catch (e) {
    if (NEVER_LEFT.has((e as { cause?: { code?: string } }).cause?.code ?? "")) throw new Unreachable("Cannot be reached.");
    throw new Error("No clear answer");
  }
  await r.body?.cancel().catch(() => {}); // the answer could repeat an address, so it is never read
  if (r.status === 429) throw new Unreachable("Asked to slow down.");
  return r;
}

/** Brevo's transactional email, https://developers.brevo.com/reference/sendtransacemail. */
export class Brevo implements EmailProvider {
  name = "brevo"; live = true;
  #key: string; #from: string; #appUrl: string; #url: string;
  constructor(key: string, from: string, appUrl: string, url = "https://api.brevo.com/v3/smtp/email") { this.#key = key; this.#from = from; this.#appUrl = appUrl.replace(/\/$/, ""); this.#url = url; }
  async send(to: string, n: Note) {
    const textContent = `${n.body}\n\nOpen the app: ${this.#appUrl}/admin/${n.link}\n\nYou turned on these emails in the CGMI app. To stop them, open Notifications in the app and turn email off.`;
    const r = await post(this.#url, { "api-key": this.#key, "Content-Type": "application/json", Accept: "application/json" }, JSON.stringify({ sender: { name: "CGMI", email: this.#from }, to: [{ email: to }], subject: n.title, textContent }));
    if (r.status >= 400 && r.status < 500) throw new Refused("HTTP " + r.status);
    if (!r.ok) throw new Error("No clear answer");
  }
}

export class WebPush implements PushProvider {
  name = "webpush"; live = true; publicKey: string;
  #keys: PushKeys;
  constructor(keys: PushKeys) { this.#keys = keys; this.publicKey = keys.publicKey; }
  async send(to: Device, n: Note) {
    // Encrypted messages have a size limit of about 4 kB, and a pop-up shows only a line or two.
    const text = JSON.stringify({ title: n.title.slice(0, 120), body: n.body.slice(0, 200), link: n.link });
    const r = await post(to.endpoint, { Authorization: await signedHeader(this.#keys, to.endpoint), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "high" }, new Uint8Array(encrypt(text, to)));
    if (r.status === 404 || r.status === 410) throw new Gone("HTTP " + r.status);
    if (r.status >= 400 && r.status < 500) throw new Refused("HTTP " + r.status);
    if (!r.ok) throw new Error("No clear answer");
  }
}
export interface NoticeSetup { email: EmailProvider; push: PushProvider; /** Pop-ups in the Android app. Absent when Firebase is not set up. */ android?: PushProvider; /** Emails a day for the whole church. */ emailsPerDay: number }
