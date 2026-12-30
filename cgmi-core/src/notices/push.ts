import { createCipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { importJWK, SignJWT } from "jose";

export interface Device { endpoint: string; p256dh: string; auth: string }
/** Where browsers receive pop-ups. The phone tells us its address, so anything else is refused: our server must not be sent elsewhere. */
const SERVICES = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];
export function knownPushService(endpoint: string): boolean {
  try { const u = new URL(endpoint); return u.protocol === "https:" && !u.port && !u.username && !u.password && SERVICES.some((s) => s.test(u.hostname)); } catch { return false; }
}

const b64 = (s: string) => Buffer.from(s, "base64url");
/** Encrypts for one phone, so Google, Mozilla or Apple only pass on what they cannot read. RFC 8291 and RFC 8188, one record. */
export function encrypt(text: string, device: Pick<Device, "p256dh" | "auth">, salt = randomBytes(16), privateKey?: Buffer): Buffer {
  const own = createECDH("prime256v1");
  if (privateKey) own.setPrivateKey(privateKey); else own.generateKeys();
  const theirs = b64(device.p256dh), mine = own.getPublicKey(), shared = own.computeSecret(theirs);
  const secret = Buffer.from(hkdfSync("sha256", shared, b64(device.auth), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, mine]), 32));
  const key = Buffer.from(hkdfSync("sha256", secret, salt, "Content-Encoding: aes128gcm\0", 16)), nonce = Buffer.from(hkdfSync("sha256", secret, salt, "Content-Encoding: nonce\0", 12));
  const cipher = createCipheriv("aes-128-gcm", key, nonce), sealed = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const size = Buffer.alloc(4); size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, sealed]);
}

export interface PushKeys { publicKey: string; privateKey: string; subject: string }
export function newPushKeys(): { publicKey: string; privateKey: string } {
  const e = createECDH("prime256v1"); e.generateKeys();
  return { publicKey: e.getPublicKey("base64url"), privateKey: Buffer.concat([Buffer.alloc(32), e.getPrivateKey()]).subarray(-32).toString("base64url") };
}
/** Proves to the push service that the message comes from us. RFC 8292. */
export async function signedHeader(keys: PushKeys, endpoint: string): Promise<string> {
  const p = b64(keys.publicKey), key = await importJWK({ kty: "EC", crv: "P-256", x: p.subarray(1, 33).toString("base64url"), y: p.subarray(33, 65).toString("base64url"), d: keys.privateKey }, "ES256");
  const jwt = await new SignJWT({}).setProtectedHeader({ typ: "JWT", alg: "ES256" }).setAudience(new URL(endpoint).origin).setExpirationTime("12h").setSubject(keys.subject).sign(key);
  return `vapid t=${jwt}, k=${keys.publicKey}`;
}
