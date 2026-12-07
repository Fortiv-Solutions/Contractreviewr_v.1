import { and, asc, desc, eq, inArray, ilike, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { route } from "../router";
import { body, HttpError, notFound, query } from "../http";
import { schema } from "../db";
import { audit, notify } from "../audit";
import { docVisible, loadDoc, isAdminRole } from "../access";
import { addVersion, deleteDocument, reprocess, uploadDocument } from "../services/documents";
import { storage } from "../storage";
import { DOC_TYPES } from "../documents/classify";
import { recomputeDocumentRisk } from "../services/findings";

const RE_AGREEMENTS = ["sale_purchase_agreement", "builder_buyer_agreement", "lease_agreement", "lease_deed", "sale_deed", "development_agreement", "joint_venture_agreement", "brokerage_agreement", "vendor_contractor_agreement"];
const FIN_TYPES = ["bank_statement", "balance_sheet", "profit_loss", "cash_flow", "annual_report", "tax_return", "gst_document", "income_statement", "invoice", "audit_report", "financial_projection", "purchase_order", "payment_record"];
const D = schema.documents;

const SORTS: Record<string, SQL> = { name: sql`${D.name}`, created_at: sql`${D.createdAt}`, risk_score: sql`${D.riskScore}`, expiry_date: sql`${D.expiryDate}`, status: sql`${D.status}`, doc_type: sql`${D.docType}`, size: sql`${D.sizeBytes}` };

route.get("/documents", { perm: "documents:read" }, async ({ ctx, db, url }) => {
  const { p, limit, offset, q, sort, dir } = query(url);
  const conds: (SQL | undefined)[] = [docVisible(ctx), eq(D.isKnowledge, false)];
  const ws = p.get("all") === "1" ? null : p.get("workspaceId") ?? ctx.workspaceId;
  if (ws) conds.push(eq(D.workspaceId, ws));
  conds.push(p.get("archived") === "1" ? sql`${D.archivedAt} IS NOT NULL` : sql`${D.archivedAt} IS NULL`);
  if (q) conds.push(or(ilike(D.name, `%${q}%`), sql`${q.toLowerCase()} = ANY (SELECT lower(x) FROM unnest(${D.tags}) x)`, sql`${D.id} IN (SELECT source_id FROM chunks WHERE org_id = ${ctx.orgId} AND source_type = 'document' AND to_tsvector('english', text) @@ plainto_tsquery('english', ${q}))`));
  const status = p.get("status"); if (status) conds.push(inArray(D.status, status.split(",") as ("processed")[]));
  const type = p.get("type");
  if (type === "agreements") conds.push(inArray(D.docType, RE_AGREEMENTS)); else if (type === "financial") conds.push(inArray(D.docType, FIN_TYPES)); else if (type) conds.push(inArray(D.docType, type.split(",")));
  const review = p.get("review"); if (review === "pending") conds.push(sql`${D.status} = 'processed' AND ${D.reviewStatus} IN ('not_started','in_review','changes_requested')`); else if (review) conds.push(inArray(D.reviewStatus, review.split(",") as ("approved")[]));
  const risk = p.get("risk"); if (risk === "high") conds.push(sql`${D.riskLevel} IN ('critical','high')`); else if (risk === "unrated") conds.push(sql`${D.riskLevel} IS NULL`); else if (risk) conds.push(inArray(D.riskLevel, risk.split(",") as ("high")[]));
  for (const [k, col] of [["folderId", D.folderId], ["partyId", D.partyId], ["propertyId", D.propertyId], ["matterId", D.matterId], ["loanId", D.loanId], ["ownerId", D.ownerId]] as const) { const v = p.get(k); if (v) conds.push(v === "none" ? sql`${col} IS NULL` : eq(col, v)); }
  if (p.get("tag")) conds.push(sql`${p.get("tag")} = ANY (${D.tags})`);
  if (p.get("from")) conds.push(sql`${D.createdAt} >= ${p.get("from")}`); if (p.get("to")) conds.push(sql`${D.createdAt} < ${p.get("to")}::date + 1`);
  if (p.get("expiringDays")) conds.push(sql`${D.expiryDate} BETWEEN current_date AND current_date + ${Number(p.get("expiringDays"))}::int`);
  const where = and(...conds);
  const order = (SORTS[sort] ?? SORTS.created_at); const ord = dir === "asc" ? asc(order) : desc(order);
  const rows = await db.select({ d: D, owner: schema.users.name, party: schema.parties.name, property: schema.properties.name, matter: schema.matters.title })
    .from(D).leftJoin(schema.users, eq(schema.users.id, D.ownerId)).leftJoin(schema.parties, eq(schema.parties.id, D.partyId)).leftJoin(schema.properties, eq(schema.properties.id, D.propertyId)).leftJoin(schema.matters, eq(schema.matters.id, D.matterId))
    .where(where).orderBy(ord, desc(D.createdAt)).limit(limit).offset(offset);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(D).where(where);
  // Processing count ignores the visible filters, so the list keeps refreshing even when the current filter hides the documents in progress.
  const [{ pending }] = await db.select({ pending: sql<number>`count(*)::int` }).from(D).where(and(docVisible(ctx), eq(D.isKnowledge, false), inArray(D.status, ["uploaded", "processing"]), ws ? eq(D.workspaceId, ws) : undefined));
  return { data: rows.map((r) => ({ ...r.d, ownerName: r.owner, partyName: r.party, propertyName: r.property, matterTitle: r.matter })), page: { total: n, limit, offset, pending } };
});

route.get("/documents/meta", { perm: "documents:read" }, async ({ ctx, db }) => {
  const [folders, parties, properties, matters, members] = await Promise.all([
    db.select().from(schema.folders).where(eq(schema.folders.orgId, ctx.orgId)).orderBy(schema.folders.name),
    db.select({ id: schema.parties.id, name: schema.parties.name, kind: schema.parties.kind }).from(schema.parties).where(eq(schema.parties.orgId, ctx.orgId)).orderBy(schema.parties.name),
    db.select({ id: schema.properties.id, name: schema.properties.name }).from(schema.properties).where(eq(schema.properties.orgId, ctx.orgId)).orderBy(schema.properties.name),
    db.select({ id: schema.matters.id, name: schema.matters.title }).from(schema.matters).where(eq(schema.matters.orgId, ctx.orgId)).orderBy(schema.matters.title),
    db.select({ id: schema.users.id, name: schema.users.name }).from(schema.memberships).innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId)).where(eq(schema.memberships.orgId, ctx.orgId)),
  ]);
  const loans = await db.select({ id: schema.loanApplications.id, name: sql<string>`coalesce(${schema.parties.name}, 'Loan') || ' - ' || coalesce(${schema.loanApplications.productType}, '')` }).from(schema.loanApplications).leftJoin(schema.parties, eq(schema.parties.id, schema.loanApplications.borrowerId)).where(eq(schema.loanApplications.orgId, ctx.orgId));
  const tags = await db.execute(sql`SELECT DISTINCT unnest(tags) t FROM documents WHERE org_id = ${ctx.orgId} ORDER BY 1 LIMIT 100`);
  return { data: { folders, parties, properties, matters, loans, members, tags: (tags.rows as { t: string }[]).map((r) => r.t), docTypes: DOC_TYPES.map((d) => ({ id: d.id, label: d.label, industries: d.industries })) } };
});

route.post("/documents", { perm: "documents:write", rate: [60, 60_000] }, async ({ req, ctx }) => {
  let form: FormData;
  try { form = await req.formData(); } catch { throw new HttpError(400, "bad_request", "Expected multipart/form-data"); }
  const files = form.getAll("files").filter((f): f is File => typeof f !== "string");
  if (!files.length) throw new HttpError(400, "no_files", "Choose at least one file");
  if (files.length > 20) throw new HttpError(400, "too_many", "Upload at most 20 files at a time");
  const f = (k: string) => { const v = form.get(k); return typeof v === "string" && v ? v : null; };
  const results: { name: string; ok: boolean; documentId?: string; error?: string; code?: string; duplicateOf?: string | null }[] = [];
  for (const file of files) {
    try {
      const r = await uploadDocument(ctx, { name: file.name, data: Buffer.from(await file.arrayBuffer()), workspaceId: f("workspaceId"), folderId: f("folderId"), partyId: f("partyId"), propertyId: f("propertyId"), matterId: f("matterId"), loanId: f("loanId"), docType: f("docType"), tags: (f("tags") ?? "").split(",").map((t) => t.trim()).filter(Boolean), allowDuplicate: f("allowDuplicate") === "1", restricted: f("restricted") === "1" });
      results.push({ name: file.name, ok: true, documentId: r.document.id, duplicateOf: r.duplicateOf });
    } catch (e) { results.push({ name: file.name, ok: false, error: e instanceof Error ? e.message : "Upload failed", code: e instanceof HttpError ? e.code : "error" }); }
  }
  return { data: results };
});

route.post("/documents/bulk", { perm: "documents:write" }, async ({ req, ctx, db }) => {
  const b = await body(req, z.object({ ids: z.array(z.string().uuid()).min(1).max(200), action: z.enum(["archive", "unarchive", "delete", "tag", "untag", "assign", "set_review", "move", "reprocess"]), value: z.string().max(200).optional() }));
  if (b.action === "delete" && !ctx.can("documents:delete")) throw new HttpError(403, "forbidden", "You do not have permission to delete documents");
  const docs = await db.select().from(D).where(and(docVisible(ctx), inArray(D.id, b.ids)));
  let done = 0;
  for (const d of docs) {
    if (b.action === "archive") await db.update(D).set({ archivedAt: new Date() }).where(eq(D.id, d.id));
    else if (b.action === "unarchive") await db.update(D).set({ archivedAt: null }).where(eq(D.id, d.id));
    else if (b.action === "delete") await deleteDocument(ctx, d.id);
    else if (b.action === "tag" && b.value) await db.update(D).set({ tags: Array.from(new Set([...d.tags, b.value])) }).where(eq(D.id, d.id));
    else if (b.action === "untag" && b.value) await db.update(D).set({ tags: d.tags.filter((t) => t !== b.value) }).where(eq(D.id, d.id));
    else if (b.action === "assign" && b.value) { const [m] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), eq(schema.memberships.userId, b.value))); if (!m) throw new HttpError(400, "bad_assignee", "Assignee is not a member"); await db.update(D).set({ ownerId: b.value, reviewStatus: "in_review" }).where(eq(D.id, d.id)); await notify(ctx.orgId, b.value, `Document assigned: ${d.name}`, undefined, `/documents/${d.id}`); }
    else if (b.action === "set_review" && b.value) await db.update(D).set({ reviewStatus: b.value as "approved" }).where(eq(D.id, d.id));
    else if (b.action === "move") await db.update(D).set({ folderId: b.value || null }).where(eq(D.id, d.id));
    else if (b.action === "reprocess") await reprocess(ctx, d.id);
    else continue;
    done++;
  }
  await audit(ctx, `document.bulk_${b.action}`, "document", null, { count: done, ids: docs.map((d) => d.id).slice(0, 50) });
  return { data: { requested: b.ids.length, processed: done } };
});

route.get("/documents/:id", { perm: "documents:read" }, async ({ ctx, db, params }) => {
  const d = await loadDoc(ctx, params.id);
  const [stages, versions, owner, party, jobs] = await Promise.all([
    db.select().from(schema.processingStages).where(eq(schema.processingStages.documentId, d.id)).orderBy(schema.processingStages.position),
    db.select({ version: schema.documentVersions.version, fileName: schema.documentVersions.fileName, sizeBytes: schema.documentVersions.sizeBytes, createdAt: schema.documentVersions.createdAt, uploadedBy: schema.users.name }).from(schema.documentVersions).leftJoin(schema.users, eq(schema.users.id, schema.documentVersions.uploadedBy)).where(eq(schema.documentVersions.documentId, d.id)).orderBy(desc(schema.documentVersions.version)),
    d.ownerId ? db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(eq(schema.users.id, d.ownerId)) : Promise.resolve([]),
    d.partyId ? db.select({ id: schema.parties.id, name: schema.parties.name }).from(schema.parties).where(eq(schema.parties.id, d.partyId)) : Promise.resolve([]),
    db.select({ id: schema.jobs.id, status: schema.jobs.status, attempts: schema.jobs.attempts, maxAttempts: schema.jobs.maxAttempts, lastError: schema.jobs.lastError }).from(schema.jobs).where(and(eq(schema.jobs.orgId, ctx.orgId), eq(schema.jobs.type, "document.process"), sql`${schema.jobs.payload}->>'documentId' = ${d.id}`)).orderBy(desc(schema.jobs.createdAt)).limit(1),
  ]);
  return { data: { ...d, stages, versions, owner: owner[0] ?? null, party: party[0] ?? null, job: jobs[0] ?? null } };
});

route.get("/documents/:id/pages", { perm: "documents:read" }, async ({ ctx, db, params, url }) => {
  const d = await loadDoc(ctx, params.id); const from = Number(url.searchParams.get("from") ?? 1), to = Number(url.searchParams.get("to") ?? from + 49);
  const rows = await db.select({ pageNumber: schema.documentPages.pageNumber, text: schema.documentPages.text, extraction: schema.documentPages.extraction, confidence: schema.documentPages.confidence }).from(schema.documentPages).where(and(eq(schema.documentPages.documentId, d.id), eq(schema.documentPages.version, d.currentVersion), sql`${schema.documentPages.pageNumber} BETWEEN ${from} AND ${to}`)).orderBy(schema.documentPages.pageNumber);
  return { data: rows, pageCount: d.pageCount };
});
route.get("/documents/:id/entities", { perm: "documents:read" }, async ({ ctx, db, params }) => { const d = await loadDoc(ctx, params.id); return { data: await db.select().from(schema.extractedEntities).where(eq(schema.extractedEntities.documentId, d.id)).orderBy(schema.extractedEntities.kind, schema.extractedEntities.label) }; });
route.get("/documents/:id/clauses", { perm: "documents:read" }, async ({ ctx, db, params }) => {
  const d = await loadDoc(ctx, params.id);
  const clauses = await db.select().from(schema.extractedClauses).where(eq(schema.extractedClauses.documentId, d.id)).orderBy(schema.extractedClauses.page, schema.extractedClauses.charStart);
  const findings = await db.select().from(schema.riskFindings).where(eq(schema.riskFindings.documentId, d.id));
  return { data: clauses.map((c) => ({ ...c, findings: findings.filter((f) => f.clauseId === c.id) })) };
});
route.post("/documents/:id/entities/:eid/verify", { perm: "documents:write" }, async ({ req, ctx, db, params }) => {
  const d = await loadDoc(ctx, params.id); const { verified, value } = await body(req, z.object({ verified: z.boolean(), value: z.string().max(1000).optional() }));
  await db.update(schema.extractedEntities).set({ userVerified: verified, ...(verified ? { verification: "verified" as const } : {}), ...(value !== undefined ? { value } : {}) }).where(and(eq(schema.extractedEntities.id, params.eid), eq(schema.extractedEntities.documentId, d.id)));
  await audit(ctx, verified ? "entity.verified" : "entity.unverified", "extracted_entity", params.eid, { documentId: d.id, edited: value !== undefined }); return { data: { ok: true } };
});

route.get("/documents/:id/file", { perm: "documents:read" }, async ({ ctx, db, params, url }) => {
  const d = await loadDoc(ctx, params.id); const ver = Number(url.searchParams.get("version") ?? d.currentVersion);
  const [v] = await db.select().from(schema.documentVersions).where(and(eq(schema.documentVersions.documentId, d.id), eq(schema.documentVersions.version, ver)));
  if (!v) throw notFound("Version");
  const buf = await storage.get(v.storageKey); const inline = url.searchParams.get("inline") === "1" && v.mimeType === "pdf";
  await audit(ctx, "document.downloaded", "document", d.id, { version: ver });
  const type = v.mimeType === "pdf" ? "application/pdf" : v.mimeType === "image" ? "image/png" : "application/octet-stream";
  return new Response(new Uint8Array(buf), { headers: { "content-type": type, "content-disposition": `${inline ? "inline" : "attachment"}; filename="${encodeURIComponent(v.fileName)}"`, "x-content-type-options": "nosniff", "cache-control": "private, no-store" } });
});

route.post("/documents/:id/versions", { perm: "documents:write", rate: [30, 60_000] }, async ({ req, ctx, params }) => {
  const d = await loadDoc(ctx, params.id, "documents:write"); const form = await req.formData(); const f = form.get("file");
  if (!f || typeof f === "string") throw new HttpError(400, "no_file", "Choose a file");
  return { data: await addVersion(ctx, d.id, { name: f.name, data: Buffer.from(await f.arrayBuffer()) }) };
});
route.post("/documents/:id/reprocess", { perm: "documents:write" }, async ({ ctx, params }) => { const d = await loadDoc(ctx, params.id); const j = await reprocess(ctx, d.id); return { data: { jobId: j.id } }; });

route.patch("/documents/:id", { perm: "documents:write" }, async ({ req, ctx, db, params }) => {
  const d = await loadDoc(ctx, params.id);
  const b = await body(req, z.object({ name: z.string().min(1).max(200).optional(), docType: z.string().max(60).nullable().optional(), tags: z.array(z.string().max(40)).max(20).optional(), folderId: z.string().uuid().nullable().optional(), ownerId: z.string().uuid().nullable().optional(),
    expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), reviewStatus: z.enum(["not_started", "in_review", "approved", "rejected", "changes_requested"]).optional(), restricted: z.boolean().optional(),
    partyId: z.string().uuid().nullable().optional(), propertyId: z.string().uuid().nullable().optional(), matterId: z.string().uuid().nullable().optional(), loanId: z.string().uuid().nullable().optional(), archived: z.boolean().optional() }));
  if (b.restricted !== undefined && !isAdminRole(ctx.role) && d.ownerId !== ctx.userId) throw new HttpError(403, "forbidden", "Only the owner or an admin can change visibility");
  const { archived, docType, ...rest } = b;
  const set: Record<string, unknown> = { ...rest, updatedAt: new Date() };
  if (archived !== undefined) set.archivedAt = archived ? new Date() : null;
  if (docType !== undefined) { set.docType = docType; set.docTypeConfidence = docType ? 1 : null; }
  if (b.ownerId) { const [m] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), eq(schema.memberships.userId, b.ownerId))); if (!m) throw new HttpError(400, "bad_owner", "Owner must be a member"); }
  for (const [k, t] of [["partyId", schema.parties], ["propertyId", schema.properties], ["matterId", schema.matters], ["loanId", schema.loanApplications]] as const) { const v = b[k]; if (v) { const [r] = await db.select({ o: t.orgId }).from(t as typeof schema.parties).where(eq((t as typeof schema.parties).id, v)); if (r?.o !== ctx.orgId) throw new HttpError(400, "bad_link", "Linked record not found"); } }
  await db.update(D).set(set).where(eq(D.id, d.id));
  if (b.reviewStatus && b.reviewStatus !== d.reviewStatus) { await audit(ctx, "document.review_status", "document", d.id, { from: d.reviewStatus, to: b.reviewStatus }); }
  else await audit(ctx, "document.updated", "document", d.id, { fields: Object.keys(b) });
  if (b.ownerId && b.ownerId !== d.ownerId && b.ownerId !== ctx.userId) await notify(ctx.orgId, b.ownerId, `Document assigned: ${d.name}`, undefined, `/documents/${d.id}`);
  return { data: { ok: true } };
});
route.delete("/documents/:id", { perm: "documents:delete" }, async ({ ctx, params }) => { const d = await loadDoc(ctx, params.id); await deleteDocument(ctx, d.id); return { data: { ok: true } }; });

/* ---- sharing, comments, links */
route.get("/documents/:id/shares", { perm: "documents:read" }, async ({ ctx, db, params }) => { const d = await loadDoc(ctx, params.id); return { data: await db.select({ userId: schema.documentShares.userId, permission: schema.documentShares.permission, name: schema.users.name, email: schema.users.email }).from(schema.documentShares).innerJoin(schema.users, eq(schema.users.id, schema.documentShares.userId)).where(eq(schema.documentShares.documentId, d.id)) }; });
route.post("/documents/:id/shares", { perm: "documents:share" }, async ({ req, ctx, db, params }) => {
  const d = await loadDoc(ctx, params.id); const b = await body(req, z.object({ userId: z.string().uuid(), permission: z.enum(["view", "edit"]).default("view") }));
  const [m] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), eq(schema.memberships.userId, b.userId))); if (!m) throw new HttpError(400, "bad_user", "User is not a member of this organization");
  await db.insert(schema.documentShares).values({ documentId: d.id, userId: b.userId, orgId: ctx.orgId, permission: b.permission }).onConflictDoUpdate({ target: [schema.documentShares.documentId, schema.documentShares.userId], set: { permission: b.permission } });
  await notify(ctx.orgId, b.userId, `Document shared with you: ${d.name}`, undefined, `/documents/${d.id}`); await audit(ctx, "document.shared", "document", d.id, b); return { data: { ok: true } };
});
route.delete("/documents/:id/shares/:userId", { perm: "documents:share" }, async ({ ctx, db, params }) => { const d = await loadDoc(ctx, params.id); await db.delete(schema.documentShares).where(and(eq(schema.documentShares.documentId, d.id), eq(schema.documentShares.userId, params.userId))); await audit(ctx, "document.unshared", "document", d.id, { userId: params.userId }); return { data: { ok: true } }; });
route.get("/documents/:id/comments", { perm: "documents:read" }, async ({ ctx, db, params }) => { const d = await loadDoc(ctx, params.id); return { data: await db.select({ c: schema.documentComments, user: schema.users.name }).from(schema.documentComments).leftJoin(schema.users, eq(schema.users.id, schema.documentComments.userId)).where(eq(schema.documentComments.documentId, d.id)).orderBy(schema.documentComments.createdAt).then((r) => r.map((x) => ({ ...x.c, userName: x.user }))) }; });
route.post("/documents/:id/comments", { perm: "documents:read" }, async ({ req, ctx, db, params }) => {
  const d = await loadDoc(ctx, params.id); const b = await body(req, z.object({ body: z.string().min(1).max(4000), page: z.number().int().positive().nullable().optional(), quote: z.string().max(1000).nullable().optional(), kind: z.enum(["comment", "annotation"]).default("comment") }));
  const [c] = await db.insert(schema.documentComments).values({ orgId: ctx.orgId, documentId: d.id, userId: ctx.userId, ...b, page: b.page ?? null, quote: b.quote ?? null }).returning();
  await audit(ctx, b.kind === "annotation" ? "document.annotated" : "document.commented", "document", d.id); if (d.ownerId && d.ownerId !== ctx.userId) await notify(ctx.orgId, d.ownerId, `New ${b.kind} on ${d.name}`, b.body.slice(0, 120), `/documents/${d.id}`);
  return { data: c };
});
route.delete("/documents/:id/comments/:cid", { perm: "documents:read" }, async ({ ctx, db, params }) => { const d = await loadDoc(ctx, params.id); const [c] = await db.select().from(schema.documentComments).where(and(eq(schema.documentComments.id, params.cid), eq(schema.documentComments.documentId, d.id))); if (!c) throw notFound("Comment"); if (c.userId !== ctx.userId && !isAdminRole(ctx.role)) throw new HttpError(403, "forbidden", "You can only delete your own comments"); await db.delete(schema.documentComments).where(eq(schema.documentComments.id, c.id)); return { data: { ok: true } }; });

/* ---- folders */
route.get("/folders", { perm: "documents:read" }, async ({ ctx, db }) => ({ data: await db.select().from(schema.folders).where(eq(schema.folders.orgId, ctx.orgId)).orderBy(schema.folders.name) }));
route.post("/folders", { perm: "documents:write" }, async ({ req, ctx, db }) => {
  const b = await body(req, z.object({ name: z.string().min(1).max(100), parentId: z.string().uuid().nullable().optional(), workspaceId: z.string().uuid().nullable().optional() }));
  const [f] = await db.insert(schema.folders).values({ orgId: ctx.orgId, name: b.name, parentId: b.parentId ?? null, workspaceId: b.workspaceId ?? ctx.workspaceId }).returning(); await audit(ctx, "folder.created", "folder", f.id); return { data: f };
});
route.patch("/folders/:id", { perm: "documents:write" }, async ({ req, ctx, db, params }) => { const b = await body(req, z.object({ name: z.string().min(1).max(100) })); await db.update(schema.folders).set({ name: b.name }).where(and(eq(schema.folders.id, params.id), eq(schema.folders.orgId, ctx.orgId))); return { data: { ok: true } }; });
route.delete("/folders/:id", { perm: "documents:delete" }, async ({ ctx, db, params }) => { await db.delete(schema.folders).where(and(eq(schema.folders.id, params.id), eq(schema.folders.orgId, ctx.orgId))); await audit(ctx, "folder.deleted", "folder", params.id); return { data: { ok: true } }; });
export { recomputeDocumentRisk };
