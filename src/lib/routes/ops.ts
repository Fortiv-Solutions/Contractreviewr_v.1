import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { route } from "../router";
import { body, HttpError, notFound, query, forbidden } from "../http";
import { schema } from "../db";
import { audit, notify } from "../audit";
import { docVisible, loadDoc, isAdminRole } from "../access";
import { emit } from "../events";
import { resumeAfterApproval, runWorkflow, TRIGGERS, validateGraph, type Graph } from "../workflow/engine";
import { retryJob } from "../jobs/queue";
import { complete, completeJson, NoProviderError } from "../ai/provider";
import { addDays, today, fmtDate } from "../dates";
import { docTypeLabel } from "../documents/classify";
import { isRole } from "../auth/permissions";

/* ============================ entities ============================ */
const ENT = { parties: schema.parties, properties: schema.properties, matters: schema.matters } as const;
type EntKey = keyof typeof ENT; const entKey = (s: string): EntKey => { if (!(s in ENT)) throw notFound("Entity type"); return s as EntKey; };
const docCol = { parties: schema.documents.partyId, properties: schema.documents.propertyId, matters: schema.documents.matterId } as const;
const partyBody = z.object({ kind: z.string().min(2).max(30), name: z.string().min(2).max(160), email: z.string().email().nullable().optional(), phone: z.string().max(40).nullable().optional(), notes: z.string().max(4000).nullable().optional(), meta: z.record(z.string(), z.unknown()).optional(), workspaceId: z.string().uuid().nullable().optional() });
const propertyBody = z.object({ name: z.string().min(2).max(160), address: z.string().min(3).max(300), city: z.string().max(80).nullable().optional(), propertyType: z.string().max(60).nullable().optional(), areaSqft: z.number().int().positive().nullable().optional(), developerId: z.string().uuid().nullable().optional(), status: z.string().max(30).optional(), valueInr: z.number().nonnegative().nullable().optional(), workspaceId: z.string().uuid().nullable().optional() });
const matterBody = z.object({ title: z.string().min(2).max(200), clientId: z.string().uuid().nullable().optional(), matterType: z.string().max(60).nullable().optional(), status: z.string().max(30).optional(), leadId: z.string().uuid().nullable().optional(), openedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), workspaceId: z.string().uuid().nullable().optional() });
const bodies = { parties: partyBody, properties: propertyBody, matters: matterBody } as const;

route.get("/entities/:type", { perm: "entities:read" }, async ({ ctx, db, params, url }) => {
  const k = entKey(params.type); const { p, limit, offset, q } = query(url); const t = ENT[k]; const ws = p.get("all") === "1" ? null : p.get("workspaceId") ?? ctx.workspaceId;
  const nameCol = k === "matters" ? schema.matters.title : (t as typeof schema.parties).name;
  const conds: (SQL | undefined)[] = [eq(t.orgId, ctx.orgId), ws ? or(eq(t.workspaceId, ws), sql`${t.workspaceId} IS NULL`) : undefined, q ? ilike(nameCol, `%${q}%`) : undefined, k === "parties" && p.get("kind") ? eq(schema.parties.kind, p.get("kind")!) : undefined, k === "parties" && p.get("kinds") ? inArray(schema.parties.kind, p.get("kinds")!.split(",")) : undefined, k !== "parties" && p.get("status") ? eq((t as typeof schema.matters).status, p.get("status")!) : undefined];
  const rows = await db.select({ e: t, docs: sql<number>`(SELECT count(*)::int FROM documents d WHERE ${docCol[k]} = ${t.id} AND d.archived_at IS NULL)`, risk: sql<number>`(SELECT count(*)::int FROM documents d WHERE ${docCol[k]} = ${t.id} AND d.risk_level IN ('critical','high') AND d.archived_at IS NULL)` }).from(t as typeof schema.parties).where(and(...conds)).orderBy(desc(t.createdAt)).limit(limit).offset(offset);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(t as typeof schema.parties).where(and(...conds));
  return { data: rows.map((r) => ({ ...r.e, documentCount: r.docs, highRiskDocs: r.risk })), page: { total: n, limit, offset } };
});
route.post("/entities/:type", { perm: "entities:write" }, async ({ req, ctx, db, params }) => {
  const k = entKey(params.type); const b = await body(req, bodies[k] as z.ZodTypeAny) as Record<string, unknown>; const t = ENT[k];
  const values = { ...b, orgId: ctx.orgId, workspaceId: (b.workspaceId as string) ?? ctx.workspaceId, ...(typeof b.valueInr === "number" ? { valueInr: String(b.valueInr) } : {}) };
  const [r] = await db.insert(t as typeof schema.parties).values(values as never).returning(); await audit(ctx, `${k.slice(0, -1)}.created`, k, r.id); return { data: r };
});
route.get("/entities/:type/:id", { perm: "entities:read" }, async ({ ctx, db, params }) => {
  const k = entKey(params.type); const t = ENT[k];
  const [e] = await db.select().from(t as typeof schema.parties).where(and(eq(t.id, params.id), eq(t.orgId, ctx.orgId))); if (!e) throw notFound("Record");
  const docs = await db.select({ id: schema.documents.id, name: schema.documents.name, docType: schema.documents.docType, status: schema.documents.status, riskLevel: schema.documents.riskLevel, riskScore: schema.documents.riskScore, expiryDate: schema.documents.expiryDate, createdAt: schema.documents.createdAt }).from(schema.documents).where(and(docVisible(ctx), eq(docCol[k], params.id), sql`${schema.documents.archivedAt} IS NULL`)).orderBy(desc(schema.documents.createdAt));
  const ids = docs.map((d) => d.id);
  const notes = await db.select({ n: schema.entityNotes, u: schema.users.name }).from(schema.entityNotes).leftJoin(schema.users, eq(schema.users.id, schema.entityNotes.userId)).where(and(eq(schema.entityNotes.entityType, k), eq(schema.entityNotes.entityId, params.id))).orderBy(desc(schema.entityNotes.createdAt));
  const tasks = await db.select().from(schema.tasks).where(and(eq(schema.tasks.orgId, ctx.orgId), or(and(eq(schema.tasks.subjectType, k), eq(schema.tasks.subjectId, params.id)), ids.length ? and(eq(schema.tasks.subjectType, "document"), inArray(schema.tasks.subjectId, ids)) : undefined))).orderBy(desc(schema.tasks.createdAt)).limit(30);
  const audits = await db.select().from(schema.auditLogs).where(and(eq(schema.auditLogs.orgId, ctx.orgId), or(and(eq(schema.auditLogs.entityType, k), eq(schema.auditLogs.entityId, params.id)), ids.length ? inArray(schema.auditLogs.entityId, ids) : undefined))).orderBy(desc(schema.auditLogs.createdAt)).limit(40);
  const findings = ids.length ? await db.select({ level: schema.riskFindings.level, n: sql<number>`count(*)::int` }).from(schema.riskFindings).where(and(inArray(schema.riskFindings.documentId, ids), sql`${schema.riskFindings.status} NOT IN ('accepted','resolved')`)).groupBy(schema.riskFindings.level) : [];
  const nm = (e as { name?: string; title?: string }).name ?? (e as { title?: string }).title;
  const hi = findings.filter((f) => f.level === "critical" || f.level === "high").reduce((s, f) => s + f.n, 0);
  const exp = docs.filter((d) => d.expiryDate && d.expiryDate >= today()).sort((a, b) => a.expiryDate!.localeCompare(b.expiryDate!))[0];
  const summary = `${nm}: ${docs.length} linked document(s) (${docs.filter((d) => d.status === "processed").length} processed). ${findings.length ? `${findings.reduce((s, f) => s + f.n, 0)} open finding(s), ${hi} critical/high.` : "No open findings."} ${exp ? `Next expiry: ${exp.name} on ${fmtDate(exp.expiryDate)}.` : ""} ${tasks.filter((x) => !["done", "cancelled"].includes(x.status)).length} open task(s). Generated from stored records.`;
  return { data: { entity: e, documents: docs.map((d) => ({ ...d, typeLabel: docTypeLabel(d.docType) })), notes: notes.map((x) => ({ ...x.n, userName: x.u })), tasks, timeline: audits, summary, findings, access: "Visibility follows each linked document's permissions; this record is visible to roles with entities:read." } };
});
route.patch("/entities/:type/:id", { perm: "entities:write" }, async ({ req, ctx, db, params }) => {
  const k = entKey(params.type); const t = ENT[k]; const b = await body(req, (bodies[k] as z.ZodObject<z.ZodRawShape>).partial()) as Record<string, unknown>;
  await db.update(t as typeof schema.parties).set({ ...b, ...(typeof b.valueInr === "number" ? { valueInr: String(b.valueInr) } : {}) } as never).where(and(eq(t.id, params.id), eq(t.orgId, ctx.orgId))); await audit(ctx, `${k.slice(0, -1)}.updated`, k, params.id, { fields: Object.keys(b) }); return { data: { ok: true } };
});
route.delete("/entities/:type/:id", { perm: "entities:write" }, async ({ ctx, db, params }) => { const k = entKey(params.type); const t = ENT[k]; await db.delete(t as typeof schema.parties).where(and(eq(t.id, params.id), eq(t.orgId, ctx.orgId))); await audit(ctx, `${k.slice(0, -1)}.deleted`, k, params.id); return { data: { ok: true } }; });
route.post("/entities/:type/:id/notes", { perm: "entities:write" }, async ({ req, ctx, db, params }) => { const k = entKey(params.type); const t = ENT[k]; const [e] = await db.select({ id: t.id }).from(t as typeof schema.parties).where(and(eq(t.id, params.id), eq(t.orgId, ctx.orgId))); if (!e) throw notFound("Record"); const b = await body(req, z.object({ body: z.string().min(1).max(4000) })); const [n] = await db.insert(schema.entityNotes).values({ orgId: ctx.orgId, entityType: k, entityId: params.id, userId: ctx.userId, body: b.body }).returning(); await audit(ctx, "entity.note_added", k, params.id); return { data: n }; });

/* ============================== tasks ============================== */
const T = schema.tasks;
const taskBody = z.object({ title: z.string().min(2).max(200), description: z.string().max(4000).nullable().optional(), priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"), assigneeId: z.string().uuid().nullable().optional(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), remindAt: z.string().datetime().nullable().optional(), subjectType: z.string().max(30).nullable().optional(), subjectId: z.string().uuid().nullable().optional(), status: z.enum(["todo", "in_progress", "blocked", "done", "cancelled"]).optional() });
async function checkAssignee(ctx: { orgId: string }, id: string | null | undefined) { if (!id) return; const db = await (await import("../db")).getDb(); const [m] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), eq(schema.memberships.userId, id))); if (!m) throw new HttpError(400, "bad_assignee", "Assignee must be a member of this organization"); }

route.get("/tasks", { perm: "tasks:read" }, async ({ ctx, db, url }) => {
  const { p, limit, offset, q } = query(url);
  const conds: (SQL | undefined)[] = [eq(T.orgId, ctx.orgId), p.get("mine") === "1" ? eq(T.assigneeId, ctx.userId) : undefined, p.get("assignee") ? eq(T.assigneeId, p.get("assignee")!) : undefined, p.get("status") === "open" ? sql`${T.status} NOT IN ('done','cancelled')` : p.get("status") ? inArray(T.status, p.get("status")!.split(",") as ("todo")[]) : undefined, p.get("priority") ? inArray(T.priority, p.get("priority")!.split(",")) : undefined, p.get("source") ? eq(T.source, p.get("source")!) : undefined, q ? ilike(T.title, `%${q}%`) : undefined, p.get("overdue") === "1" ? sql`${T.dueDate} < current_date AND ${T.status} NOT IN ('done','cancelled')` : undefined, p.get("subjectId") ? eq(T.subjectId, p.get("subjectId")!) : undefined];
  const where = and(...conds);
  const rows = await db.select({ t: T, a: schema.users.name }).from(T).leftJoin(schema.users, eq(schema.users.id, T.assigneeId)).where(where).orderBy(sql`CASE WHEN ${T.status} IN ('done','cancelled') THEN 1 ELSE 0 END`, asc(sql`coalesce(${T.dueDate}, '9999-12-31')`), desc(T.createdAt)).limit(limit).offset(offset);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(T).where(where);
  return { data: rows.map((r) => ({ ...r.t, assigneeName: r.a })), page: { total: n, limit, offset } };
});
route.post("/tasks", { perm: "tasks:manage" }, async ({ req, ctx, db }) => {
  const b = await body(req, taskBody); await checkAssignee(ctx, b.assigneeId); if (b.subjectType === "document" && b.subjectId) await loadDoc(ctx, b.subjectId);
  const [t] = await db.insert(T).values({ orgId: ctx.orgId, workspaceId: ctx.workspaceId, createdBy: ctx.userId, ...b, remindAt: b.remindAt ? new Date(b.remindAt) : null, source: "manual" }).returning();
  await audit(ctx, "task.created", "task", t.id, { title: t.title }); if (t.assigneeId && t.assigneeId !== ctx.userId) await notify(ctx.orgId, t.assigneeId, `Task assigned: ${t.title}`, `${ctx.name} assigned you a ${t.priority} priority task.`, "/tasks");
  await emit(ctx.orgId, "task.created", { taskId: t.id }); return { data: t };
});
route.post("/tasks/suggest", { perm: "tasks:read" }, async ({ ctx, db }) => {
  const f = await db.select({ f: schema.riskFindings, dn: schema.documents.name }).from(schema.riskFindings).leftJoin(schema.documents, eq(schema.documents.id, schema.riskFindings.documentId)).where(and(eq(schema.riskFindings.orgId, ctx.orgId), inArray(schema.riskFindings.level, ["critical", "high"]), eq(schema.riskFindings.status, "open"), sql`(${schema.documents.id} IS NULL OR ${schema.documents.id} IN (SELECT documents.id FROM documents WHERE ${docVisible(ctx)}))`, sql`NOT EXISTS (SELECT 1 FROM tasks t WHERE t.subject_id = ${schema.riskFindings.documentId} AND t.status NOT IN ('done','cancelled') AND t.title ILIKE '%' || ${schema.riskFindings.title} || '%')`)).limit(8);
  const exp = await db.select().from(schema.documents).where(and(docVisible(ctx), sql`${schema.documents.expiryDate} BETWEEN ${today()} AND ${addDays(today(), 45)}`, sql`${schema.documents.archivedAt} IS NULL`)).limit(6);
  return { data: [...f.map(({ f, dn }) => ({ title: `Review ${f.level} finding: ${f.title}${dn ? ` (${dn})` : ""}`, priority: f.level === "critical" ? "urgent" : "high", subjectType: f.documentId ? "document" : null, subjectId: f.documentId, dueDate: addDays(today(), f.level === "critical" ? 2 : 5), reason: "Open critical/high finding without a linked task." })), ...exp.map((d) => ({ title: `Decide renewal or exit: ${d.name}`, priority: "medium", subjectType: "document", subjectId: d.id, dueDate: addDays(d.expiryDate!, -14), reason: `Expires ${fmtDate(d.expiryDate)}.` }))], engine: "rules" };
});
route.get("/tasks/:id", { perm: "tasks:read" }, async ({ ctx, db, params }) => {
  const [t] = await db.select().from(T).where(and(eq(T.id, params.id), eq(T.orgId, ctx.orgId))); if (!t) throw notFound("Task");
  const comments = await db.select({ c: schema.taskComments, u: schema.users.name }).from(schema.taskComments).leftJoin(schema.users, eq(schema.users.id, schema.taskComments.userId)).where(eq(schema.taskComments.taskId, t.id)).orderBy(asc(schema.taskComments.createdAt));
  const activity = await db.select().from(schema.auditLogs).where(and(eq(schema.auditLogs.orgId, ctx.orgId), eq(schema.auditLogs.entityType, "task"), eq(schema.auditLogs.entityId, t.id))).orderBy(desc(schema.auditLogs.createdAt));
  const doc = t.subjectType === "document" && t.subjectId ? await db.select({ id: schema.documents.id, name: schema.documents.name }).from(schema.documents).where(and(eq(schema.documents.id, t.subjectId), docVisible(ctx))) : [];
  return { data: { ...t, comments: comments.map((c) => ({ ...c.c, userName: c.u })), activity, attachment: doc[0] ?? null } };
});
route.patch("/tasks/:id", { perm: "tasks:manage" }, async ({ req, ctx, db, params }) => {
  const b = await body(req, taskBody.partial()); await checkAssignee(ctx, b.assigneeId);
  const [old] = await db.select().from(T).where(and(eq(T.id, params.id), eq(T.orgId, ctx.orgId))); if (!old) throw notFound("Task");
  await db.update(T).set({ ...b, remindAt: b.remindAt === undefined ? undefined : b.remindAt ? new Date(b.remindAt) : null, updatedAt: new Date() }).where(eq(T.id, old.id));
  await audit(ctx, "task.updated", "task", old.id, { before: { status: old.status, assigneeId: old.assigneeId, dueDate: old.dueDate }, after: b });
  if (b.assigneeId && b.assigneeId !== old.assigneeId && b.assigneeId !== ctx.userId) await notify(ctx.orgId, b.assigneeId, `Task assigned: ${old.title}`, undefined, "/tasks"); return { data: { ok: true } };
});
route.post("/tasks/:id/escalate", { perm: "tasks:manage" }, async ({ req, ctx, db, params }) => {
  const b = await body(req, z.object({ reason: z.string().min(3).max(500) })); const [t] = await db.select().from(T).where(and(eq(T.id, params.id), eq(T.orgId, ctx.orgId))); if (!t) throw notFound("Task");
  await db.update(T).set({ priority: "urgent", escalatedAt: new Date(), updatedAt: new Date() }).where(eq(T.id, t.id));
  const admins = await db.select({ u: schema.memberships.userId }).from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), inArray(schema.memberships.role, ["owner", "admin", "workspace_manager"])));
  for (const a of admins) if (a.u !== ctx.userId) await notify(ctx.orgId, a.u, `Escalated: ${t.title}`, b.reason, "/tasks"); await audit(ctx, "task.escalated", "task", t.id, b); return { data: { ok: true } };
});
route.post("/tasks/:id/comments", { perm: "tasks:read" }, async ({ req, ctx, db, params }) => { const [t] = await db.select().from(T).where(and(eq(T.id, params.id), eq(T.orgId, ctx.orgId))); if (!t) throw notFound("Task"); const b = await body(req, z.object({ body: z.string().min(1).max(3000) })); const [c] = await db.insert(schema.taskComments).values({ orgId: ctx.orgId, taskId: t.id, userId: ctx.userId, body: b.body }).returning(); if (t.assigneeId && t.assigneeId !== ctx.userId) await notify(ctx.orgId, t.assigneeId, `Comment on: ${t.title}`, b.body.slice(0, 120), "/tasks"); await audit(ctx, "task.commented", "task", t.id); return { data: c }; });
route.delete("/tasks/:id", { perm: "tasks:manage" }, async ({ ctx, db, params }) => { await db.delete(T).where(and(eq(T.id, params.id), eq(T.orgId, ctx.orgId))); await audit(ctx, "task.deleted", "task", params.id); return { data: { ok: true } }; });

/* ============================ approvals ============================ */
const A = schema.approvals;
route.get("/approvals", { perm: "tasks:read" }, async ({ ctx, db, url }) => {
  const { p, limit, offset } = query(url);
  const conds: (SQL | undefined)[] = [eq(A.orgId, ctx.orgId), p.get("status") ? inArray(A.status, p.get("status")!.split(",") as ("pending")[]) : undefined, p.get("kind") ? eq(A.kind, p.get("kind")!) : undefined];
  const rows = await db.select({ a: A, by: schema.users.name }).from(A).leftJoin(schema.users, eq(schema.users.id, A.requestedBy)).where(and(...conds)).orderBy(desc(A.createdAt)).limit(limit).offset(offset);
  const ids = rows.map((r) => r.a.id); const steps = ids.length ? await db.select({ s: schema.approvalSteps, u: schema.users.name }).from(schema.approvalSteps).leftJoin(schema.users, eq(schema.users.id, schema.approvalSteps.decidedBy)).where(inArray(schema.approvalSteps.approvalId, ids)).orderBy(schema.approvalSteps.level) : [];
  const out = rows.map((r) => { const st = steps.filter((s) => s.s.approvalId === r.a.id).map((s) => ({ ...s.s, decidedByName: s.u })); const cur = st.find((s) => s.level === r.a.currentLevel); return { ...r.a, requestedByName: r.by, steps: st, canDecide: r.a.status === "pending" && !!cur && cur.status === "pending" && ctx.can("approvals:decide") && r.a.requestedBy !== ctx.userId && (cur.approverId ? cur.approverId === ctx.userId : cur.approverRole === ctx.role || isAdminRole(ctx.role)) }; });
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(A).where(and(...conds));
  return { data: p.get("mine") === "1" ? out.filter((x) => x.canDecide) : out, page: { total: n, limit, offset } };
});
route.post("/approvals", { perm: "tasks:manage" }, async ({ req, ctx, db }) => {
  const b = await body(req, z.object({ kind: z.enum(["document", "contract", "risk", "financial_report", "workflow"]), title: z.string().min(3).max(200), subjectType: z.string().max(30).nullable().optional(), subjectId: z.string().uuid().nullable().optional(), levels: z.array(z.string()).min(1).max(5).default(["approver"]) }));
  if (b.levels.some((r) => !isRole(r))) throw new HttpError(400, "bad_role", "Unknown approver role"); if (b.subjectType === "document" && b.subjectId) await loadDoc(ctx, b.subjectId);
  const [a] = await db.insert(A).values({ orgId: ctx.orgId, workspaceId: ctx.workspaceId, kind: b.kind, title: b.title, subjectType: b.subjectType ?? null, subjectId: b.subjectId ?? null, requestedBy: ctx.userId }).returning();
  await db.insert(schema.approvalSteps).values(b.levels.map((r, i) => ({ orgId: ctx.orgId, approvalId: a.id, level: i + 1, approverRole: r as "approver" })));
  if (b.subjectType === "document" && b.subjectId) await db.update(schema.documents).set({ reviewStatus: "in_review" }).where(eq(schema.documents.id, b.subjectId));
  const approvers = await db.select({ u: schema.memberships.userId }).from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), eq(schema.memberships.role, b.levels[0] as "approver")));
  for (const x of approvers) if (x.u !== ctx.userId) await notify(ctx.orgId, x.u, `Approval requested: ${a.title}`, `Level 1 of ${b.levels.length}`, "/tasks?tab=approvals");
  await audit(ctx, "approval.requested", "approval", a.id, { kind: b.kind, levels: b.levels }); await emit(ctx.orgId, "approval.requested", { approvalId: a.id, documentId: b.subjectId ?? null }); return { data: a };
});
route.post("/approvals/:id/decide", { perm: "approvals:decide" }, async ({ req, ctx, db, params }) => {
  const b = await body(req, z.object({ decision: z.enum(["approved", "rejected", "changes_requested", "escalated"]), comment: z.string().max(2000).optional() }));
  if (b.decision !== "approved" && !b.comment?.trim()) throw new HttpError(400, "comment_required", "A comment is required when you do not approve");
  const [a] = await db.select().from(A).where(and(eq(A.id, params.id), eq(A.orgId, ctx.orgId))); if (!a) throw notFound("Approval");
  if (a.status !== "pending") throw new HttpError(409, "already_decided", `This approval is already ${a.status}`);
  if (a.requestedBy === ctx.userId) throw forbidden("You cannot decide an approval you requested");
  const steps = await db.select().from(schema.approvalSteps).where(eq(schema.approvalSteps.approvalId, a.id)).orderBy(schema.approvalSteps.level);
  const cur = steps.find((s) => s.level === a.currentLevel && s.status === "pending"); if (!cur) throw new HttpError(409, "no_pending_step", "No pending step");
  if (!(cur.approverId ? cur.approverId === ctx.userId : cur.approverRole === ctx.role || isAdminRole(ctx.role))) throw forbidden("This step is assigned to a different approver role");
  await db.update(schema.approvalSteps).set({ status: b.decision, decidedBy: ctx.userId, decidedAt: new Date(), comment: b.comment ?? null }).where(eq(schema.approvalSteps.id, cur.id));
  const next = steps.find((s) => s.level === cur.level + 1);
  let status: (typeof a)["status"] = b.decision === "approved" ? (next ? "pending" : "approved") : b.decision;
  await db.update(A).set({ status, currentLevel: b.decision === "approved" && next ? next.level : a.currentLevel, updatedAt: new Date() }).where(eq(A.id, a.id));
  if (a.subjectType === "document" && a.subjectId && status !== "pending") await db.update(schema.documents).set({ reviewStatus: status === "approved" ? "approved" : status === "rejected" ? "rejected" : status === "changes_requested" ? "changes_requested" : "in_review" }).where(eq(schema.documents.id, a.subjectId));
  if (a.requestedBy) await notify(ctx.orgId, a.requestedBy, `Approval ${b.decision.replace("_", " ")}: ${a.title}`, b.comment, "/tasks?tab=approvals");
  if (b.decision === "approved" && next) { const nx = await db.select({ u: schema.memberships.userId }).from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), eq(schema.memberships.role, next.approverRole ?? "approver"))); for (const x of nx) await notify(ctx.orgId, x.u, `Approval needs you: ${a.title}`, `Level ${next.level}`, "/tasks?tab=approvals"); }
  if (b.decision === "escalated") { const ow = await db.select({ u: schema.memberships.userId }).from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), inArray(schema.memberships.role, ["owner", "admin"]))); for (const x of ow) await notify(ctx.orgId, x.u, `Approval escalated: ${a.title}`, b.comment, "/tasks?tab=approvals"); }
  await audit(ctx, "approval.decided", "approval", a.id, { decision: b.decision, level: cur.level, comment: b.comment, approver: ctx.name });
  if (status === "approved" || status === "rejected") await resumeAfterApproval(a.id, status === "approved");
  return { data: { status } };
});

/* ============================= workflows ============================ */
const W = schema.workflows;
const graphSchema = z.object({ nodes: z.array(z.object({ id: z.string().min(1).max(40), type: z.enum(["trigger", "condition", "ai", "approval", "action", "notification", "end"]), label: z.string().max(80).optional(), config: z.record(z.string(), z.unknown()).default({}) })).min(1).max(40), edges: z.array(z.object({ from: z.string(), to: z.string(), label: z.enum(["true", "false"]).optional() })).max(80) });
const wfBody = z.object({ name: z.string().min(2).max(120), description: z.string().max(1000).nullable().optional(), graph: graphSchema });
const trig = (g: Graph) => String(g.nodes.find((n) => n.type === "trigger")?.config.event ?? "");

route.get("/workflows/meta", { perm: "workflows:read" }, async ({ ctx, db }) => { const members = await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.memberships).innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId)).where(eq(schema.memberships.orgId, ctx.orgId)); return { data: { triggers: TRIGGERS, actions: ["assign_reviewer", "create_task", "update_status", "generate_report", "escalate", "trigger_workflow"], members } }; });
route.get("/workflows", { perm: "workflows:read" }, async ({ ctx, db }) => {
  const rows = await db.select({ w: W, runs: sql<number>`(SELECT count(*)::int FROM workflow_executions e WHERE e.workflow_id = ${W.id})`, failed: sql<number>`(SELECT count(*)::int FROM workflow_executions e WHERE e.workflow_id = ${W.id} AND e.status = 'failed')`, last: sql<string | null>`(SELECT max(started_at)::text FROM workflow_executions e WHERE e.workflow_id = ${W.id})` }).from(W).where(eq(W.orgId, ctx.orgId)).orderBy(desc(W.updatedAt));
  return { data: rows.map((r) => ({ ...r.w, executions: r.runs, failures: r.failed, lastRun: r.last })) };
});
route.post("/workflows", { perm: "workflows:manage" }, async ({ req, ctx, db }) => { const b = await body(req, wfBody); const [w] = await db.insert(W).values({ orgId: ctx.orgId, name: b.name, description: b.description ?? null, graph: b.graph, triggerType: trig(b.graph as Graph) || "document.processed", createdBy: ctx.userId, status: "draft" }).returning(); await audit(ctx, "workflow.created", "workflow", w.id); return { data: w, warnings: validateGraph(b.graph as Graph) }; });
route.post("/workflows/generate", { perm: "workflows:manage", rate: [20, 60_000] }, async ({ req, ctx }) => {
  const { prompt } = await body(req, z.object({ prompt: z.string().min(8).max(1000) }));
  try {
    const { data, meta } = await completeJson({ task: "draft.generic", orgId: ctx.orgId, userId: ctx.userId, maxTokens: 1200, system: `Design a workflow graph for a contract/finance operations platform. Node types: trigger (config.event one of ${TRIGGERS.map((t) => t.value).join(", ")}), condition (config {field, op: eq|neq|gt|gte|lt|lte|contains|in, value}; outgoing edges labelled "true"/"false"; fields available: riskLevel, riskScore, docType), ai (summarise), approval (config {title, levels:[role names]}), action (config.action one of assign_reviewer, create_task, update_status, generate_report, escalate; with title/assignee/status), notification (config {to:"role:owner"|"role:reviewer", title, body}), end. Exactly one trigger and at least one end. Use ids n1,n2,... Return {"name": string, "description": string, "graph": {"nodes":[{"id","type","label","config"}], "edges":[{"from","to","label"?}]}}.`, messages: [{ role: "user", content: prompt }] }, z.object({ name: z.string(), description: z.string().optional(), graph: graphSchema }));
    const errs = validateGraph(data.graph as Graph); if (errs.length) throw new Error(errs.join("; "));
    return { data: { ...data, engine: "llm", provider: meta.provider } };
  } catch (e) {
    if (!(e instanceof NoProviderError) && !(e instanceof Error && /invalid structured|Workflow|trigger/i.test(e.message))) throw new HttpError(502, "ai_failed", "The AI provider request failed");
    const s = prompt.toLowerCase(); const ev = /expir|renew/.test(s) ? "contract.expiring" : /high.?risk|critical|risky/.test(s) ? "risk.high_found" : /upload/.test(s) ? "document.uploaded" : /approval/.test(s) ? "approval.requested" : /missing/.test(s) ? "document.missing_docs" : /exception|reconcil|anomal/.test(s) ? "finance.exception" : /review/.test(s) ? "review.completed" : "document.processed";
    const nodes: Graph["nodes"] = [{ id: "n1", type: "trigger", label: TRIGGERS.find((t) => t.value === ev)?.label, config: { event: ev } }]; const edges: Graph["edges"] = []; let last = "n1", i = 1; const push = (n: Omit<Graph["nodes"][number], "id">, lbl?: "true" | "false") => { const id = `n${++i}`; nodes.push({ id, ...n }); edges.push({ from: last, to: id, ...(lbl ? { label: lbl } : {}) }); last = id; };
    if (/high|critical|risk/.test(s) && ev !== "risk.high_found") push({ type: "condition", label: "Risk is high or critical", config: { field: "riskLevel", op: "in", value: "critical,high" } });
    const condId = last; if (/review|assign/.test(s)) push({ type: "action", label: "Assign reviewer", config: { action: "assign_reviewer", assignee: "role:reviewer" } }, condId !== "n1" && nodes[1]?.type === "condition" ? "true" : undefined);
    if (/task/.test(s)) push({ type: "action", label: "Create task", config: { action: "create_task", title: "Review {{documentId}}", dueDays: 3 } }, last === condId && nodes[1]?.type === "condition" ? "true" : undefined);
    if (/approv/.test(s) && ev !== "approval.requested") push({ type: "approval", label: "Request approval", config: { title: "Approve {{documentId}}", levels: ["approver"] } });
    if (/escalat/.test(s)) push({ type: "action", label: "Escalate", config: { action: "escalate", title: "Escalation: {{documentId}}" } });
    if (/notif|alert|email|tell/.test(s) || nodes.length < 3) push({ type: "notification", label: "Notify owner", config: { to: "role:owner", title: "Workflow alert", body: "{{documentId}} needs attention" } }, last === condId && nodes[1]?.type === "condition" ? "true" : undefined);
    push({ type: "end", label: "End", config: {} }); if (nodes[1]?.type === "condition") { nodes.push({ id: "nE", type: "end", label: "End (no action)", config: {} }); edges.push({ from: nodes[1].id, to: "nE", label: "false" }); }
    return { data: { name: prompt.slice(0, 60), description: prompt, graph: { nodes, edges }, engine: "template", note: "No AI provider configured: a draft was assembled from keywords in your request. Review it before activating." } };
  }
});
route.get("/workflows/:id", { perm: "workflows:read" }, async ({ ctx, db, params }) => { const [w] = await db.select().from(W).where(and(eq(W.id, params.id), eq(W.orgId, ctx.orgId))); if (!w) throw notFound("Workflow"); return { data: w, warnings: validateGraph(w.graph as unknown as Graph) }; });
route.put("/workflows/:id", { perm: "workflows:manage" }, async ({ req, ctx, db, params }) => {
  const b = await body(req, wfBody); const [w] = await db.select().from(W).where(and(eq(W.id, params.id), eq(W.orgId, ctx.orgId))); if (!w) throw notFound("Workflow");
  const errs = validateGraph(b.graph as Graph); if (w.status === "active" && errs.length) throw new HttpError(400, "invalid_graph", errs.join("; "), errs);
  await db.update(W).set({ name: b.name, description: b.description ?? null, graph: b.graph, triggerType: trig(b.graph as Graph) || w.triggerType, version: w.version + 1, updatedAt: new Date() }).where(eq(W.id, w.id)); await audit(ctx, "workflow.updated", "workflow", w.id, { version: w.version + 1 }); return { data: { ok: true }, warnings: errs };
});
route.post("/workflows/:id/activate", { perm: "workflows:manage" }, async ({ ctx, db, params }) => { const [w] = await db.select().from(W).where(and(eq(W.id, params.id), eq(W.orgId, ctx.orgId))); if (!w) throw notFound("Workflow"); const errs = validateGraph(w.graph as unknown as Graph); if (errs.length) throw new HttpError(400, "invalid_graph", `Fix these before activating: ${errs.join("; ")}`, errs); await db.update(W).set({ status: "active", updatedAt: new Date() }).where(eq(W.id, w.id)); await audit(ctx, "workflow.activated", "workflow", w.id); return { data: { status: "active" } }; });
route.post("/workflows/:id/deactivate", { perm: "workflows:manage" }, async ({ ctx, db, params }) => { await db.update(W).set({ status: "inactive", updatedAt: new Date() }).where(and(eq(W.id, params.id), eq(W.orgId, ctx.orgId))); await audit(ctx, "workflow.deactivated", "workflow", params.id); return { data: { status: "inactive" } }; });
route.post("/workflows/:id/run", { perm: "workflows:manage", rate: [30, 60_000] }, async ({ req, ctx, db, params }) => {
  const [w] = await db.select().from(W).where(and(eq(W.id, params.id), eq(W.orgId, ctx.orgId))); if (!w) throw notFound("Workflow"); const b = await body(req, z.object({ documentId: z.string().uuid().nullable().optional() }).default({}));
  const errs = validateGraph(w.graph as unknown as Graph); if (errs.length) throw new HttpError(400, "invalid_graph", errs.join("; "), errs);
  let trigger: Record<string, unknown> = { event: "manual", startedBy: ctx.userId };
  if (b.documentId) { const d = await loadDoc(ctx, b.documentId); trigger = { ...trigger, documentId: d.id, docType: d.docType, riskLevel: d.riskLevel, riskScore: d.riskScore }; }
  const r = await runWorkflow(w.id, trigger); await audit(ctx, "workflow.run_manual", "workflow", w.id, r); return { data: r };
});
route.delete("/workflows/:id", { perm: "workflows:manage" }, async ({ ctx, db, params }) => { await db.delete(W).where(and(eq(W.id, params.id), eq(W.orgId, ctx.orgId))); await audit(ctx, "workflow.deleted", "workflow", params.id); return { data: { ok: true } }; });
route.get("/workflows/:id/executions", { perm: "workflows:read" }, async ({ ctx, db, params }) => { const [w] = await db.select({ id: W.id }).from(W).where(and(eq(W.id, params.id), eq(W.orgId, ctx.orgId))); if (!w) throw notFound("Workflow"); return { data: await db.select().from(schema.workflowExecutions).where(eq(schema.workflowExecutions.workflowId, w.id)).orderBy(desc(schema.workflowExecutions.startedAt)).limit(50) }; });
route.post("/executions/:id/retry", { perm: "workflows:manage" }, async ({ ctx, db, params }) => {
  const [e] = await db.select().from(schema.workflowExecutions).where(and(eq(schema.workflowExecutions.id, params.id), eq(schema.workflowExecutions.orgId, ctx.orgId))); if (!e) throw notFound("Execution"); if (e.status !== "failed") throw new HttpError(409, "not_failed", "Only failed executions can be retried");
  const t = { ...(e.trigger as Record<string, unknown>) }; const r = await runWorkflow(e.workflowId, t, { retryOf: e.id }); await audit(ctx, "workflow.retry", "workflow", e.workflowId, { of: e.id, ...r }); return { data: r };
});

/* ================================ jobs ================================ */
route.get("/jobs", { perm: "documents:read" }, async ({ ctx, db, url }) => { const st = url.searchParams.get("status"); return { data: await db.select().from(schema.jobs).where(and(eq(schema.jobs.orgId, ctx.orgId), st ? inArray(schema.jobs.status, st.split(",") as ("queued")[]) : undefined)).orderBy(desc(schema.jobs.createdAt)).limit(50) }; });
route.post("/jobs/:id/retry", { perm: "documents:write" }, async ({ ctx, db, params }) => { const [j] = await db.select().from(schema.jobs).where(and(eq(schema.jobs.id, params.id), eq(schema.jobs.orgId, ctx.orgId))); if (!j) throw notFound("Job"); if (!["failed", "dead"].includes(j.status)) throw new HttpError(409, "not_failed", "Only failed jobs can be retried"); await retryJob(j.id); const docId = (j.payload as { documentId?: string }).documentId; if (docId) await db.update(schema.documents).set({ status: "uploaded" }).where(eq(schema.documents.id, docId)); await audit(ctx, "job.retry", "job", j.id); return { data: { ok: true } }; });
export { complete };
