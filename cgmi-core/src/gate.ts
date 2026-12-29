import type { Request, Response } from "express";
import type pg from "pg";
import { HttpError, readLogin } from "./access.ts";

// The web server asks here before it passes any request on to ChurchApps. About 100 ChurchApps addresses answer people who
// are not signed in: sign-up, public web pages, giving forms and more. We use none of them, so everything is closed unless listed.
const OPEN = new Set(["login", "forgot", "verifyCode", "setPasswordGuid"].map((p) => "POST /membership/users/" + p));
const OPEN_READS = [
  /^\/membership\/users\/sso\/providers$/, // the sign-in page asks for this list; ours is empty
  /^\/membership\/settings\/public\/[\w-]{11}$/, // branch logo and colours
  /^\/content\/[\w-]{11}\/(membership|files|settings|gallery)\/[^?%]+\.[a-z0-9]+$/i, // pictures: a browser sends no login with them
  /^\/content\/files\/download\/[\w-]{11}$/ // private files: ChurchApps checks a signature that expires
];

export function gate(pool: pg.Pool, jwtSecret: string) {
  return async (req: Request, res: Response) => {
    const method = String(req.headers["x-forwarded-method"] ?? ""), uri = String(req.headers["x-forwarded-uri"] ?? "");
    const path = uri.split("?")[0]!;
    if (!method || !path.startsWith("/")) throw new HttpError(400, "The request could not be read.");
    if (/\.\.|\/\/|\\|%2f|%5c|%2e/i.test(path)) throw new HttpError(400, "The request could not be read.");
    if (OPEN.has(`${method} ${path}`) || (method === "GET" && OPEN_READS.some((r) => r.test(path)))) { res.sendStatus(204); return; }

    const login = await readLogin(req.headers.authorization, jwtSecret, "main");
    let plain: string;
    try { plain = decodeURIComponent(path).toLowerCase().replace(/\/+$/, ""); } catch { throw new HttpError(400, "The request could not be read."); }
    // ChurchApps shows campus names, service times, groups and funds to anyone who names a church, as for a public website. Here only to people in that branch.
    const church = /\/(?:public|church|churchid|gateways|configured)\/(?:[^/]+\/)*?([\w-]{11})(?:\/|$)/i.exec(path)?.[1];
    if (church && church !== login.churchId) throw new HttpError(403, "You are not allowed to do this.");
    // Accounts are made by inviting a person from their record, or on the server itself.
    if (plain === "/membership/users/register") throw new HttpError(404, "Not found.");
    // ChurchApps lets any signed-in person create a church. Here a church is a branch, so only HQ may.
    if (plain === "/membership/churches/add") {
      const { rowCount } = await pool.query("SELECT 1 FROM users u JOIN role_assignments ra ON ra.user_id = u.id WHERE u.churchapps_user_id = $1 AND NOT u.disabled AND ra.role = 'HQ_ADMIN' AND ra.revoked_at IS NULL", [login.id]);
      if (!rowCount) throw new HttpError(403, "Only HQ can add a branch.");
    }
    res.sendStatus(204);
  };
}
