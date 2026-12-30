import { required } from "../config.ts";
import { normalPhone } from "../members/check.ts";
import { BulkSmsNigeria, ConsoleProvider, type SmsSetup } from "./provider.ts";

const whole = (name: string, fallback: number) => {
  const v = process.env[name] || String(fallback);
  if (!/^\d{1,9}$/.test(v)) throw new Error(`${name} must be a whole number of kobo.`);
  return Number(v);
};

/** Real sending needs MESSAGING_LIVE to be exactly "true". MESSAGING_CHANNELS then says which of sms, email and push are real; without it only SMS. */
export function isLive(channel: "sms" | "email" | "push"): boolean {
  const on = (process.env.MESSAGING_CHANNELS || "sms").split(",").map((c) => c.trim());
  if (on.some((c) => !["sms", "email", "push"].includes(c))) throw new Error("MESSAGING_CHANNELS may hold sms, email and push, with commas.");
  return process.env.MESSAGING_LIVE === "true" && on.includes(channel);
}

/** Nothing real is sent unless SMS is live. Even then someone must say who may receive it. */
export function smsFromEnv(): SmsSetup {
  const from = process.env.SMS_SENDER_ID || "CGMI", common = { from, priceKobo: whole("SMS_PRICE_KOBO", 649), dailyLimitKobo: whole("SMS_DAILY_LIMIT_KOBO", 1_000_000), now: () => new Date() };
  if (!/^[A-Za-z0-9 ]{3,11}$/.test(from)) throw new Error("SMS_SENDER_ID must be 3 to 11 letters or numbers.");
  if (!isLive("sms")) return { ...common, provider: new ConsoleProvider(), testNumbers: null };
  const list = required("SMS_TEST_NUMBERS");
  const testNumbers = list === "ALL" ? null : new Set(list.split(",").map((x) => { const p = normalPhone(x.trim()); if (!p) throw new Error("SMS_TEST_NUMBERS has a number that is not valid."); return p; }));
  return { ...common, provider: new BulkSmsNigeria(required("BULKSMS_API_TOKEN"), required("BULKSMS_API_URL"), process.env.BULKSMS_GATEWAY || undefined), testNumbers };
}
