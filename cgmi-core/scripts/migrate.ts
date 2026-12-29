import { required } from "../src/config.ts";
import { ensureAppRole, migrate } from "../src/migrate.ts";

const ownerUrl = required("MIGRATION_DATABASE_URL");
await ensureAppRole(ownerUrl, required("DB_APP_PASSWORD"));
const applied = await migrate(ownerUrl);
console.log(applied.length ? "Applied " + applied.join(", ") : "Database is up to date");
