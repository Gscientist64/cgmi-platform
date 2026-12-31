import { required } from "../config.ts";
import { isLive } from "../messages/setup.ts";
import { Firebase, firebaseAccount } from "./firebase.ts";
import { Brevo, ConsoleEmail, ConsolePush, type NoticeSetup, WebPush } from "./provider.ts";

/** Like SMS: nothing real leaves unless MESSAGING_LIVE is exactly "true" and MESSAGING_CHANNELS names the channel. */
export function noticesFromEnv(): NoticeSetup {
  const perDay = process.env.EMAIL_DAILY_LIMIT || "300"; // Brevo's free plan
  if (!/^\d{1,6}$/.test(perDay)) throw new Error("EMAIL_DAILY_LIMIT must be a whole number.");
  const email = isLive("email") ? new Brevo(required("BREVO_API_KEY"), required("EMAIL_FROM"), required("PUBLIC_URL")) : new ConsoleEmail();
  const push = isLive("push") ? new WebPush({ publicKey: required("VAPID_PUBLIC_KEY"), privateKey: required("VAPID_PRIVATE_KEY"), subject: required("VAPID_SUBJECT") }) : new ConsolePush();
  const android = isLive("push") && process.env.FIREBASE_KEY ? new Firebase(firebaseAccount(process.env.FIREBASE_KEY)) : undefined;
  return { email, push, android, emailsPerDay: Number(perDay) };
}
