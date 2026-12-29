// Checks the copied ChurchApps databases for damage before they are encrypted. Runs inside the ChurchApps image, whose databases use functions that only ChurchApps has.
import { existsSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { registerLanguage } from "../shared-trial/language.mjs";

const data = "/work/b/data", churches = data + "/churches";
const files = [data + "/shared.sqlite", ...(existsSync(churches) ? readdirSync(churches).filter((f) => f.endsWith(".sqlite")).map((f) => churches + "/" + f) : [])];
let damaged = 0;
for (const file of files) {
  let result;
  try {
    const db = new DatabaseSync(file);
    registerLanguage(db);
    result = db.prepare("PRAGMA integrity_check").all().map((r) => r.integrity_check).join("; ");
    db.close();
  } catch (e) { result = e.message; }
  if (result !== "ok") { damaged++; console.error(`Damaged database ${file}: ${result.slice(0, 300)}`); }
}
console.log(`${files.length} ChurchApps databases checked, ${damaged} damaged.`);
process.exitCode = damaged ? 1 : 0;
