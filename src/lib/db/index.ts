import path from "node:path";
import fs from "node:fs";
import { sql } from "drizzle-orm";
import * as schema from "./schema";
import type { PgliteDatabase } from "drizzle-orm/pglite";

export type DB = PgliteDatabase<typeof schema>;
export { schema };

type G = typeof globalThis & { __fortiv?: { db: DB; ready: Promise<void>; close: () => Promise<void> } };
const g = globalThis as G;

async function create() {
  const url = process.env.DATABASE_URL?.trim();
  const migrationsFolder = path.join(process.cwd(), "drizzle");
  if (url && /^postgres(ql)?:\/\//.test(url)) {
    const { Pool } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    const pool = new Pool({ connectionString: url, max: 10 });
    const db = drizzle(pool, { schema }) as unknown as DB;
    await migrate(db as never, { migrationsFolder });
    await db.execute(sql`CREATE INDEX IF NOT EXISTS chunks_fts_idx ON chunks USING gin (to_tsvector('english', text))`);
    return { db, close: () => pool.end() };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  let client;
  if (url === "memory://") client = new PGlite();
  else {
    const dir = path.resolve(process.cwd(), process.env.PGLITE_DIR || path.join("storage", "pgdata"));
    fs.mkdirSync(dir, { recursive: true });
    client = new PGlite(dir);
  }
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  await db.execute(sql`CREATE INDEX IF NOT EXISTS chunks_fts_idx ON chunks USING gin (to_tsvector('english', text))`);
  return { db, close: () => client.close() };
}

/** Returns the shared, migrated database. Safe to call from anywhere on the server. */
export async function getDb(): Promise<DB> {
  if (!g.__fortiv) {
    const p = create();
    const holder = { db: undefined as unknown as DB, close: async () => {}, ready: p.then((r) => { holder.db = r.db; holder.close = r.close; }) };
    g.__fortiv = holder;
  }
  await g.__fortiv.ready;
  return g.__fortiv.db;
}

export async function closeDb() {
  if (g.__fortiv) { await g.__fortiv.ready; await g.__fortiv.close(); g.__fortiv = undefined; }
}
