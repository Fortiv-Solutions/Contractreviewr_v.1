import crypto from "node:crypto";

const isProd = process.env.NODE_ENV === "production";

function secret(): string {
  const s = process.env.APP_SECRET;
  if (s && s.length >= 32) return s;
  if (isProd) throw new Error("APP_SECRET must be set (>= 32 chars) in production");
  return "dev-only-secret-do-not-use-in-production-0123456789";
}

export const env = {
  isProd,
  get secret() { return secret(); },
  storageDir: process.env.STORAGE_DIR || "./storage/files",
  maxUploadBytes: 25 * 1024 * 1024,
};

/** AES-256-GCM encryption for secrets stored at rest (integration credentials). */
export function encryptSecret(plain: string): string {
  const key = crypto.createHash("sha256").update(env.secret).digest();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv.toString("base64"), c.getAuthTag().toString("base64"), enc.toString("base64")].join(".");
}
export function decryptSecret(cipher: string): string {
  const [iv, tag, enc] = cipher.split(".").map((p) => Buffer.from(p, "base64"));
  const key = crypto.createHash("sha256").update(env.secret).digest();
  const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}
export const sha256 = (data: Buffer | string) => crypto.createHash("sha256").update(data).digest("hex");
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");
