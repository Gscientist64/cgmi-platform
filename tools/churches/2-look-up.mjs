import { readFileSync, writeFileSync } from "node:fs";
const ov = JSON.parse(readFileSync("ov/overture.json")).rows.map((r) => ({ id: "o" + r.id, name: r.name, conf: +r.confidence, street: r.street, city: r.city, lat: +r.lat, lon: +r.lon }));
const osm = JSON.parse(readFileSync("openstreetmap.json")).elements.map((x) => { const c = x.center || x; return { id: "m" + x.type[0] + x.id, name: x.tags.name, conf: 1, street: x.tags["addr:street"] ?? null, city: x.tags["addr:city"] ?? null, lat: c.lat, lon: c.lon }; }).filter((x) => x.lon > 2 && x.lon < 15);
const no = /christ apostolic|grace of god|bethel bible|christian church of god|tlcgmi|\bcyf\b/i;
const all = [...ov, ...osm].filter((x) => !no.test(x.name)); console.log("dropped", [...ov, ...osm].filter((x) => no.test(x.name)).map((x) => x.name).join("; "));
let n = 0; const seen = {};
for (const x of all) { const k = x.lat.toFixed(4) + "," + x.lon.toFixed(4); if (!seen[k]) { const t = Date.now(); const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&accept-language=en&lat=${x.lat}&lon=${x.lon}`, { headers: { "User-Agent": "church-finder-research/1.0" } }); if (!r.ok) { console.log("stopped", r.status); break; } seen[k] = (await r.json()).address ?? {}; n++; await new Promise((f) => setTimeout(f, Math.max(0, 1100 - (Date.now() - t)))); } x.at = seen[k]; }
writeFileSync("all.json", JSON.stringify(all)); console.log(all.length, "places", n, "lookups");
