const BASIC = new Set("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà");
const DOUBLE = new Set("^{}\\[~]|€");

/** Phones insert curly quotes and long dashes, which would cut an SMS from 160 characters to 70 for nothing. */
export const tidy = (s: string) => s.normalize("NFC").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/…/g, "...").replace(/\u00a0/g, " ").replace(/\r\n?/g, "\n").trim();

/** How many SMS a text is charged as. Letters outside the basic set, such as ọ and ẹ, make every part shorter. */
export function countParts(text: string): { parts: number; unicode: boolean } {
  const chars = [...text], unicode = chars.some((c) => !BASIC.has(c) && !DOUBLE.has(c));
  const size = (c: string) => (unicode ? c.length : DOUBLE.has(c) ? 2 : 1), total = chars.reduce((n, c) => n + size(c), 0);
  if (total <= (unicode ? 70 : 160)) return { parts: 1, unicode };
  const room = unicode ? 67 : 153;
  let parts = 1, used = 0;
  for (const c of chars) { if (used + size(c) > room) { parts++; used = 0; } used += size(c); } // a double character is never split
  return { parts, unicode };
}

const local = (phone: string) => phone.replace(/^\+234/, "0");
export const render = (body: string, firstName: string, contactPhone: string) => tidy(body.replaceAll("{first_name}", () => firstName)) + "\nTo stop: call " + local(contactPhone);
