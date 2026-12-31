import pg from "pg";
import { createApp } from "./app.ts";
import { jwtSecret, required } from "./config.ts";
import { startSender } from "./messages/sender.ts";
import { smsFromEnv } from "./messages/setup.ts";
import { startNoticeSender } from "./notices/sender.ts";
import { noticesFromEnv } from "./notices/setup.ts";

const pool = new pg.Pool({ connectionString: required("DATABASE_URL"), max: 10 });
pool.on("error", (e) => console.error("Database connection lost", e.message));
const sms = smsFromEnv(), notices = noticesFromEnv();
const port = Number(process.env.PORT || 4000);
const app = createApp({ pool, sms, notices, mailReady: !!process.env.MAIL_SYSTEM, jwtSecret: jwtSecret(), backupFile: process.env.BACKUP_STATUS_FILE, churchAppsUrl: required("CHURCHAPPS_API_URL").replace(/\/$/, ""), allowedOrigins: (process.env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean) });
const server = app.listen(port, process.env.HOST || "127.0.0.1", (e?: Error) => { if (e) throw e; console.log(`cgmi-core listening on port ${port}. SMS: ${sms.provider.name}${sms.testNumbers ? ", test numbers only" : ""}. WhatsApp: ${sms.whatsapp.provider.name}${sms.whatsapp.testNumbers ? ", test numbers only" : ""}. Email: ${notices.email.name}. Pop-ups: ${notices.push.name}${notices.android ? " and " + notices.android.name : ""}`); });
const stopSender = startSender(pool, sms), stopNotices = startNoticeSender(pool, notices);
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => server.close(() => void Promise.all([stopSender(), stopNotices()]).then(() => pool.end())));
