import { required } from "../config.ts";
import { normalPhone } from "../members/check.ts";
import { BulkSmsNigeria, type Channel, ConsoleProvider, type SmsSetup } from "./provider.ts";
import { ConsoleWhatsApp, WhatsAppCloud } from "./whatsapp.ts";

const whole = (name: string, fallback: number) => {
  const v = process.env[name] || String(fallback);
  if (!/^\d{1,9}$/.test(v)) throw new Error(`${name} must be a whole number of kobo.`);
  return Number(v);
};

/** Real sending needs MESSAGING_LIVE to be exactly "true". MESSAGING_CHANNELS then says which of sms, whatsapp, email and push are real; without it only SMS. */
export function isLive(channel: "sms" | "whatsapp" | "email" | "push"): boolean {
  const on = (process.env.MESSAGING_CHANNELS || "sms").split(",").map((c) => c.trim());
  if (on.some((c) => !["sms", "whatsapp", "email", "push"].includes(c))) throw new Error("MESSAGING_CHANNELS may hold sms, whatsapp, email and push, with commas.");
  return process.env.MESSAGING_LIVE === "true" && on.includes(channel);
}

const testList = (name: string) => {
  const list = required(name);
  return list === "ALL" ? null : new Set(list.split(",").map((x) => { const p = normalPhone(x.trim()); if (!p) throw new Error(name + " has a number that is not valid."); return p; }));
};
/** ₦84 a person: what a marketing message to Nigeria was reported to cost on 31/12/2026. Check Meta's rate card before going live. */
function whatsappFromEnv(): Channel {
  const common = { priceKobo: whole("WHATSAPP_PRICE_KOBO", 8400), dailyLimitKobo: whole("WHATSAPP_DAILY_LIMIT_KOBO", 5_000_000) };
  if (!isLive("whatsapp")) return { ...common, provider: new ConsoleWhatsApp(), testNumbers: null };
  const provider = new WhatsAppCloud({ token: required("WHATSAPP_ACCESS_TOKEN"), phoneNumberId: required("WHATSAPP_PHONE_NUMBER_ID"), template: required("WHATSAPP_TEMPLATE"), language: process.env.WHATSAPP_TEMPLATE_LANGUAGE || "en", url: required("WHATSAPP_API_URL") });
  return { ...common, provider, testNumbers: testList("WHATSAPP_TEST_NUMBERS") };
}

/** Nothing real is sent unless SMS is live. Even then someone must say who may receive it. */
export function smsFromEnv(): SmsSetup {
  const from = process.env.SMS_SENDER_ID || "CGMI", common = { from, priceKobo: whole("SMS_PRICE_KOBO", 649), dailyLimitKobo: whole("SMS_DAILY_LIMIT_KOBO", 1_000_000), now: () => new Date(), whatsapp: whatsappFromEnv() };
  if (!/^[A-Za-z0-9 ]{3,11}$/.test(from)) throw new Error("SMS_SENDER_ID must be 3 to 11 letters or numbers.");
  if (!isLive("sms")) return { ...common, provider: new ConsoleProvider(), testNumbers: null };
  return { ...common, provider: new BulkSmsNigeria(required("BULKSMS_API_TOKEN"), required("BULKSMS_API_URL"), process.env.BULKSMS_GATEWAY || undefined), testNumbers: testList("SMS_TEST_NUMBERS") };
}
