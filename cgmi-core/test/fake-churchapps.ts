// A small in-memory stand-in for the ChurchApps routes we use. It can be told to break, to test retries.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { decodeJwt } from "jose";

interface P { id: string; name: { first: string; last: string; display?: string }; householdId: string; householdRole?: string; importKey?: string; birthDate?: string; membershipStatus?: string; smsOptedOut?: boolean; contactInfo?: { mobilePhone?: string } }
export async function fakeChurchApps() {
  const churches = new Map<string, { people: P[]; batches: Map<string, string[]>; groups: { id: string; name: string; members: string[] }[] }>();
  const church = (id: string) => { if (!churches.has(id)) churches.set(id, { people: [], batches: new Map(), groups: [] }); return churches.get(id)!; };
  const state = { failAfterSaves: Infinity, loseAnswer: false, delayMs: 0, saves: 0 };
  let n = 0;
  const server = createServer(async (req, res) => {
    let text = ""; for await (const c of req) text += c;
    const send = (status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body)); };
    const claims = decodeJwt((req.headers.authorization ?? "").slice(7)) as { churchId: string; noPeople?: boolean };
    if (claims.noPeople) return send(401, {});
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
    const c = church(claims.churchId), url = req.url!, body = text ? JSON.parse(text) : null, batch = req.headers["x-batch-id"] as string | undefined;
    if (req.method === "GET" && url === "/membership/people") return send(200, c.people);
    if (req.method === "GET" && url === "/membership/groups") return send(200, c.groups);
    if (req.method === "GET" && url.startsWith("/membership/groupmembers?")) return send(200, (c.groups.find((g) => url.endsWith("=" + g.id))?.members ?? []).map((personId) => ({ personId })));
    if (req.method === "GET") return send(200, c.people.find((p) => url.endsWith("/" + p.id)) ?? {});
    if (url === "/membership/batches") { const id = "batch" + ++n; c.batches.set(id, []); return send(200, { id }); }
    if (url.endsWith("/complete")) return send(200, {});
    if (url.endsWith("/undo")) { const ids = c.batches.get(url.split("/")[3]!)!; c.people = c.people.filter((p) => !ids.includes(p.id)); return send(200, { status: "undone" }); }
    if (url === "/membership/households") return send(200, body.map((h: object) => ({ ...h, id: "house" + ++n })));
    if (url === "/membership/people") {
      if (state.saves >= state.failAfterSaves) {
        if (state.loseAnswer) for (const p of body) { const id = "person" + ++n; c.people.push({ ...p, id }); c.batches.get(batch!)!.push(id); }
        return send(500, {});
      }
      state.saves++;
      const saved = body.map((p: P) => ({ ...p, id: "person" + ++n }));
      c.people.push(...saved); if (batch) c.batches.get(batch)!.push(...saved.map((p: P) => p.id));
      return send(200, saved);
    }
    send(404, {});
  }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, church, state, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}
