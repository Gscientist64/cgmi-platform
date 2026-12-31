import { createHmac, randomInt, scrypt, timingSafeEqual, randomBytes } from "node:crypto";

/** Mixed with a key kept outside the database: a stolen database alone does not let anyone try all 10,000 PINs. */
const slow = (secret: string, pin: string, salt: Buffer) => new Promise<Buffer>((resolve, reject) =>
  scrypt(createHmac("sha256", secret).update("cgmi-pin:" + pin).digest(), salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? reject(e) : resolve(k))));

export async function hashPin(secret: string, pin: string): Promise<string> {
  const salt = randomBytes(16);
  return salt.toString("hex") + ":" + (await slow(secret, pin, salt)).toString("hex");
}

/** Takes as long when there is nobody to compare with, so an answer's speed does not show whether a number is known. */
export async function pinMatches(secret: string, pin: string, stored: string | null): Promise<boolean> {
  const [salt, hash] = (stored ?? "00".repeat(16) + ":" + "00".repeat(32)).split(":").map((h) => Buffer.from(h, "hex"));
  return timingSafeEqual(await slow(secret, pin, salt!), hash!) && stored !== null;
}

/** The first PINs anyone would guess: 1111, 1234, 9876, 1212, 123123, and the end of the phone number. */
export function easyPin(pin: string, phone: string | null): boolean {
  const steps = [...pin].slice(1).map((d, i) => Number(d) - Number(pin[i]));
  const repeats = [1, 2, 3].some((n) => pin.length % n === 0 && n < pin.length && pin === pin.slice(0, n).repeat(pin.length / n));
  return repeats || steps.every((s) => s === 1) || steps.every((s) => s === -1) || !!phone?.endsWith(pin);
}

export function startingPin(digits: number, phone: string): string {
  for (;;) {
    const pin = Array.from({ length: digits }, () => randomInt(10)).join("");
    if (!easyPin(pin, phone)) return pin;
  }
}
