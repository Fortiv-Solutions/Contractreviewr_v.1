import { and, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { getDb, schema } from "../db";
import { emit } from "../events";
import { addDays, today } from "../dates";
import { notify } from "../audit";

let last = 0;
const EVERY_MS = process.env.SCHEDULER_MS ? Number(process.env.SCHEDULER_MS) : 10 * 60_000;

/** Periodic checks: contract expiry (emits contract.expiring once per document per 30 days) and due scheduled reports. */
let lastRem = 0;
/** Deliver due task reminders (checked every 30 seconds). */
export async function remindersTick() {
  if (Date.now() - lastRem < 30_000) return 0; lastRem = Date.now();
  const db = await getDb();
  const due = await db.select().from(schema.tasks).where(and(lte(schema.tasks.remindAt, new Date()), sql`${schema.tasks.status} NOT IN ('done','cancelled')`));
  for (const t of due) { if (t.assigneeId) await notify(t.orgId, t.assigneeId, `Reminder: ${t.title}`, t.dueDate ? `Due ${t.dueDate}` : undefined, "/tasks"); await db.update(schema.tasks).set({ remindAt: null }).where(eq(schema.tasks.id, t.id)); }
  return due.length;
}

export async function tick(force = false) {
  await remindersTick().catch(() => 0);
  if (!force && Date.now() - last < EVERY_MS) return { expiring: 0 };
  last = Date.now();
  const db = await getDb();
  const soon = await db.select().from(schema.documents).where(and(lte(schema.documents.expiryDate, addDays(today(), 60)), gte(schema.documents.expiryDate, today()), isNull(schema.documents.archivedAt)));
  let n = 0;
  for (const d of soon) {
    const [already] = await db.select({ id: schema.auditLogs.id }).from(schema.auditLogs).where(and(eq(schema.auditLogs.action, "contract.expiring_emitted"), eq(schema.auditLogs.entityId, d.id), gte(schema.auditLogs.createdAt, new Date(Date.now() - 30 * 86400_000)))).limit(1);
    if (already) continue;
    await emit(d.orgId, "contract.expiring", { documentId: d.id, expiryDate: d.expiryDate, name: d.name });
    await db.insert(schema.auditLogs).values({ orgId: d.orgId, action: "contract.expiring_emitted", entityType: "document", entityId: d.id, actorLabel: "Scheduler" });
    if (d.ownerId) await notify(d.orgId, d.ownerId, `Expiring soon: ${d.name}`, `Expires ${d.expiryDate}`, `/documents/${d.id}`);
    n++;
  }
  const due = await db.select().from(schema.savedReports).where(sql`${schema.savedReports.schedule} IS NOT NULL`);
  for (const r of due) {
    const every = r.schedule === "daily" ? 86400_000 : r.schedule === "weekly" ? 7 * 86400_000 : r.schedule === "monthly" ? 30 * 86400_000 : 0;
    if (!every || (r.lastRunAt && Date.now() - r.lastRunAt.getTime() < every)) continue;
    await db.update(schema.savedReports).set({ lastRunAt: new Date() }).where(eq(schema.savedReports.id, r.id));
    if (r.createdBy) await notify(r.orgId, r.createdBy, `Scheduled report ready: ${r.name}`, "Open Reports to download the latest run.", `/reports?run=${r.id}`);
  }
  return { expiring: n };
}
