import { and, desc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "../db";
import type { Ctx } from "../auth/session";
import { runReview } from "../contracts/review";
import { defaultPolicyFor, type PolicyRules } from "../contracts/policies";
import { scoreFindings } from "../contracts/scoring";
import { audit } from "../audit";
import { loadDoc } from "../access";
import { HttpError } from "../http";
import { emit } from "../events";
import type { Industry } from "../documents/classify";
import type { Clause, Entity } from "../documents/extract";

/** Re-run the rules review on already-extracted data (no re-parsing), optionally under a different policy. */
export async function rerunReview(ctx: Ctx, documentId: string, policyId?: string | null) {
  const db = await getDb(); const doc = await loadDoc(ctx, documentId, "contracts:review");
  if (doc.status !== "processed") throw new HttpError(409, "not_ready", "The document must finish processing before it can be reviewed");
  const pages = await db.select().from(schema.documentPages).where(and(eq(schema.documentPages.documentId, doc.id), eq(schema.documentPages.version, doc.currentVersion))).orderBy(schema.documentPages.pageNumber);
  const clauseRows = await db.select().from(schema.extractedClauses).where(eq(schema.extractedClauses.documentId, doc.id)).orderBy(schema.extractedClauses.page, schema.extractedClauses.charStart);
  const entRows = await db.select().from(schema.extractedEntities).where(eq(schema.extractedEntities.documentId, doc.id));
  const [ws] = doc.workspaceId ? await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, doc.workspaceId)) : [];
  const industry = (ws?.industry ?? ctx.orgIndustry) as Industry;
  let policy: PolicyRules | undefined, pid: string | null = null;
  if (policyId) { const [p] = await db.select().from(schema.reviewPolicies).where(and(eq(schema.reviewPolicies.id, policyId), eq(schema.reviewPolicies.orgId, ctx.orgId))); if (!p) throw new HttpError(404, "not_found", "Policy not found"); policy = p.rules as PolicyRules; pid = p.id; }
  const clauses: Clause[] = clauseRows.map((c) => ({ clauseType: c.clauseType, heading: c.heading ?? "", text: c.text, page: c.page ?? 1, charStart: c.charStart ?? 0, charEnd: c.charEnd ?? 0, confidence: c.confidence }));
  const entities: Entity[] = entRows.map((e) => ({ kind: e.kind, label: e.label, value: e.value, normalized: e.normalized, page: e.page, excerpt: e.excerpt, charStart: e.charStart, charEnd: e.charEnd, confidence: e.confidence, verification: e.verification as Entity["verification"], method: e.method as "rules" }));
  const review = runReview({ pages: pages.map((p) => ({ pageNumber: p.pageNumber, text: p.text })), clauses, entities, docType: doc.docType ?? "other", industry, policy: policy ?? defaultPolicyFor(industry) });
  const existing = await db.select().from(schema.riskFindings).where(eq(schema.riskFindings.documentId, doc.id));
  const keep = existing.filter((e) => e.status !== "open" || e.source === "manual" || (e.source === "rules" && !(e.ruleId ?? "").match(/^[A-Z]+-|^MISSING:/)));
  const key = (f: { ruleId: string | null; page: number | null; excerpt: string | null }) => `${f.ruleId}|${f.page ?? ""}|${(f.excerpt ?? "").slice(0, 60)}`;
  const reviewed = new Set(keep.map((e) => key(e)));
  await db.delete(schema.riskFindings).where(and(eq(schema.riskFindings.documentId, doc.id), eq(schema.riskFindings.status, "open"), eq(schema.riskFindings.source, "rules"), sql`${schema.riskFindings.ruleId} ~ '^(MISSING:|[A-Z]+-)'`));
  const fresh = review.findings.filter((f) => !reviewed.has(key({ ruleId: f.ruleId, page: f.page, excerpt: f.excerpt })));
  const sc = scoreFindings([...fresh.map((f) => ({ level: f.level, confidence: f.confidence })), ...keep.map((e) => ({ level: e.level, confidence: e.confidence, status: e.status }))]);
  const [rev] = await db.insert(schema.contractReviews).values({ orgId: ctx.orgId, documentId: doc.id, policyId: pid, summary: review.summary, riskScore: sc.score, riskLevel: sc.level, createdBy: ctx.userId, details: { keyTerms: review.keyTerms, deadlines: review.deadlines, counts: sc.counts, docType: doc.docType } }).returning();
  const byPos = new Map(clauseRows.map((c) => [`${c.page}|${c.charStart}`, c.id]));
  if (fresh.length) await db.insert(schema.riskFindings).values(fresh.map((f) => { const cl = f.clauseIndex != null ? clauses[f.clauseIndex] : null; return { orgId: ctx.orgId, workspaceId: doc.workspaceId, documentId: doc.id, reviewId: rev.id, clauseId: cl ? byPos.get(`${cl.page}|${cl.charStart}`) ?? null : null, category: f.category, clauseType: f.clauseType, level: f.level, title: f.title, explanation: f.explanation, excerpt: f.excerpt, page: f.page, businessImpact: f.businessImpact, suggestedAction: f.suggestedAction, confidence: f.confidence, source: "rules", ruleId: f.ruleId, isDemo: doc.isDemo }; }));
  await db.update(schema.documents).set({ riskScore: sc.score, riskLevel: sc.level, updatedAt: new Date() }).where(eq(schema.documents.id, doc.id));
  await audit(ctx, "review.rerun", "document", doc.id, { policyId: pid, score: sc.score });
  await emit(ctx.orgId, "review.completed", { documentId: doc.id, riskLevel: sc.level });
  if (sc.level === "critical" || sc.level === "high") await emit(ctx.orgId, "risk.high_found", { documentId: doc.id, riskLevel: sc.level, riskScore: sc.score });
  return { reviewId: rev.id, score: sc.score, level: sc.level, findings: fresh.length };
}

export async function latestReview(documentId: string) {
  const db = await getDb();
  const reviews = await db.select().from(schema.contractReviews).where(eq(schema.contractReviews.documentId, documentId)).orderBy(desc(schema.contractReviews.createdAt)).limit(10);
  return reviews;
}
