// Each test file gets its own empty database on the local PostgreSQL, removed afterwards. Run npm run migrate once first. Invented data only.
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SignJWT } from "jose";
import pg from "pg";
import { createApp } from "../src/app.ts";
import { required } from "../src/config.ts";
import { ConsoleProvider, type SmsSetup } from "../src/messages/provider.ts";
import { ConsoleWhatsApp } from "../src/messages/whatsapp.ts";
import { migrate } from "../src/migrate.ts";
import { ConsoleEmail, ConsolePush, type NoticeSetup } from "../src/notices/provider.ts";

export const SECRET = "test-secret-that-is-long-enough-0123456789";
export const key = new TextEncoder().encode(SECRET);
export const token = (id: string, claims: object = {}, exp: string | number = "1h", signWith = key) =>
  new SignJWT({ id, tokenType: "session", ...claims }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(exp).sign(signWith);

/** Noon in Lagos today, so tests pass at any hour. */
export const noon = () => new Date(new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date()) + "T12:00:00+01:00");
export const testSms = (o: Partial<SmsSetup> = {}): SmsSetup => ({ provider: new ConsoleProvider(), from: "CGMI", priceKobo: 649, dailyLimitKobo: 1_000_000, testNumbers: null, now: noon, whatsapp: { provider: new ConsoleWhatsApp(), priceKobo: 8400, dailyLimitKobo: 5_000_000, testNumbers: null }, ...o });

export async function setup(churchAppsUrl = "http://127.0.0.1:9", sms = testSms(), backupFile?: string, notices: NoticeSetup = { email: new ConsoleEmail(), push: new ConsolePush(), emailsPerDay: 300 }) {
  const ownerUrl = required("MIGRATION_DATABASE_URL"), name = "cgmi_test_" + randomBytes(5).toString("hex");
  const admin = new pg.Client({ connectionString: ownerUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const at = (url: string) => { const u = new URL(url); u.pathname = "/" + name; return u.href; };
  await migrate(at(ownerUrl));
  const owner = new pg.Pool({ connectionString: at(ownerUrl), max: 2 });
  const pool = new pg.Pool({ connectionString: at(required("DATABASE_URL")), max: 5 });
  const media = await mkdtemp(join(tmpdir(), "cgmi-media-"));
  const server = createApp({ pool, jwtSecret: SECRET, mediaFolder: media, churchAppsUrl, sms, notices, backupFile, allowedOrigins: ["http://admin.test"] }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const call = async (method: string, path: string, jwt?: string, body?: unknown, origin?: string) => {
    const r = await fetch(base + path, { method, headers: { ...(origin ? { Origin: origin } : {}), ...(jwt ? { Authorization: "Bearer " + jwt } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, headers: r.headers, body: (await r.json().catch(() => null)) as any };
  };

  const hq = (await owner.query("INSERT INTO units (level, name) VALUES ('HQ','HQ') RETURNING id")).rows[0].id as string;
  await owner.query("WITH u AS (INSERT INTO users (churchapps_user_id, display_name) VALUES ('ca-hq','Invented HQ') RETURNING id) INSERT INTO role_assignments (user_id, unit_id, role) SELECT id, $1, 'HQ_ADMIN' FROM u", [hq]);
  const hqToken = await token("ca-hq");
  const must = async (path: string, body: unknown) => { const r = await call("POST", path, hqToken, body); if (r.status !== 201) throw new Error(path + " " + JSON.stringify(r)); return r.body; };
  const unit = async (parentId: string, level: string, n: string): Promise<string> => (await must("/units", { parentId, level, name: n })).id;
  const grant = async (id: string, unitId: string, role: string): Promise<string> => (await must("/role-assignments", { churchappsUserId: id, displayName: "Invented " + id, unitId, role })).id;

  const nigeria = await unit(hq, "NATIONAL", "Nigeria"), south = await unit(nigeria, "REGION", "South"), north = await unit(nigeria, "REGION", "North");
  const [a, b, c] = [await unit(south, "BRANCH", "Branch A"), await unit(south, "BRANCH", "Branch B"), await unit(north, "BRANCH", "Branch C")];
  const close = async () => {
    await new Promise((r) => server.close(r));
    await pool.end(); await owner.end();
    // The pools report closed slightly before PostgreSQL sees it. Dropping too early would cut a live connection.
    for (let i = 0; i < 100 && (await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname = $1", [name])).rowCount; i++) await new Promise((r) => setTimeout(r, 50));
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
    await rm(media, { recursive: true, force: true });
  };
  return { media, call, fetch: (path: string, init?: RequestInit) => fetch(base + path, init), owner, pool, hqToken, unit, grant, units: { hq, nigeria, south, north, a, b, c }, close };
}
