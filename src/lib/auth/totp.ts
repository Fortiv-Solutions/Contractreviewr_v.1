import crypto from "node:crypto";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function newSecret(): string {
  const bytes = crypto.randomBytes(20); let bits = "", out = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}
function decode(s: string): Buffer {
  let bits = ""; for (const c of s.replace(/=+$/, "").toUpperCase()) { const v = B32.indexOf(c); if (v >= 0) bits += v.toString(2).padStart(5, "0"); }
  const out: number[] = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
/** RFC 6238 TOTP (SHA-1, 6 digits, 30s). */
export function totp(secret: string, atMs = Date.now()): string {
  const counter = Math.floor(atMs / 30000); const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", decode(secret)).update(buf).digest(); const o = h[h.length - 1] & 0xf;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0");
}
export function verifyTotp(secret: string, code: string, atMs = Date.now()): boolean {
  const c = code.replace(/\s/g, ""); if (!/^\d{6}$/.test(c)) return false;
  return [-1, 0, 1].some((w) => { const a = Buffer.from(totp(secret, atMs + w * 30000)), b = Buffer.from(c); return a.length === b.length && crypto.timingSafeEqual(a, b); });
}
export const otpauthUrl = (email: string, secret: string) => `otpauth://totp/Fortiv:${encodeURIComponent(email)}?secret=${secret}&issuer=Fortiv`;
