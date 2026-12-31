import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import { mediaType, SermonFiles } from "../src/feed/sermon-files.ts";
import { SECRET, setup, token } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>;
const jwt: Record<string, string> = {}, MB = 1024 * 1024;
const mp3 = (size: number) => Buffer.concat([Buffer.from("ID3"), randomBytes(size - 3)]), mp4 = (size: number) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), randomBytes(size - 12)]);
const piece = async (who: string, id: string, from: number, data: Buffer) => { const r = await t.fetch(`/sermon-files/${id}/pieces/${from}`, { method: "POST", headers: { Authorization: "Bearer " + jwt[who], "Content-Type": "application/octet-stream" }, body: new Uint8Array(data) }); return { status: r.status, body: (await r.json()) as any }; };
const begin = (who: string, bytes: number, kind = "AUDIO", id: string = randomUUID(), unit = t.units.a) => t.call("POST", `/units/${unit}/sermon-files`, jwt[who], { id, kind, bytes });
const upload = async (who: string, data: Buffer, kind = "AUDIO", unit = t.units.a) => { const id = randomUUID(); assert.equal((await begin(who, data.length, kind, id, unit)).status, 201); for (let at = 0; at < data.length; at += MB) assert.equal((await piece(who, id, at, data.subarray(at, at + MB))).status, 200); return id; };
const sermon = (o: object = {}) => ({ id: randomUUID(), title: "Invented hope", preacher: "Pastor Demo", preachedOn: "2026-11-01", scripture: "John 3:16", notes: "Notes", videoUrl: null, audioUrl: null, tellPeople: null, ...o });
const publish = async (who: string, o: object = {}, unit = t.units.a) => { const s = sermon(o), r = await t.call("POST", `/units/${unit}/sermons`, jwt[who], s); assert.equal(r.status, 201, JSON.stringify(r.body)); return s; };
const get = async (path: string, headers: Record<string, string> = {}) => { const r = await t.fetch(path, { headers }); return { status: r.status, headers: r.headers, data: Buffer.from(await r.arrayBuffer()) }; };

before(async () => {
  t = await setup();
  for (const [who, role, unit] of [["admin", "BRANCH_ADMIN", t.units.a], ["pastor", "BRANCH_PASTOR", t.units.a], ["member", "MEMBER", t.units.a], ["finance", "FINANCE_OFFICER", t.units.a], ["worker", "FOLLOW_UP_WORKER", t.units.a], ["adminB", "BRANCH_ADMIN", t.units.b], ["memberB", "MEMBER", t.units.b]] as const) { await t.grant("ca-" + who, unit, role); jwt[who] = await token("ca-" + who); }
});
after(() => t.close());

describe("uploading a sermon", () => {
  it("knows recordings by their content", () => {
    assert.equal(mediaType(mp3(20), "AUDIO"), "audio/mpeg"); assert.equal(mediaType(mp4(20), "VIDEO"), "video/mp4"); assert.equal(mediaType(mp4(20), "AUDIO"), "audio/mp4");
    assert.equal(mediaType(mp3(20), "VIDEO"), null); assert.equal(mediaType(Buffer.from("<html><script>alert(1)</script>"), "AUDIO"), null); assert.equal(mediaType(Buffer.from("MZ this is a program"), "VIDEO"), null);
  });
  it("arrives in pieces, goes on after a break, and plays back the same", async () => {
    const data = mp3(2 * MB + 500), id = randomUUID();
    assert.deepEqual((await begin("admin", data.length, "AUDIO", id)).body, { received: 0, piece: MB });
    await piece("admin", id, 0, data.subarray(0, MB));
    assert.deepEqual((await piece("admin", id, 0, data.subarray(0, MB))).body, { received: MB, done: false }, "a repeat changes nothing");
    assert.equal((await piece("admin", id, 2 * MB, data.subarray(2 * MB))).body.received, MB, "a gap is refused");
    assert.equal((await begin("admin", data.length, "AUDIO", id)).body.received, MB, "it can go on later");
    assert.equal((await t.call("POST", `/units/${t.units.a}/sermons`, jwt.admin, sermon({ audioFile: id }))).status, 400, "not finished");
    await piece("admin", id, MB, data.subarray(MB, 2 * MB)); assert.deepEqual((await piece("admin", id, 2 * MB, data.subarray(2 * MB))).body, { received: data.length, done: true });
    const s = await publish("admin", { audioFile: id }), play = (await t.call("GET", `/sermons/${s.id}/play`, jwt.member)).body;
    const all = await get(play.audio); assert.equal(all.status, 200); assert.ok(all.data.equals(data)); assert.equal(all.headers.get("content-type"), "audio/mpeg"); assert.match(all.headers.get("content-security-policy")!, /sandbox/);
    const part = await get(play.audio, { Range: "bytes=100-199" }); assert.equal(part.status, 206); assert.ok(part.data.equals(data.subarray(100, 200)));
  });
  it("is for leaders, in their own branch", async () => {
    for (const who of ["member", "finance", "worker"]) assert.equal((await begin(who, 100)).status, 403, who);
    assert.equal((await begin("adminB", 100)).status, 404);
    const id = randomUUID(); await begin("admin", 100, "AUDIO", id);
    for (const who of ["pastor", "adminB", "member"]) assert.equal((await piece(who, id, 0, mp3(100))).status, 404, who);
    const mine = await upload("adminB", mp3(100), "AUDIO", t.units.b);
    assert.equal((await t.call("POST", `/units/${t.units.a}/sermons`, jwt.admin, sermon({ audioFile: mine }))).status, 400, "someone else's file");
  });
  it("refuses what is too big, too long, or not a recording, and keeps nothing of it", async () => {
    assert.equal((await begin("admin", 101 * MB)).status, 400); assert.equal((await begin("admin", 501 * MB, "VIDEO")).status, 400);
    const id = randomUUID(); await begin("admin", 50, "AUDIO", id); assert.equal((await piece("admin", id, 0, mp3(60))).status, 400);
    const page = randomUUID(); await begin("admin", 30, "AUDIO", page); assert.equal((await piece("admin", page, 0, Buffer.from("<html>pretending to be a song>"))).status, 400);
    assert.ok(!(await readdir(t.media)).includes(page));
  });
  it("erases replaced and removed files, and uploads nobody used", async () => {
    const first = await upload("admin", mp3(100)), second = await upload("admin", mp3(200)), video = await upload("admin", mp4(100), "VIDEO"), s = await publish("admin", { audioFile: first, videoFile: video });
    const { id, tellPeople, ...body } = s, change = (version: number, o: object) => t.call("PATCH", "/sermons/" + id, jwt.admin, { version, ...body, ...o });
    const old = (await t.call("GET", `/sermons/${id}/play`, jwt.member)).body.audio;
    assert.equal((await change(1, { audioFile: second })).status, 200); assert.equal((await get(old)).status, 404);
    let left = await readdir(t.media); assert.ok(!left.includes(first) && left.includes(second) && left.includes(video));
    assert.equal((await change(2, { audioFile: undefined, videoFile: undefined, title: "New" })).status, 200); assert.ok((await t.call("GET", `/sermons/${id}/play`, jwt.member)).body.video);
    const link = (await t.call("GET", `/sermons/${id}/play`, jwt.member)).body.video;
    assert.equal((await t.call("POST", `/sermons/${id}/remove`, jwt.admin)).status, 200); assert.equal((await get(link)).status, 404); left = await readdir(t.media); assert.ok(!left.includes(second) && !left.includes(video));
    const unused = await upload("admin", mp3(100)); await t.owner.query("UPDATE sermon_files SET created_at = now() - interval '3 days' WHERE id = $1", [unused]); await new SermonFiles(t.pool, t.media, "").sweep(); assert.ok(!(await readdir(t.media)).includes(unused));
  });
});
describe("who may listen", () => {
  it("only the branch, unless the sermon is for everyone", async () => {
    const file = await upload("admin", mp3(100)), own = await publish("admin", { title: "Family matters", audioFile: file }), shared = await publish("admin", { title: "Shared grace", notes: "about patience", everyone: true, audioFile: await upload("admin", mp3(100)) });
    const find = async (q: string, who?: string) => { const r = await t.call("GET", (who ? "/sermons?q=" : "/public/sermons?q=") + encodeURIComponent(q), who && jwt[who]); return (who ? r.body.items : r.body).map((s: any) => s.id); };
    assert.deepEqual(await find("family"), []); assert.deepEqual(await find("family", "memberB"), []); assert.deepEqual(await find("family", "member"), [own.id]);
    assert.deepEqual(await find("PATIENCE grace"), [shared.id]); assert.deepEqual(await find("grace", "memberB"), [shared.id]); assert.deepEqual(await find("grace nothing"), []);
    assert.equal((await t.call("GET", `/public/sermons/${own.id}/play`)).status, 404); assert.equal((await t.call("GET", `/sermons/${own.id}/play`, jwt.memberB)).status, 404);
    const play = await t.call("GET", `/public/sermons/${shared.id}/play`); assert.equal((await get(play.body.audio)).status, 200);
    assert.equal((await t.call("GET", "/sermons?q=grace", jwt.memberB)).body.items[0].canEdit, false); assert.equal((await t.call("POST", `/sermons/${shared.id}/remove`, jwt.adminB)).status, 404);
    const { id, tellPeople, ...body } = shared; await t.call("PATCH", "/sermons/" + id, jwt.admin, { version: 1, ...body, everyone: false }); assert.deepEqual(await find("grace"), []);
  });
  it("needs an honest link that has not ended", async () => {
    const s = await publish("admin", { audioFile: await upload("admin", mp3(100)) }), link: string = (await t.call("GET", `/sermons/${s.id}/play`, jwt.member)).body.audio, [, , id, until, sign] = link.split("/");
    assert.equal((await get(`/sermon-media/${id}/${Number(until) + 100}/${sign}`)).status, 403); assert.equal((await get(`/sermon-media/${randomUUID()}/${until}/${sign}`)).status, 403); assert.equal((await get(`/sermon-media/${id}/${until}/x`)).status, 403);
    const { createHmac } = await import("node:crypto"), past = Math.floor(Date.now() / 1000) - 1; assert.equal((await get(`/sermon-media/${id}/${past}/${createHmac("sha256", SECRET).update(`cgmi-sermon:${id}:${past}`).digest("base64url")}`)).status, 403);
  });
});
