import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { diffWords } from "diff";
import { route } from "../router";
import { body, HttpError, notFound, query } from "../http";
import { schema } from "../db";
import { audit } from "../audit";
import { docVisible, loadDoc } from "../access";
import { addFinding, addFindingComment, findingPatch, getFinding, manualFinding, updateFinding } from "../services/findings";
import { latestReview, rerunReview } from "../services/review";
import { complete, NoProviderError } from "../ai/provider";
import { clauseLabel } from "../documents/extract";
import { isContractType, DOC_TYPES } from "../documents/classify";

const D = schema.documents, F = schema.riskFindings;
const CONTRACT_TYPES = DOC_TYPES.filter((d) => isContractType(d.id)).map((d) => d.id);

route.get("/contracts", { perm: "documents:read" }, async ({ ctx, db, url }) => {
  const { p, limit, offset, q } = query(url);
  const ws = p.get("all") === "1" ? null : p.get("workspaceId") ?? ctx.workspaceId;
  const conds: (SQL | undefined)[] = [docVisible(ctx), eq(D.isKnowledge, false), sql`${D.archivedAt} IS NULL`, inArray(D.docType, CONTRACT_TYPES), ws ? eq(D.workspaceId, ws) : undefined, q ? ilike(D.name, `%${q}%`) : undefined];
  if (p.get("status")) conds.push(inArray(D.reviewStatus, p.get("status")!.split(",") as ("approved")[]));
  if (p.get("risk") === "high") conds.push(sql`${D.riskLevel} IN ('critical','high')`); else if (p.get("risk")) conds.push(inArray(D.riskLevel, p.get("risk")!.split(",") as ("high")[]));
  const where = and(...conds);
  const rows = await db.select({ d: D, open: sql<number>`(SELECT count(*)::int FROM risk_findings f WHERE f.document_id = ${D.id} AND f.status NOT IN ('accepted','resolved'))`, hi: sql<number>`(SELECT count(*)::int FROM risk_findings f WHERE f.document_id = ${D.id} AND f.level IN ('critical','high') AND f.status NOT IN ('accepted','resolved'))`, owner: schema.users.name })
    .from(D).leftJoin(schema.users, eq(schema.users.id, D.ownerId)).where(where).orderBy(desc(sql`coalesce(${D.riskScore}, -1)`), desc(D.createdAt)).limit(limit).offset(offset);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(D).where(where);
  return { data: rows.map((r) => ({ ...r.d, openFindings: r.open, highFindings: r.hi, ownerName: r.owner })), page: { total: n, limit, offset } };
});

route.get("/documents/:id/review", { perm: "documents:read" }, async ({ ctx, db, params }) => {
  const d = await loadDoc(ctx, params.id);
  const reviews = await latestReview(d.id);
  const findings = await db.select({ f: F, owner: schema.users.name, comments: sql<number>`(SELECT count(*)::int FROM finding_comments c WHERE c.finding_id = ${F.id})` }).from(F).leftJoin(schema.users, eq(schema.users.id, F.ownerId)).where(eq(F.documentId, d.id))
    .orderBy(sql`array_position(ARRAY['critical','high','medium','low','info']::text[], ${F.level}::text)`, desc(F.confidence));
  const clauses = await db.select().from(schema.extractedClauses).where(eq(schema.extractedClauses.documentId, d.id)).orderBy(schema.extractedClauses.page, schema.extractedClauses.charStart);
  const policies = await db.select({ id: schema.reviewPolicies.id, name: schema.reviewPolicies.name, industry: schema.reviewPolicies.industry }).from(schema.reviewPolicies).where(eq(schema.reviewPolicies.orgId, ctx.orgId));
  const table = clauses.filter((c) => c.clauseType !== "general" || findings.some((f) => f.f.clauseId === c.id)).map((c) => {
    const fs = findings.filter((x) => x.f.clauseId === c.id).map((x) => x.f);
    const top = fs.sort((a, b) => ["critical", "high", "medium", "low", "info"].indexOf(a.level) - ["critical", "high", "medium", "low", "info"].indexOf(b.level))[0];
    return { clauseId: c.id, clause: clauseLabel(c.clauseType), clauseType: c.clauseType, heading: c.heading, page: c.page, risk: top?.level ?? null, explanation: top?.explanation ?? null, action: top?.suggestedAction ?? null, findingId: top?.id ?? null, status: top?.status ?? null, text: c.text.slice(0, 1500) };
  });
  return { data: { document: { id: d.id, name: d.name, docType: d.docType, riskScore: d.riskScore, riskLevel: d.riskLevel, reviewStatus: d.reviewStatus, status: d.status }, review: reviews[0] ?? null, history: reviews, findings: findings.map((x) => ({ ...x.f, ownerName: x.owner, commentCount: x.comments })), clauseTable: table, policies } };
});
route.post("/documents/:id/review", { perm: "contracts:review", rate: [30, 60_000] }, async ({ req, ctx, params }) => {
  const b = await body(req, z.object({ policyId: z.string().uuid().nullable().optional() }).default({}));
  return { data: await rerunReview(ctx, params.id, b.policyId) };
});

/* ---- risk register / findings */
route.get("/findings", { perm: "documents:read" }, async ({ ctx, db, url }) => {
  const { p, limit, offset, q } = query(url);
  const ws = p.get("all") === "1" ? null : p.get("workspaceId") ?? ctx.workspaceId;
  const conds: (SQL | undefined)[] = [eq(F.orgId, ctx.orgId), ws ? or(eq(F.workspaceId, ws), sql`${F.workspaceId} IS NULL`) : undefined, sql`(${F.documentId} IS NULL OR ${F.documentId} IN (SELECT documents.id FROM documents WHERE ${docVisible(ctx)}))`];
  const lv = p.get("level"); if (lv === "high") conds.push(sql`${F.level} IN ('critical','high')`); else if (lv) conds.push(inArray(F.level, lv.split(",") as ("high")[]));
  const st = p.get("status"); if (st === "active") conds.push(sql`${F.status} NOT IN ('accepted','resolved')`); else if (st) conds.push(inArray(F.status, st.split(",") as ("open")[]));
  if (p.get("category")) conds.push(eq(F.category, p.get("category")!)); if (p.get("owner") === "none") conds.push(sql`${F.ownerId} IS NULL`); else if (p.get("owner")) conds.push(eq(F.ownerId, p.get("owner")!));
  if (p.get("documentId")) conds.push(eq(F.documentId, p.get("documentId")!)); if (q) conds.push(or(ilike(F.title, `%${q}%`), ilike(F.explanation, `%${q}%`)));
  if (p.get("overdue") === "1") conds.push(sql`${F.dueDate} < current_date AND ${F.status} NOT IN ('accepted','resolved')`);
  const where = and(...conds);
  const rows = await db.select({ f: F, doc: D.name, owner: schema.users.name }).from(F).leftJoin(D, eq(D.id, F.documentId)).leftJoin(schema.users, eq(schema.users.id, F.ownerId)).where(where)
    .orderBy(sql`array_position(ARRAY['critical','high','medium','low','info']::text[], ${F.level}::text)`, desc(F.createdAt)).limit(limit).offset(offset);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(F).where(where);
  return { data: rows.map((r) => ({ ...r.f, documentName: r.doc, ownerName: r.owner })), page: { total: n, limit, offset } };
});
route.get("/findings/overview", { perm: "documents:read" }, async ({ ctx, db, url }) => {
  const ws = url.searchParams.get("workspaceId") ?? ctx.workspaceId; const w = ws ? sql`AND (workspace_id = ${ws} OR workspace_id IS NULL)` : sql``;
  const [byLevel, byCategory, history, overdue] = await Promise.all([
    db.execute(sql`SELECT level::text k, count(*)::int n FROM risk_findings WHERE org_id = ${ctx.orgId} ${w} AND status NOT IN ('accepted','resolved') GROUP BY 1`),
    db.execute(sql`SELECT category k, count(*)::int n FROM risk_findings WHERE org_id = ${ctx.orgId} ${w} AND status NOT IN ('accepted','resolved') GROUP BY 1 ORDER BY 2 DESC LIMIT 12`),
    db.execute(sql`SELECT to_char(date_trunc('week', created_at), 'YYYY-MM-DD') wk, count(*)::int opened, count(*) FILTER (WHERE status IN ('accepted','resolved'))::int closed FROM risk_findings WHERE org_id = ${ctx.orgId} ${w} AND created_at > now() - interval '12 weeks' GROUP BY 1 ORDER BY 1`),
    db.execute(sql`SELECT count(*)::int n FROM risk_findings WHERE org_id = ${ctx.orgId} ${w} AND due_date < current_date AND status NOT IN ('accepted','resolved')`),
  ]);
  return { data: { byLevel: byLevel.rows, byCategory: byCategory.rows, history: history.rows, overdue: (overdue.rows[0] as { n: number }).n } };
});
route.post("/findings", { perm: "findings:manage" }, async ({ req, ctx }) => ({ data: await addFinding(ctx, await body(req, manualFinding)) }));
route.get("/findings/:id", { perm: "documents:read" }, async ({ ctx, db, params }) => {
  const f = await getFinding(ctx, params.id); if (f.documentId) await loadDoc(ctx, f.documentId);
  const comments = await db.select({ c: schema.findingComments, user: schema.users.name }).from(schema.findingComments).leftJoin(schema.users, eq(schema.users.id, schema.findingComments.userId)).where(eq(schema.findingComments.findingId, f.id)).orderBy(asc(schema.findingComments.createdAt));
  const history = await db.select().from(schema.auditLogs).where(and(eq(schema.auditLogs.orgId, ctx.orgId), eq(schema.auditLogs.entityType, "finding"), eq(schema.auditLogs.entityId, f.id))).orderBy(desc(schema.auditLogs.createdAt));
  return { data: { ...f, comments: comments.map((c) => ({ ...c.c, userName: c.user })), history } };
});
route.patch("/findings/:id", { perm: "findings:manage" }, async ({ req, ctx, params }) => {
  const f = await getFinding(ctx, params.id); if (f.documentId) await loadDoc(ctx, f.documentId);
  return { data: await updateFinding(ctx, params.id, await body(req, findingPatch)) };
});
route.post("/findings/:id/comments", { perm: "documents:read" }, async ({ req, ctx, params }) => { const f = await getFinding(ctx, params.id); if (f.documentId) await loadDoc(ctx, f.documentId); return { data: await addFindingComment(ctx, params.id, (await body(req, z.object({ body: z.string().min(1).max(4000) }))).body) }; });

route.post("/findings/:id/explain", { perm: "ai:use", rate: [30, 60_000] }, async ({ ctx, params }) => {
  const f = await getFinding(ctx, params.id); if (f.documentId) await loadDoc(ctx, f.documentId);
  const base = `${f.explanation}\n\nBusiness impact: ${f.businessImpact ?? "n/a"}\nSuggested action: ${f.suggestedAction ?? "n/a"}\nConfidence: ${Math.round(f.confidence * 100)}%. Detected by ${f.source === "manual" ? "a reviewer" : `rule ${f.ruleId} (rules engine)`}.`;
  try {
    const c = await complete({ task: "clause.explain", orgId: ctx.orgId, userId: ctx.userId, maxTokens: 500, system: "Explain this contract finding in plain business language for a non-lawyer in under 150 words. Use only the facts provided. Do not give legal advice or cite law. State what to ask counsel.", messages: [{ role: "user", content: `Finding: ${f.title}\nExplanation: ${f.explanation}\nExcerpt: ${f.excerpt ?? "(none)"}\nImpact: ${f.businessImpact}` }] });
    return { data: { text: c.text, engine: "llm", provider: c.provider, model: c.model, basis: base } };
  } catch (e) { if (!(e instanceof NoProviderError)) throw new HttpError(502, "ai_failed", "The AI provider request failed. Showing the rules-based explanation."); return { data: { text: base, engine: "rules", basis: base, note: "No AI provider configured: showing the rules engine's explanation." } }; }
});
route.post("/findings/:id/alternative", { perm: "ai:use", rate: [30, 60_000] }, async ({ ctx, db, params }) => {
  const f = await getFinding(ctx, params.id); if (f.documentId) await loadDoc(ctx, f.documentId);
  const lib = f.clauseType ? await db.select().from(schema.clauseLibrary).where(and(eq(schema.clauseLibrary.orgId, ctx.orgId), eq(schema.clauseLibrary.clauseType, f.clauseType), eq(schema.clauseLibrary.approved, true))).limit(3) : [];
  let current = f.excerpt ?? ""; if (f.clauseId) { const [c] = await db.select().from(schema.extractedClauses).where(eq(schema.extractedClauses.id, f.clauseId)); if (c) current = c.text; }
  try {
    const c = await complete({ task: "clause.redraft", orgId: ctx.orgId, userId: ctx.userId, maxTokens: 700, system: "You propose alternative contract wording for a reviewer. Return the proposed clause text only, then one line starting 'Rationale:'. Prefer the organization's approved clauses when provided. This is a draft for qualified legal review, not legal advice.", messages: [{ role: "user", content: `Issue: ${f.title}. ${f.explanation}\nSuggested action: ${f.suggestedAction}\nCurrent clause:\n${current.slice(0, 2500)}\n\nApproved library clauses:\n${lib.map((l) => `- ${l.title}: ${l.text}`).join("\n") || "(none)"}` }] });
    return { data: { text: c.text, engine: "llm", provider: c.provider, library: lib } };
  } catch (e) {
    if (!(e instanceof NoProviderError)) throw new HttpError(502, "ai_failed", "The AI provider request failed.");
    if (lib.length) return { data: { text: lib[0].text, engine: "library", note: `Approved wording from your clause library ("${lib[0].title}"). Configure an AI provider to draft tailored alternatives.`, library: lib } };
    return { data: { text: null, engine: "none", note: "No approved clause exists in your library for this clause type and no AI provider is configured. Add an approved clause under Contract Intelligence > Clause Library or configure a provider." } };
  }
});

/* ---- clause library */
route.get("/clause-library", { perm: "documents:read" }, async ({ ctx, db, url }) => { const q = url.searchParams.get("q"); return { data: await db.select().from(schema.clauseLibrary).where(and(eq(schema.clauseLibrary.orgId, ctx.orgId), q ? or(ilike(schema.clauseLibrary.title, `%${q}%`), ilike(schema.clauseLibrary.text, `%${q}%`)) : undefined, url.searchParams.get("clauseType") ? eq(schema.clauseLibrary.clauseType, url.searchParams.get("clauseType")!) : undefined)).orderBy(schema.clauseLibrary.clauseType, schema.clauseLibrary.title) }; });
const libBody = z.object({ clauseType: z.string().min(2).max(60), title: z.string().min(2).max(160), text: z.string().min(10).max(8000), industry: z.enum(["real_estate", "legal", "finance"]).nullable().optional(), approved: z.boolean().default(true) });
route.post("/clause-library", { perm: "knowledge:write" }, async ({ req, ctx, db }) => { const b = await body(req, libBody); const [r] = await db.insert(schema.clauseLibrary).values({ orgId: ctx.orgId, ...b, industry: b.industry ?? null }).returning(); await audit(ctx, "clause_library.created", "clause_library", r.id); return { data: r }; });
route.patch("/clause-library/:id", { perm: "knowledge:write" }, async ({ req, ctx, db, params }) => { const b = await body(req, libBody.partial()); await db.update(schema.clauseLibrary).set(b).where(and(eq(schema.clauseLibrary.id, params.id), eq(schema.clauseLibrary.orgId, ctx.orgId))); await audit(ctx, "clause_library.updated", "clause_library", params.id); return { data: { ok: true } }; });
route.delete("/clause-library/:id", { perm: "knowledge:write" }, async ({ ctx, db, params }) => { await db.delete(schema.clauseLibrary).where(and(eq(schema.clauseLibrary.id, params.id), eq(schema.clauseLibrary.orgId, ctx.orgId))); await audit(ctx, "clause_library.deleted", "clause_library", params.id); return { data: { ok: true } }; });
route.get("/documents/:id/clauses/:cid/template-compare", { perm: "documents:read" }, async ({ ctx, db, params }) => {
  const d = await loadDoc(ctx, params.id); const [c] = await db.select().from(schema.extractedClauses).where(and(eq(schema.extractedClauses.id, params.cid), eq(schema.extractedClauses.documentId, d.id))); if (!c) throw notFound("Clause");
  const lib = await db.select().from(schema.clauseLibrary).where(and(eq(schema.clauseLibrary.orgId, ctx.orgId), eq(schema.clauseLibrary.clauseType, c.clauseType), eq(schema.clauseLibrary.approved, true)));
  return { data: { clause: { id: c.id, type: c.clauseType, text: c.text }, templates: lib.map((l) => ({ id: l.id, title: l.title, text: l.text, diff: diffWords(l.text, c.text).map((p) => ({ op: p.added ? "add" : p.removed ? "del" : "same", text: p.value })) })) } };
});
export { audit };
