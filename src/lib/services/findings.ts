import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type DB } from "../db";
import type { Ctx } from "../auth/session";
import { audit, notify } from "../audit";
import { scoreFindings } from "../contracts/scoring";
import { HttpError, notFound } from "../http";
import { emit } from "../events";

export const findingPatch = z.object({
  status: z.enum(["open", "accepted", "rejected", "legal_review", "escalated", "resolved"]).optional(), ownerId: z.string().uuid().nullable().optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), level: z.enum(["critical", "high", "medium", "low", "info"]).optional(), resolution: z.string().max(2000).nullable().optional(),
});
export const manualFinding = z.object({
  documentId: z.string().uuid().nullable().optional(), category: z.string().min(2).max(120), level: z.enum(["critical", "high", "medium", "low", "info"]), title: z.string().min(3).max(200),
  explanation: z.string().min(3).max(4000), excerpt: z.string().max(1000).nullable().optional(), page: z.number().int().positive().nullable().optional(), businessImpact: z.string().max(1000).optional(),
  suggestedAction: z.string().max(1000).optional(), ownerId: z.string().uuid().nullable().optional(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), workspaceId: z.string().uuid().nullable().optional(),
});

export async function getFinding(ctx: Pick<Ctx, "orgId">, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Finding");
  const db = await getDb();
  const [f] = await db.select().from(schema.riskFindings).where(and(eq(schema.riskFindings.id, id), eq(schema.riskFindings.orgId, ctx.orgId))).limit(1);
  if (!f) throw notFound("Finding");
  return f;
}

export async function recomputeDocumentRisk(db: DB, documentId: string) {
  const fs = await db.select().from(schema.riskFindings).where(eq(schema.riskFindings.documentId, documentId));
  const sc = scoreFindings(fs.map((f) => ({ level: f.level, confidence: f.confidence, status: f.status })));
  await db.update(schema.documents).set({ riskScore: sc.score, riskLevel: sc.level, updatedAt: new Date() }).where(eq(schema.documents.id, documentId));
  return sc;
}

export async function updateFinding(ctx: Ctx, id: string, patch: z.infer<typeof findingPatch>) {
  const db = await getDb();
  const f = await getFinding(ctx, id);
  if (patch.ownerId) { const [m] = await db.select({ id: schema.memberships.id }).from(schema.memberships).where(and(eq(schema.memberships.userId, patch.ownerId), eq(schema.memberships.orgId, ctx.orgId))).limit(1); if (!m) throw new HttpError(400, "bad_owner", "Owner must be a member of this organization"); }
  if (patch.status === "resolved" && !(patch.resolution ?? f.resolution)) throw new HttpError(400, "resolution_required", "Add a resolution note before marking a finding resolved");
  const [u] = await db.update(schema.riskFindings).set({ ...patch, updatedAt: new Date() }).where(eq(schema.riskFindings.id, id)).returning();
  await audit(ctx, "finding.updated", "finding", id, { before: { status: f.status, ownerId: f.ownerId, level: f.level }, after: patch, documentId: f.documentId });
  if (patch.ownerId && patch.ownerId !== f.ownerId && patch.ownerId !== ctx.userId) await notify(ctx.orgId, patch.ownerId, `Finding assigned: ${f.title}`, `${ctx.name} assigned you a ${f.level} finding.`, f.documentId ? `/documents/${f.documentId}?tab=findings` : "/risk");
  if (patch.status === "escalated") await emit(ctx.orgId, "risk.high_found", { documentId: f.documentId, findingId: id, escalated: true });
  const doc = f.documentId ? await recomputeDocumentRisk(db, f.documentId) : null;
  return { finding: u, document: doc };
}

export async function addFinding(ctx: Ctx, input: z.infer<typeof manualFinding>) {
  const db = await getDb();
  let workspaceId = input.workspaceId ?? ctx.workspaceId;
  if (input.documentId) {
    const [d] = await db.select({ ws: schema.documents.workspaceId }).from(schema.documents).where(and(eq(schema.documents.id, input.documentId), eq(schema.documents.orgId, ctx.orgId))).limit(1);
    if (!d) throw notFound("Document"); workspaceId = d.ws ?? workspaceId;
  }
  const [f] = await db.insert(schema.riskFindings).values({ orgId: ctx.orgId, workspaceId, documentId: input.documentId ?? null, category: input.category, level: input.level, title: input.title, explanation: input.explanation, excerpt: input.excerpt ?? null, page: input.page ?? null, businessImpact: input.businessImpact ?? null, suggestedAction: input.suggestedAction ?? null, confidence: 1, source: "manual", ownerId: input.ownerId ?? null, dueDate: input.dueDate ?? null, ruleId: "MANUAL" }).returning();
  await audit(ctx, "finding.created", "finding", f.id, { level: f.level, documentId: f.documentId, source: "manual" });
  if (f.documentId) await recomputeDocumentRisk(db, f.documentId);
  return f;
}

export async function addFindingComment(ctx: Ctx, id: string, body: string) {
  const db = await getDb(); await getFinding(ctx, id);
  const [c] = await db.insert(schema.findingComments).values({ orgId: ctx.orgId, findingId: id, userId: ctx.userId, body }).returning();
  await audit(ctx, "finding.commented", "finding", id);
  return c;
}
