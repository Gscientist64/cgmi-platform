import { readFileSync } from "node:fs";
import { z } from "zod";

/** Real CGMI churches found in open public map data, made by tools/churches. The church has not confirmed them. "good" and "rough" say how far to trust the position; null means there is none worth showing. */
const church = z.object({ name: z.string().min(1), address: z.string(), city: z.string().min(1), state: z.string().min(1), position: z.enum(["good", "rough"]).nullable(), latitude: z.number().nullable(), longitude: z.number().nullable() });
export type Church = z.infer<typeof church>;
export const churches: Church[] = z.array(church).parse(JSON.parse(readFileSync(new URL("./churches.json", import.meta.url), "utf8")));

interface Spot { latitude: number | null; longitude: number | null }
/** Within about 150 metres. Close enough at Nigeria's latitudes without real map maths. */
const samePlace = (a: Spot, b: Spot) => a.latitude !== null && b.latitude !== null && Math.hypot(a.latitude - b.latitude, a.longitude! - b.longitude!) * 111000 < 150;
/** Leaves out a church once its own branch has listed itself at that place: the branch's details are better. */
export const unlisted = (listed: Spot[]) => churches.filter((c) => !listed.some((b) => samePlace(b, c)));
