import { and, eq, lt, lte, sql } from "drizzle-orm";
import { getDb, schema } from "../db";

export type JobHandler = (payload: Record<string, unknown>, job: { id: string; orgId: string | null; attempts: number }) => Promise<Record<string, unknown> | void>;
const handlers = new Map<string, JobHandler>();
/** Throw from a handler when retrying cannot help (bad input, security block). The job goes straight to `dead`. */
export class PermanentError extends Error {}
export function registerHandler(type: string, fn: JobHandler) { handlers.set(type, fn); }

type G = typeof globalThis & { __fortivWorker?: NodeJS.Timeout; __fortivBusy?: boolean };
const g = globalThis as G;

export async function enqueue(type: string, payload: Record<string, unknown>, opts: { orgId?: string | null; delayMs?: number; maxAttempts?: number } = {}) {
  const db = await getDb();
  const [job] = await db.insert(schema.jobs).values({
    type, payload, orgId: opts.orgId ?? null, maxAttempts: opts.maxAttempts ?? 3, runAt: new Date(Date.now() + (opts.delayMs ?? 0)),
  }).returning();
  return job;
}

const backoffMs = () => (process.env.JOB_BACKOFF_MS ? Number(process.env.JOB_BACKOFF_MS) : 2000);

/** Claims and runs one job. Returns false when the queue is empty. */
export async function runOne(): Promise<boolean> {
  await import("./handlers"); // registers handlers lazily (avoids import cycles)
  const db = await getDb();
  // recover jobs whose worker died mid-run
  await db.update(schema.jobs).set({ status: "queued", lockedAt: null })
    .where(and(eq(schema.jobs.status, "running"), lt(schema.jobs.lockedAt, new Date(Date.now() - 5 * 60_000))));
  const claimed = await db.execute(sql`
    UPDATE jobs SET status = 'running', locked_at = now(), attempts = attempts + 1
    WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND run_at <= now() ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING id, org_id, type, payload, attempts, max_attempts`);
  const row = (claimed.rows as Array<{ id: string; org_id: string | null; type: string; payload: Record<string, unknown>; attempts: number; max_attempts: number }>)[0];
  if (!row) return false;
  try {
    const h = handlers.get(row.type);
    if (!h) throw new Error(`No handler registered for job type "${row.type}"`);
    const result = await h(row.payload, { id: row.id, orgId: row.org_id, attempts: row.attempts });
    await db.update(schema.jobs).set({ status: "succeeded", result: result ?? {}, finishedAt: new Date(), lockedAt: null }).where(eq(schema.jobs.id, row.id));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const dead = row.attempts >= row.max_attempts || e instanceof PermanentError;
    await db.update(schema.jobs).set({
      status: dead ? "dead" : "queued", lastError: msg.slice(0, 2000), lockedAt: null, finishedAt: dead ? new Date() : null,
      runAt: new Date(Date.now() + backoffMs() * 2 ** (row.attempts - 1)),
    }).where(eq(schema.jobs.id, row.id));
    if (dead) { const h = deadLetter.get(row.type); if (h) await h(row.payload, msg).catch(() => {}); }
  }
  return true;
}

const deadLetter = new Map<string, (payload: Record<string, unknown>, err: string) => Promise<void>>();
export function onDead(type: string, fn: (payload: Record<string, unknown>, err: string) => Promise<void>) { deadLetter.set(type, fn); }

/** Drain the queue (used by tests and by the dev worker). */
export async function drain(maxJobs = 500) {
  let n = 0;
  while (n < maxJobs && (await runOne())) n++;
  return n;
}

export async function retryJob(jobId: string) {
  const db = await getDb();
  await db.update(schema.jobs).set({ status: "queued", attempts: 0, runAt: new Date(), lastError: null }).where(eq(schema.jobs.id, jobId));
}

export function startWorker() {
  if (g.__fortivWorker) return;
  g.__fortivWorker = setInterval(async () => {
    if (g.__fortivBusy) return;
    g.__fortivBusy = true;
    try { await drain(5); await import("../workflow/scheduler").then((m) => m.tick()).catch(() => {}); }
    catch (e) { console.error("[worker]", e); }
    finally { g.__fortivBusy = false; }
  }, 1000);
  g.__fortivWorker.unref?.();
}

export async function queueStats(orgId: string) {
  const db = await getDb();
  return db.select({ status: schema.jobs.status, n: sql<number>`count(*)::int` }).from(schema.jobs).where(eq(schema.jobs.orgId, orgId)).groupBy(schema.jobs.status);
}
export { lte };
