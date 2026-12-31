import { importPKCS8, SignJWT } from "jose";
import { z } from "zod";
import { Gone, type Note, post, type PushProvider, Refused, Unreachable } from "./provider.ts";

const account = z.object({ type: z.literal("service_account"), project_id: z.string().regex(/^[a-z0-9-]+$/), client_email: z.email(), private_key: z.string().startsWith("-----BEGIN PRIVATE KEY-----") });
export type FirebaseAccount = z.infer<typeof account>;
/** FIREBASE_KEY is the key file from Firebase in base64, so that it fits on one line. The error never repeats what was in it. */
export function firebaseAccount(base64: string): FirebaseAccount {
  try { return account.parse(JSON.parse(Buffer.from(base64, "base64").toString("utf8"))); } catch { throw new Error("FIREBASE_KEY is not a Firebase key file in base64. See .env.example."); }
}
/** What Firebase calls a phone. Anything else is refused before it is stored. */
export const PHONE_TOKEN = /^[\w:-]{30,1000}$/;

/** Pop-ups in the Android app, through Firebase Cloud Messaging's HTTP v1 API. Unlike Web Push, Google can read these. */
export class Firebase implements PushProvider {
  name = "firebase"; live = true; publicKey = null;
  #account: FirebaseAccount; #urls: { login: string; send: string }; #pass: { value: string; until: number } | null = null;
  constructor(a: FirebaseAccount, urls = { login: "https://oauth2.googleapis.com/token", send: "https://fcm.googleapis.com" }) { this.#account = a; this.#urls = urls; }

  /** Google's pass lasts an hour. Failing here means no notice has left yet, so it can wait and be tried again. */
  async #login(): Promise<string> {
    if (this.#pass && this.#pass.until > Date.now()) return this.#pass.value;
    const key = await importPKCS8(this.#account.private_key, "RS256");
    const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/firebase.messaging" }).setProtectedHeader({ alg: "RS256", typ: "JWT" }).setIssuer(this.#account.client_email).setAudience("https://oauth2.googleapis.com/token").setIssuedAt().setExpirationTime("30m").sign(key);
    const json = await fetch(this.#urls.login, { method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000), body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }) })
      .then(async (r) => (r.ok ? ((await r.json()) as { access_token?: unknown; expires_in?: unknown }) : null)).catch(() => null);
    if (typeof json?.access_token !== "string") throw new Unreachable("Firebase did not let us in.");
    this.#pass = { value: json.access_token, until: Date.now() + (Number(json.expires_in) || 0) * 1000 - 300_000 };
    return json.access_token;
  }

  async send(to: { endpoint: string }, n: Note) {
    const pass = await this.#login();
    const message = { token: to.endpoint, notification: { title: n.title.slice(0, 120), body: n.body.slice(0, 200) }, data: { link: n.link }, android: { priority: "HIGH", ttl: "86400s", notification: { channel_id: "church" } } };
    const r = await post(`${this.#urls.send}/v1/projects/${this.#account.project_id}/messages:send`, { Authorization: "Bearer " + pass, "Content-Type": "application/json" }, JSON.stringify({ message }));
    if (r.status === 401) this.#pass = null;
    if (r.status === 404) throw new Gone("HTTP 404"); // the app was removed from the phone
    if (r.status >= 400 && r.status < 500) throw new Refused("HTTP " + r.status);
    if (!r.ok) throw new Error("No clear answer");
  }
}
