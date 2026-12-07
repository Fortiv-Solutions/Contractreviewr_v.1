import fs from "node:fs/promises";
import path from "node:path";
import { env } from "./env";

/** Storage driver interface. The local driver is used by default; implement the same
 *  interface over S3/GCS/Azure Blob for production (see docs/DEPLOYMENT.md). */
export interface StorageDriver {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

const root = () => path.resolve(process.cwd(), env.storageDir);

function resolveSafe(key: string) {
  const full = path.resolve(root(), key);
  if (!full.startsWith(root() + path.sep)) throw new Error("Invalid storage key");
  return full;
}

export const storage: StorageDriver = {
  async put(key, data) {
    const full = resolveSafe(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, data);
  },
  async get(key) { return fs.readFile(resolveSafe(key)); },
  async delete(key) { await fs.rm(resolveSafe(key), { force: true }); },
};

export const safeFileName = (name: string) => name.replace(/[^\w.\- ]+/g, "_").replace(/\.{2,}/g, ".").slice(0, 140) || "file";
