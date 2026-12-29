import { readFileSync } from "node:fs";

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing setting ${name}. See .env.example.`);
  return value;
}

/** The signing secret itself, or a file that holds it: on the server ChurchApps makes its own key file and we read the same one. */
export function jwtSecret(): string {
  const file = process.env.CHURCHAPPS_JWT_SECRET_FILE;
  const value = file ? readFileSync(file, "utf8").trim() : required("CHURCHAPPS_JWT_SECRET");
  if (value.length < 32) throw new Error("The ChurchApps signing secret is missing or too short.");
  return value;
}
