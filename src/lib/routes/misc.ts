import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { NextResponse } from "next/server";
import { pub, route } from "../router";
import { body, HttpError, notFound, query } from "../http";
import { getDb, schema } from "../db";
import { audit } from "../audit";
import { docVisible } from "../access";
import { searchChunks, queryTerms, highlight } from "../search";
import { uploadDocument, addVersion, deleteDocument } from "../services/documents";
import { ask, confirmAction, sessionMessages } from "../ai/copilot";
import { providerStatus, complete, NoProviderError } from "../ai/provider";
import { REPORT_KINDS, reportToCsv, reportToPdf, reportToXlsx, runReport, type ReportKind } from "../services/reports";
import { dashboardKpis, defaultRange, executiveSummary, processingPerformance, recentActivity, recentDocuments, recommendations, riskDistribution, upcomingDeadlines, workflowActivity } from "../services/insights";
import { CONNECTORS, getConnector, oauthConfigured, redirectUri, refreshIfNeeded, signState, verifyState, appUrl, type ConnectorConfig } from "../integrations/connectors";
import { decryptSecret, encryptSecret, sha256 } from "../env";
import { authFromToken, tokenFromCookieHeader } from "../auth/session";
import { addDays, today } from "../dates";
import { LEVEL_LABEL } from "../contracts/scoring";

/* ============================ knowledge base ============================ */
route.get("/knowledge/collections", { perm: "knowledge:read" }, async ({ ctx, db, url }) => {
  const rows = await db.select({ c: schema.knowledgeCollections, n: sql<number>`(SELECT count(*)::int FROM documents d WHERE d.collection_id = ${schema.knowledgeCollections.id} AND d.is_knowledge = true)` }).from(schema.knowledgeCollections).where(and(eq(schema.knowledgeCollections.orgId, ctx.orgId), url.searchParams.get("industry") ? eq(schema.knowledgeCollections.industry, url.searchParams.get("industry") as "legal") : undefined)).orderBy(schema.knowledgeCollections.name);
  return { data: rows.map((r) => ({ ...r.c, itemCount: r.n })) };
});
route.post("/knowledge/collections", { perm: "knowledge:write" }, async ({ req, ctx, db }) => { const b = await body(req, z.object({ name: z.string().min(2).max(100), description: z.string().max(500).optional(), industry: z.enum(["real_estate", "legal", "finance"]).nullable().optional() })); const [c] = await db.insert(schema.knowledgeCollections).values({ orgId: ctx.orgId, name: b.name, description: b.description, industry: b.industry ?? null }).returning(); await audit(ctx, "knowledge.collection_created", "collection", c.id); return { data: c }; });
route.delete("/knowledge/collections/:id", { perm: "knowledge:write" }, async ({ ctx, db, params }) => { const docs = await db.select({ id: schema.documents.id }).from(schema.documents).where(and(eq(schema.documents.collectionId, params.id), eq(schema.documents.orgId, ctx.orgId))); for (const d of docs) await deleteDocument(ctx, d.id); await db.delete(schema.knowledgeCollections).where(and(eq(schema.knowledgeCollections.id, params.id), eq(schema.knowledgeCollections.orgId, ctx.orgId))); await audit(ctx, "knowledge.collection_deleted", "collection", params.id); return { data: { ok: true } }; });
route.get("/knowledge/items", { perm: "knowledge:read" }, async ({ ctx, db, url }) => {
  const { p, limit, offset, q } = query(url); const D = schema.documents;
  const where = and(eq(D.orgId, ctx.orgId), eq(D.isKnowledge, true), p.get("collectionId") ? eq(D.collectionId, p.get("collectionId")!) : undefined, q ? ilike(D.name, `%${q}%`) : undefined);
  const rows = await db.select({ d: D, owner: schema.users.name, col: schema.knowledgeCollections.name }).from(D).leftJoin(schema.users, eq(schema.users.id, D.ownerId)).leftJoin(schema.knowledgeCollections, eq(schema.knowledgeCollections.id, D.collectionId)).where(where).orderBy(desc(D.updatedAt)).limit(limit).offset(offset);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(D).where(where);
  return { data: rows.map((r) => ({ ...r.d, ownerName: r.owner, collectionName: r.col })), page: { total: n, limit, offset } };
});
route.post("/knowledge/items", { perm: "knowledge:write", rate: [30, 60_000] }, async ({ req, ctx, db }) => {
  const form = await req.formData(); const files = form.getAll("files").filter((f): f is File => typeof f !== "string"); const collectionId = String(form.get("collectionId") ?? "");
  const [c] = await db.select().from(schema.knowledgeCollections).where(and(eq(schema.knowledgeCollections.id, collectionId), eq(schema.knowledgeCollections.orgId, ctx.orgId))); if (!c) throw new HttpError(400, "bad_collection", "Choose a collection");
  if (!files.length) throw new HttpError(400, "no_files", "Choose at least one file");
  const out = []; for (const f of files.slice(0, 20)) { try { const r = await uploadDocument(ctx, { name: f.name, data: Buffer.from(await f.arrayBuffer()), isKnowledge: true, collectionId, workspaceId: null, allowDuplicate: false }); out.push({ name: f.name, ok: true, documentId: r.document.id }); } catch (e) { out.push({ name: f.name, ok: false, error: e instanceof Error ? e.message : "failed" }); } }
  return { data: out };
});
route.post("/knowledge/items/:id/versions", { perm: "knowledge:write" }, async ({ req, ctx, db, params }) => { const [d] = await db.select().from(schema.documents).where(and(eq(schema.documents.id, params.id), eq(schema.documents.orgId, ctx.orgId), eq(schema.documents.isKnowledge, true))); if (!d) throw notFound("Item"); const f = (await req.formData()).get("file"); if (!f || typeof f === "string") throw new HttpError(400, "no_file", "Choose a file"); return { data: await addVersion(ctx, d.id, { name: f.name, data: Buffer.from(await f.arrayBuffer()) }) }; });
route.delete("/knowledge/items/:id", { perm: "knowledge:write" }, async ({ ctx, db, params }) => { const [d] = await db.select({ id: schema.documents.id }).from(schema.documents).where(and(eq(schema.documents.id, params.id), eq(schema.documents.orgId, ctx.orgId), eq(schema.documents.isKnowledge, true))); if (!d) throw notFound("Item"); await deleteDocument(ctx, d.id); return { data: { ok: true } }; });
route.get("/knowledge/search", { perm: "knowledge:read" }, async ({ ctx, url }) => {
  const q = (url.searchParams.get("q") ?? "").trim(); if (q.length < 2) return { data: [] };
  const scope = url.searchParams.get("scope") === "all" ? ["knowledge", "document"] as ("knowledge" | "document")[] : ["knowledge"] as ("knowledge")[];
  const hits = await searchChunks(ctx, q, { sourceTypes: scope, collectionId: url.searchParams.get("collectionId") ?? undefined, limit: 12 }); const terms = queryTerms(q);
  return { data: hits.map((h) => ({ ...h, excerpt: highlight(h.text, terms), origin: h.sourceType === "knowledge" ? "Uploaded policy / knowledge source" : "Uploaded business document" })), note: "Results are uploaded source text. AI-generated interpretation is labelled separately in the assistant." };
});

/* =============================== reports =============================== */
const kinds = REPORT_KINDS.map((k) => k.kind) as [ReportKind, ...ReportKind[]];
const runBody = z.object({ kind: z.enum(kinds), params: z.object({ from: z.string().optional(), to: z.string().optional(), workspaceId: z.string().uuid().nullable().optional(), level: z.string().nullable().optional() }).default({}), format: z.enum(["json", "xlsx", "pdf", "csv"]).default("json") });
async function respondReport(ctx: Parameters<typeof runReport>[0], b: z.infer<typeof runBody>) {
  if (b.format !== "json" && !ctx.can("reports:export")) throw new HttpError(403, "forbidden", "You do not have permission to export reports");
  const r = await runReport(ctx, b.kind, b.params); await audit(ctx, "report.generated", "report", null, { kind: b.kind, format: b.format, rows: r.rows.length });
  if (b.format === "json") return NextResponse.json({ data: r });
  const name = `${b.kind}-${today()}`;
  if (b.format === "csv") return new Response(reportToCsv(r), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"` } });
  if (b.format === "xlsx") return new Response(new Uint8Array(await reportToXlsx(r)), { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${name}.xlsx"` } });
  return new Response(new Uint8Array(await reportToPdf(r)), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${name}.pdf"` } });
}
route.get("/reports/catalog", { perm: "reports:read" }, async () => ({ data: REPORT_KINDS }));
route.post("/reports/run", { perm: "reports:read", rate: [40, 60_000] }, async ({ req, ctx }) => respondReport(ctx, await body(req, runBody)));
route.post("/reports/narrative", { perm: "reports:read", rate: [15, 60_000] }, async ({ req, ctx }) => {
  const b = await body(req, runBody.pick({ kind: true, params: true })); const r = await runReport(ctx, b.kind, b.params);
  const base = { summary: r.summary, sources: r.sources.slice(0, 15), rows: r.rows.length };
  try { const c = await complete({ task: "summary.executive", orgId: ctx.orgId, userId: ctx.userId, maxTokens: 600, system: "Write a short management narrative (under 200 words) for this report. Use ONLY the provided summary and rows. Do not invent numbers. Refer to documents by name where the rows name them.", messages: [{ role: "user", content: JSON.stringify({ title: r.title, summary: r.summary, columns: r.columns.map((c) => c.label), rows: r.rows.slice(0, 25) }) }] }); return { data: { narrative: c.text, engine: "llm", provider: c.provider, ...base } }; }
  catch (e) { if (!(e instanceof NoProviderError)) throw new HttpError(502, "ai_failed", "The AI provider request failed"); return { data: { narrative: r.summary.join(" "), engine: "data", note: "No AI provider configured: this narrative is composed directly from the report's data.", ...base } }; }
});
route.get("/reports/saved", { perm: "reports:read" }, async ({ ctx, db }) => ({ data: await db.select().from(schema.savedReports).where(eq(schema.savedReports.orgId, ctx.orgId)).orderBy(desc(schema.savedReports.createdAt)) }));
route.post("/reports/saved", { perm: "reports:export" }, async ({ req, ctx, db }) => { const b = await body(req, z.object({ kind: z.enum(kinds), name: z.string().min(2).max(120), params: z.record(z.string(), z.unknown()).default({}), schedule: z.enum(["daily", "weekly", "monthly"]).nullable().optional() })); const [r] = await db.insert(schema.savedReports).values({ orgId: ctx.orgId, workspaceId: ctx.workspaceId, kind: b.kind, name: b.name, params: b.params, schedule: b.schedule ?? null, createdBy: ctx.userId }).returning(); await audit(ctx, "report.saved", "report", r.id, { schedule: b.schedule }); return { data: r }; });
route.patch("/reports/saved/:id", { perm: "reports:export" }, async ({ req, ctx, db, params }) => { const b = await body(req, z.object({ name: z.string().min(2).max(120).optional(), schedule: z.enum(["daily", "weekly", "monthly"]).nullable().optional() })); await db.update(schema.savedReports).set(b).where(and(eq(schema.savedReports.id, params.id), eq(schema.savedReports.orgId, ctx.orgId))); await audit(ctx, "report.updated", "report", params.id, b); return { data: { ok: true } }; });
route.delete("/reports/saved/:id", { perm: "reports:export" }, async ({ ctx, db, params }) => { await db.delete(schema.savedReports).where(and(eq(schema.savedReports.id, params.id), eq(schema.savedReports.orgId, ctx.orgId))); await audit(ctx, "report.deleted", "report", params.id); return { data: { ok: true } }; });
route.post("/reports/saved/:id/run", { perm: "reports:read", rate: [30, 60_000] }, async ({ req, ctx, db, params }) => {
  const [s] = await db.select().from(schema.savedReports).where(and(eq(schema.savedReports.id, params.id), eq(schema.savedReports.orgId, ctx.orgId))); if (!s) throw notFound("Report"); const f = z.enum(["json", "xlsx", "pdf", "csv"]).parse(new URL(req.url).searchParams.get("format") ?? "json");
  await db.update(schema.savedReports).set({ lastRunAt: new Date() }).where(eq(schema.savedReports.id, s.id));
  return respondReport(ctx, { kind: s.kind as ReportKind, params: (s.params as Record<string, string>) ?? {}, format: f });
});

/* =============================== dashboard ============================== */
route.get("/dashboard", { perm: "documents:read" }, async ({ ctx, url }) => {
  const p = url.searchParams; const ws = p.get("workspaceId") ?? ctx.workspaceId; const days = Number(p.get("days") ?? 365); const range = p.get("from") ? { from: p.get("from")!, to: addDays(p.get("to") ?? today(), 1) } : defaultRange(days);
  const [k, sum, dist, recent, deadlines, wf, act, perf, recs] = await Promise.all([dashboardKpis(ctx, ws, range), executiveSummary(ctx, ws, range), riskDistribution(ctx, ws, range), recentDocuments(ctx, ws, 8), upcomingDeadlines(ctx, ws, Number(p.get("deadlineDays") ?? 90)), workflowActivity(ctx), recentActivity(ctx, 8), processingPerformance(ctx), recommendations(ctx, ws)]);
  const db = await getDb();
  const approvals = ctx.can("tasks:read") ? await db.select({ id: schema.approvals.id, title: schema.approvals.title, kind: schema.approvals.kind, createdAt: schema.approvals.createdAt, level: schema.approvals.currentLevel }).from(schema.approvals).where(and(eq(schema.approvals.orgId, ctx.orgId), eq(schema.approvals.status, "pending"))).orderBy(desc(schema.approvals.createdAt)).limit(6) : [];
  return { data: { industry: k.industry, range, kpis: k.kpis, summary: sum, riskDistribution: dist, recentDocuments: recent, pendingApprovals: approvals, workflowActivity: wf, deadlines, recommendations: recs, activity: act, performance: perf, sources: { kpis: "Live SQL counts over documents, findings, tasks, approvals and jobs in this workspace", summary: "Composed from the KPI values and recommendations (no LLM)", risk: "documents.risk_level (methodology fortiv-risk-v1)", performance: "documents.status and processing timestamps" } } };
});
route.get("/risk/deadlines", { perm: "documents:read" }, async ({ ctx, url }) => ({ data: await upcomingDeadlines(ctx, url.searchParams.get("workspaceId") ?? ctx.workspaceId, Number(url.searchParams.get("days") ?? 180)) }));

/* ================================ search ================================ */
route.get("/search", { perm: "documents:read", rate: [120, 60_000] }, async ({ ctx, db, url }) => {
  const q = (url.searchParams.get("q") ?? "").trim(); if (q.length < 2) return { data: [] }; const like = `%${q}%`; const groups: { type: string; label: string; items: { id: string; title: string; sub?: string; href: string }[] }[] = [];
  const D = schema.documents;
  const docs = await db.select({ id: D.id, name: D.name, t: D.docType, st: D.status }).from(D).where(and(docVisible(ctx), eq(D.isKnowledge, false), sql`${D.archivedAt} IS NULL`, or(ilike(D.name, like), sql`${D.id} IN (SELECT source_id FROM chunks WHERE org_id = ${ctx.orgId} AND source_type = 'document' AND to_tsvector('english', text) @@ plainto_tsquery('english', ${q}))`))).limit(6);
  if (docs.length) groups.push({ type: "documents", label: "Documents & contracts", items: docs.map((d) => ({ id: d.id, title: d.name, sub: `${d.t ?? "unclassified"} - ${d.st}`, href: `/documents/${d.id}` })) });
  if (ctx.can("entities:read")) {
    const [pp, pr, mm] = await Promise.all([db.select().from(schema.parties).where(and(eq(schema.parties.orgId, ctx.orgId), ilike(schema.parties.name, like))).limit(5), db.select().from(schema.properties).where(and(eq(schema.properties.orgId, ctx.orgId), or(ilike(schema.properties.name, like), ilike(schema.properties.address, like)))).limit(5), db.select().from(schema.matters).where(and(eq(schema.matters.orgId, ctx.orgId), ilike(schema.matters.title, like))).limit(5)]);
    if (pp.length) groups.push({ type: "clients", label: "Clients & parties", items: pp.map((x) => ({ id: x.id, title: x.name, sub: x.kind, href: `/entities/parties/${x.id}` })) });
    if (pr.length) groups.push({ type: "properties", label: "Properties", items: pr.map((x) => ({ id: x.id, title: x.name, sub: x.address, href: `/entities/properties/${x.id}` })) });
    if (mm.length) groups.push({ type: "matters", label: "Matters", items: mm.map((x) => ({ id: x.id, title: x.title, sub: x.status, href: `/entities/matters/${x.id}` })) });
  }
  if (ctx.can("tasks:read")) { const t = await db.select().from(schema.tasks).where(and(eq(schema.tasks.orgId, ctx.orgId), ilike(schema.tasks.title, like))).limit(5); if (t.length) groups.push({ type: "tasks", label: "Tasks", items: t.map((x) => ({ id: x.id, title: x.title, sub: x.status, href: "/tasks" })) }); }
  if (ctx.can("reports:read")) { const r = await db.select().from(schema.savedReports).where(and(eq(schema.savedReports.orgId, ctx.orgId), ilike(schema.savedReports.name, like))).limit(4); if (r.length) groups.push({ type: "reports", label: "Reports", items: r.map((x) => ({ id: x.id, title: x.name, sub: x.kind, href: "/reports" })) }); }
  const f = await db.select().from(schema.riskFindings).where(and(eq(schema.riskFindings.orgId, ctx.orgId), ilike(schema.riskFindings.title, like), sql`(${schema.riskFindings.documentId} IS NULL OR ${schema.riskFindings.documentId} IN (SELECT documents.id FROM documents WHERE ${docVisible(ctx)}))`)).limit(4);
  if (f.length) groups.push({ type: "findings", label: "Risk findings", items: f.map((x) => ({ id: x.id, title: x.title, sub: LEVEL_LABEL[x.level], href: x.documentId ? `/documents/${x.documentId}?tab=findings` : "/risk" })) });
  return { data: groups };
});

/* ============================ notifications ============================ */
route.get("/notifications", { }, async ({ ctx, db }) => { const rows = await db.select().from(schema.notifications).where(and(eq(schema.notifications.userId, ctx.userId), eq(schema.notifications.orgId, ctx.orgId))).orderBy(desc(schema.notifications.createdAt)).limit(30); return { data: rows, unread: rows.filter((r) => !r.readAt).length }; });
route.post("/notifications/read", { }, async ({ req, ctx, db }) => { const b = await body(req, z.object({ ids: z.array(z.string().uuid()).optional(), all: z.boolean().optional() })); await db.update(schema.notifications).set({ readAt: new Date() }).where(and(eq(schema.notifications.userId, ctx.userId), b.all ? undefined : inArray(schema.notifications.id, b.ids ?? []))); return { data: { ok: true } }; });

/* ================================= AI ================================== */
const scopeSchema = z.object({ documentId: z.string().uuid().optional(), subjectType: z.enum(["property", "matter", "loan", "party"]).optional(), subjectId: z.string().uuid().optional(), workspaceId: z.string().uuid().nullable().optional(), page: z.string().max(60).optional() });
route.post("/ai/chat", { perm: "ai:use", rate: [40, 60_000] }, async ({ req, ctx }) => { const b = await body(req, z.object({ sessionId: z.string().uuid().nullable().optional(), question: z.string().min(2).max(2000), scope: scopeSchema.optional() })); return { data: await ask(ctx, b) }; });
route.get("/ai/status", { perm: "ai:use" }, async ({ ctx }) => ({ data: { providers: await providerStatus(ctx.orgId) } }));
route.get("/ai/sessions", { perm: "ai:use" }, async ({ ctx, db }) => ({ data: await db.select().from(schema.aiSessions).where(and(eq(schema.aiSessions.orgId, ctx.orgId), eq(schema.aiSessions.userId, ctx.userId))).orderBy(desc(schema.aiSessions.createdAt)).limit(30) }));
route.get("/ai/sessions/:id", { perm: "ai:use" }, async ({ ctx, params }) => ({ data: await sessionMessages(ctx, params.id) }));
route.delete("/ai/sessions/:id", { perm: "ai:use" }, async ({ ctx, db, params }) => { await db.delete(schema.aiSessions).where(and(eq(schema.aiSessions.id, params.id), eq(schema.aiSessions.userId, ctx.userId), eq(schema.aiSessions.orgId, ctx.orgId))); return { data: { ok: true } }; });
route.post("/ai/actions/:id/confirm", { perm: "ai:execute" }, async ({ ctx, params }) => ({ data: await confirmAction(ctx, params.id, true) }));
route.post("/ai/actions/:id/reject", { perm: "ai:use" }, async ({ ctx, params }) => ({ data: await confirmAction(ctx, params.id, false) }));

/* ============================== integrations ============================= */
const publicView = (c: (typeof CONNECTORS)[number], row?: typeof schema.integrations.$inferSelect) => ({ id: c.id, name: c.name, category: c.category, description: c.description, auth: c.auth, fields: c.fields?.map((f) => ({ key: f.key, label: f.label, secret: !!f.secret, placeholder: f.placeholder })) ?? [], capabilities: c.capabilities,
  status: c.auth === "planned" ? "unavailable" : row?.status === "connected" ? "connected" : row?.status === "error" ? "error" : c.auth === "oauth2" && !oauthConfigured(c) ? "not_configured" : "disconnected", account: row?.account ?? null, scopes: row?.scopes ?? [], lastSyncAt: row?.lastSyncAt ?? null, lastError: row?.lastError ?? null,
  setupHint: c.auth === "oauth2" && !oauthConfigured(c) ? `Set ${c.oauth!.clientIdEnv} and ${c.oauth!.clientSecretEnv} on the server, with redirect URI ${redirectUri()}.` : c.auth === "planned" ? "This connector has not been built yet." : null });
route.get("/integrations", { perm: "integrations:manage" }, async ({ ctx, db }) => { const rows = await db.select().from(schema.integrations).where(eq(schema.integrations.orgId, ctx.orgId)); return { data: CONNECTORS.map((c) => publicView(c, rows.find((r) => r.provider === c.id))) }; });
route.get("/integrations/:id/logs", { perm: "integrations:manage" }, async ({ ctx, db, params }) => { const [row] = await db.select().from(schema.integrations).where(and(eq(schema.integrations.orgId, ctx.orgId), eq(schema.integrations.provider, params.id))); if (!row) return { data: [] }; return { data: await db.select().from(schema.integrationSyncLogs).where(eq(schema.integrationSyncLogs.integrationId, row.id)).orderBy(desc(schema.integrationSyncLogs.createdAt)).limit(30) }; });
async function saveConn(orgId: string, provider: string, patch: Partial<typeof schema.integrations.$inferInsert>) { const db = await getDb(); const [e] = await db.select().from(schema.integrations).where(and(eq(schema.integrations.orgId, orgId), eq(schema.integrations.provider, provider))); if (e) { await db.update(schema.integrations).set(patch).where(eq(schema.integrations.id, e.id)); return e.id; } const [n] = await db.insert(schema.integrations).values({ orgId, provider, ...patch }).returning(); return n.id; }
route.post("/integrations/:id/connect", { perm: "integrations:manage", rate: [20, 60_000] }, async ({ req, ctx, params }) => {
  const c = getConnector(params.id); if (!c) throw notFound("Connector"); if (c.auth === "planned") throw new HttpError(501, "not_available", "This connector has not been built yet.");
  if (c.auth === "oauth2") { if (!oauthConfigured(c)) throw new HttpError(412, "not_configured", `${c.name} OAuth is not configured on this server. Set ${c.oauth!.clientIdEnv} and ${c.oauth!.clientSecretEnv}.`); const u = new URL(c.oauth!.authUrl); u.search = new URLSearchParams({ client_id: process.env[c.oauth!.clientIdEnv]!, redirect_uri: redirectUri(), response_type: "code", scope: c.oauth!.scopes.join(" "), state: signState({ provider: c.id, orgId: ctx.orgId, userId: ctx.userId }), ...(c.oauth!.extraAuthParams ?? {}) }).toString(); return { data: { authUrl: u.toString() } }; }
  const cfg = await body(req, z.record(z.string(), z.string().max(2000))); for (const f of c.fields ?? []) if (!f.optional && !cfg[f.key]) throw new HttpError(400, "missing_field", `${f.label} is required`);
  const r = await c.test!(cfg); if (!r.ok) { await saveConn(ctx.orgId, c.id, { status: "error", lastError: r.error.slice(0, 500) }); await audit(ctx, "integration.connect_failed", "integration", c.id, { error: r.error.slice(0, 200) }); throw new HttpError(422, "connection_failed", `Could not connect to ${c.name}: ${r.error}`); }
  await saveConn(ctx.orgId, c.id, { status: "connected", account: r.account, scopes: r.scopes ?? [], secretCipher: encryptSecret(JSON.stringify(cfg)), lastError: null }); await audit(ctx, "integration.connected", "integration", c.id, { account: r.account }); return { data: { status: "connected", account: r.account } };
});
pub.get("/integrations/oauth/callback", { rate: [30, 60_000] }, async ({ req, url }) => {
  const ctx = await authFromToken(tokenFromCookieHeader(req.headers.get("cookie"))); const code = url.searchParams.get("code"), st = verifyState(url.searchParams.get("state") ?? "");
  const back = (q: string) => NextResponse.redirect(`${appUrl()}/integrations?${q}`);
  if (!ctx || !st || st.orgId !== ctx.orgId || st.userId !== ctx.userId || !code) return back("error=invalid_state");
  const c = getConnector(st.provider); if (!c?.oauth) return back("error=unknown_provider");
  try {
    const r = await fetch(c.oauth.tokenUrl, { method: "POST", signal: AbortSignal.timeout(15000), headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri(), client_id: process.env[c.oauth.clientIdEnv]!, client_secret: process.env[c.oauth.clientSecretEnv]! }) });
    if (!r.ok) throw new Error(`token exchange ${r.status}`); const t = (await r.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
    const account = await c.oauth.userInfo(t.access_token); const cfg: ConnectorConfig = { access_token: t.access_token, ...(t.refresh_token ? { refresh_token: t.refresh_token } : {}), expires_at: String(Date.now() + (t.expires_in ?? 3600) * 1000) };
    await saveConn(ctx.orgId, c.id, { status: "connected", account, scopes: c.oauth.scopes, secretCipher: encryptSecret(JSON.stringify(cfg)), lastError: null }); await audit(ctx, "integration.connected", "integration", c.id, { account }); return back(`connected=${c.id}`);
  } catch (e) { await saveConn(ctx.orgId, c.id, { status: "error", lastError: String(e instanceof Error ? e.message : e).slice(0, 300) }); return back(`error=${encodeURIComponent("connection_failed")}`); }
});
route.post("/integrations/:id/sync", { perm: "integrations:manage", rate: [10, 60_000] }, async ({ ctx, db, params }) => {
  const c = getConnector(params.id); if (!c) throw notFound("Connector"); const [row] = await db.select().from(schema.integrations).where(and(eq(schema.integrations.orgId, ctx.orgId), eq(schema.integrations.provider, c.id)));
  if (!row || row.status !== "connected" || !row.secretCipher) throw new HttpError(409, "not_connected", `${c.name} is not connected`);
  if (!c.listFiles && !c.importContacts) throw new HttpError(501, "sync_not_supported", `${c.name} supports connection checks only; import is not implemented for this connector.`);
  const log = async (status: string, message: string, n = 0) => { await db.insert(schema.integrationSyncLogs).values({ orgId: ctx.orgId, integrationId: row.id, status, message, itemsSynced: n }); await db.update(schema.integrations).set({ lastSyncAt: new Date(), lastError: status === "error" ? message : null, ...(status === "error" ? { status: "error" } : {}) }).where(eq(schema.integrations.id, row.id)); };
  try {
    let cfg = JSON.parse(decryptSecret(row.secretCipher)) as ConnectorConfig; const fresh = await refreshIfNeeded(c, cfg); if (fresh !== cfg) { cfg = fresh; await db.update(schema.integrations).set({ secretCipher: encryptSecret(JSON.stringify(cfg)) }).where(eq(schema.integrations.id, row.id)); }
    let n = 0, skipped = 0; const imported = new Set((row.config as { imported?: string[] }).imported ?? []);
    if (c.listFiles) { for (const f of (await c.listFiles(cfg)).slice(0, 10)) { if (imported.has(f.id)) { skipped++; continue; } try { await uploadDocument(ctx, { name: f.name, data: await f.download(), tags: [`imported:${c.id}`] }); imported.add(f.id); n++; } catch { skipped++; } } }
    if (c.importContacts) { for (const x of await c.importContacts(cfg)) { const [ex] = await db.select().from(schema.parties).where(and(eq(schema.parties.orgId, ctx.orgId), x.email ? eq(schema.parties.email, x.email) : eq(schema.parties.name, x.name))); if (ex) { skipped++; continue; } await db.insert(schema.parties).values({ orgId: ctx.orgId, workspaceId: ctx.workspaceId, kind: x.kind, name: x.name, email: x.email ?? null, meta: { source: c.id } }); n++; } }
    await db.update(schema.integrations).set({ config: { ...(row.config as object), imported: [...imported] } }).where(eq(schema.integrations.id, row.id)); await log("ok", `Imported ${n} item(s), skipped ${skipped} already present or unsupported`, n); await audit(ctx, "integration.synced", "integration", c.id, { imported: n, skipped }); return { data: { imported: n, skipped } };
  } catch (e) { const m = String(e instanceof Error ? e.message : e).slice(0, 400); await log("error", m); throw new HttpError(502, "sync_failed", `Sync failed: ${m}`); }
});
route.post("/integrations/:id/disconnect", { perm: "integrations:manage" }, async ({ ctx, db, params }) => { await db.update(schema.integrations).set({ status: "disconnected", account: null, secretCipher: null, scopes: [], lastError: null }).where(and(eq(schema.integrations.orgId, ctx.orgId), eq(schema.integrations.provider, params.id))); await audit(ctx, "integration.disconnected", "integration", params.id); return { data: { status: "disconnected" } }; });
export { sha256 };
