import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { setup, token } from "./helpers.ts";

const CHURCH = "AbCdEf12345";
let t: Awaited<ReturnType<typeof setup>>, dir: string, file: string, healthy = true;
const churchApps = createServer((_req, res) => { res.statusCode = healthy ? 200 : 500; res.end(); });
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "cgmi-gate-")); file = join(dir, "last-success");
  await new Promise<void>((r) => churchApps.listen(0, "127.0.0.1", r));
  t = await setup(`http://127.0.0.1:${(churchApps.address() as AddressInfo).port}`, undefined, file);
  await t.grant("pastor-a", t.units.a, "BRANCH_PASTOR");
});
after(async () => { await t.close(); churchApps.close(); await rm(dir, { recursive: true }); });
const ask = async (method: string, uri: string, jwt?: string) =>
  (await t.fetch("/gate", { headers: { "X-Forwarded-Method": method, "X-Forwarded-Uri": uri, ...(jwt ? { Authorization: "Bearer " + jwt } : {}) } })).status;

describe("the gate in front of ChurchApps", () => {
  it("lets people reach sign-in, and pictures, without a login", async () => {
    for (const [m, u] of [["POST", "/membership/users/login"], ["POST", "/membership/users/forgot"], ["POST", "/membership/users/verifyCode"], ["POST", "/membership/users/setPasswordGuid"],
      ["GET", "/membership/users/sso/providers"], ["GET", `/membership/settings/public/${CHURCH}`], ["GET", `/content/${CHURCH}/membership/people/XyZ12345678.png?dt=1`], ["GET", `/content/files/download/${CHURCH}?exp=1&sig=x`]]) assert.equal(await ask(m!, u!), 204, u);
  });
  it("closes everything else to strangers", async () => {
    for (const [m, u] of [["POST", "/membership/users/register"], ["POST", "/membership/users/checkEmail"], ["POST", "/membership/users/loadOrCreate"], ["POST", "/membership/churches/add"], ["POST", "/membership/people/guest-register"],
      ["GET", "/membership/churches/search?name=a"], ["GET", `/membership/groups/public/${CHURCH}/list`], ["GET", `/content/events/public/${CHURCH}/x`], ["POST", "/membership/oauth/register"], ["GET", "/membership/people"], ["GET", "/"], ["GET", "/modules"],
      ["GET", "/membership/users/login"], ["DELETE", `/content/${CHURCH}/membership/people/a.png`], ["GET", `/content/${CHURCH}/person/secret.pdf`], ["GET", "/membership/people?x=/membership/users/login"]]) assert.equal(await ask(m!, u!), 401, `${m} ${u}`);
  });
  it("refuses addresses written to confuse it", async () => {
    for (const u of ["/membership/users/login/../../people", "/membership//users/login", "/content/" + CHURCH + "/membership/%2e%2e/%2e%2e/x.png", "/membership/users%2flogin", "/membership\\users", "", "membership"]) assert.equal(await ask("POST", u, t.hqToken), 400, u);
  });
  it("refuses forged and expired logins, and tokens that are not logins", async () => {
    const other = new TextEncoder().encode("another-secret-another-secret-123456");
    for (const jwt of [await token("ca-hq", {}, "1h", other), await token("ca-hq", {}, Math.floor(Date.now() / 1000) - 60), await token("ca-hq", { tokenType: "oauth" }), "cak_key"]) assert.equal(await ask("GET", "/membership/people", jwt), 401);
  });
  it("accepts the main sign-in for ChurchApps only, and never a half-finished two-step sign-in", async () => {
    const main = await token("pastor-a", { tokenType: undefined, email: "a@invented.example" });
    assert.equal(await ask("POST", "/membership/churches/select", main), 204);
    assert.equal((await t.call("GET", "/units", main)).status, 401);
    for (const claims of [{ purpose: "mfa" }, { purpose: "mfa", email: "a@invented.example" }, { purpose: "public-site", churchId: CHURCH }, { permissions: ["x"], email: "a@invented.example" }]) assert.equal(await ask("POST", "/membership/churches/select", await token("pastor-a", { tokenType: undefined, ...claims })), 401);
  });
  it("shows a branch's public pages only to people signed in to that branch", async () => {
    const own = await token("pastor-a", { churchId: CHURCH }), other = await token("pastor-a", { churchId: "ZzCdEf12345" }), main = await token("pastor-a", { tokenType: undefined, email: "a@invented.example" });
    for (const u of [`/attendance/servicetimes/public/${CHURCH}`, `/giving/funds/churchId/${CHURCH}`, `/Giving/Funds/CHURCHID/${CHURCH}/`, `/membership/groupmembers/public/leaders/${CHURCH}/AbCdEf99999`, `/content/globalStyles/church/${CHURCH}`, `/content/links/church/${CHURCH}/filtered`, `/giving/donate/gateways/${CHURCH}`])
      assert.deepEqual([await ask("GET", u, own), await ask("GET", u, other), await ask("GET", u, main)], [204, 403, 403], u);
  });
  it("lets signed-in people through, but nobody signs up from outside, however it is spelled", async () => {
    assert.equal(await ask("GET", "/membership/people", await token("pastor-a")), 204);
    for (const u of ["/membership/users/register", "/Membership/Users/REGISTER/", "/membership/users/%72egister"]) assert.equal(await ask("POST", u, t.hqToken), 404, u);
  });
  it("only HQ can create a church", async () => {
    assert.equal(await ask("POST", "/membership/churches/add", t.hqToken), 204);
    for (const who of ["pastor-a", "stranger"]) for (const u of ["/membership/churches/add", "/membership/churches/ADD/"]) assert.equal(await ask("POST", u, await token(who)), 403, who);
  });
});

describe("the status page", () => {
  const status = async () => { const r = await t.call("GET", "/status"); return [r.status, r.body.backup, r.body.churchApps]; };
  const ago = (hours: number) => writeFile(file, new Date(Date.now() - hours * 3_600_000).toISOString() + "\n");
  it("reports a backup that is missing, late or unreadable", async () => {
    assert.deepEqual(await status(), [503, false, true]);
    await ago(25); assert.deepEqual(await status(), [200, true, true]);
    await ago(27); assert.deepEqual(await status(), [503, false, true]);
    await writeFile(file, "nonsense"); assert.deepEqual(await status(), [503, false, true]);
  });
  it("reports ChurchApps being down", async () => { await ago(1); healthy = false; assert.deepEqual(await status(), [503, true, false]); healthy = true; });
});
