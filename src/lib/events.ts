import { and, eq } from "drizzle-orm";
import { getDb, schema } from "./db";
import { enqueue } from "./jobs/queue";

export type EventName =
  | "document.uploaded" | "document.processed" | "review.completed" | "risk.high_found" | "contract.expiring" | "document.missing_docs"
  | "approval.requested" | "finance.exception" | "task.created";

/** Fan an event out to active workflows whose trigger matches. Each match becomes a durable job. */
export async function emit(orgId: string, event: EventName, payload: Record<string, unknown>) {
  const db = await getDb();
  const wfs = await db.select().from(schema.workflows).where(and(eq(schema.workflows.orgId, orgId), eq(schema.workflows.status, "active"), eq(schema.workflows.triggerType, event)));
  for (const wf of wfs) await enqueue("workflow.run", { workflowId: wf.id, trigger: { event, ...payload } }, { orgId });
  return wfs.length;
}
