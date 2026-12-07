import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db";
import type { Ctx } from "../auth/session";
import type { Permission } from "../auth/permissions";
import { audit, notify } from "../audit";
import { loadDoc, docVisible } from "../access";
import { addDays, today, fmtDate } from "../dates";
import { addFinding, manualFinding } from "../services/findings";
import { ratiosForScope, statementParties } from "../services/finance";
import { checklistFor, type SubjectType } from "../services/agreement";
import { runWorkflow } from "../workflow/engine";
import { HttpError } from "../http";
import { LEVEL_LABEL } from "../contracts/scoring";
import { docTypeLabel } from "../documents/classify";

export type ToolResult = { text: string; data?: unknown; citations?: { documentId: string; title: string; page?: number | null; excerpt?: string }[] };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Tool<S extends z.ZodTypeAny = any> = {
  name: string; description: string; args: S; perm: Permission; sensitive: boolean; /** sensitive = writes data; needs explicit user confirmation */
  describe: (a: z.infer<S>) => string; run: (ctx: Ctx, a: z.infer<S>) => Promise<ToolResult>;
};
const uuid = z.string().uuid();
const tool = <S extends z.ZodTypeAny>(t: Tool<S>) => t;

export const TOOLS = {
  /* -------- read-only: executed immediately, always permission-checked -------- */
  list_expiring: tool({ name: "list_expiring", description: "Contracts expiring within N days", args: z.object({ days: z.number().int().min(1).max(730).default(60) }), perm: "documents:read", sensitive: false, describe: (a) => `List contracts expiring in ${a.days} days`,
    async run(ctx, a) {
      const db = await getDb();
      const r = await db.select({ id: schema.documents.id, name: schema.documents.name, exp: schema.documents.expiryDate, t: schema.documents.docType }).from(schema.documents).where(and(docVisible(ctx), sql`${schema.documents.expiryDate} BETWEEN ${today()} AND ${addDays(today(), a.days)}`, sql`${schema.documents.archivedAt} IS NULL`)).orderBy(schema.documents.expiryDate);
      if (!r.length) return { text: `No contracts have an extracted expiry date within the next ${a.days} days. (Documents without a detected expiry date are not included.)` };
      return { text: `${r.length} contract(s) expire within ${a.days} days:\n` + r.map((x) => `- ${x.name} (${docTypeLabel(x.t)}): ${fmtDate(x.exp)}`).join("\n"), data: r, citations: r.map((x) => ({ documentId: x.id, title: x.name, excerpt: `Expiry ${x.exp}` })) };
    } }),
  list_findings: tool({ name: "list_findings", description: "Open risk findings, optionally for one document or severity", args: z.object({ documentId: uuid.optional(), level: z.enum(["critical", "high", "medium", "low", "info"]).optional(), category: z.string().optional(), limit: z.number().int().max(30).default(12) }), perm: "documents:read", sensitive: false, describe: () => "List risk findings",
    async run(ctx, a) {
      const db = await getDb();
      if (a.documentId) await loadDoc(ctx, a.documentId);
      const rows = await db.select({ f: schema.riskFindings, dn: schema.documents.name }).from(schema.riskFindings).leftJoin(schema.documents, eq(schema.documents.id, schema.riskFindings.documentId))
        .where(and(eq(schema.riskFindings.orgId, ctx.orgId), sql`${schema.riskFindings.status} NOT IN ('accepted','resolved')`, a.documentId ? eq(schema.riskFindings.documentId, a.documentId) : undefined, a.level ? eq(schema.riskFindings.level, a.level) : undefined, a.category ? sql`${schema.riskFindings.category} ILIKE ${"%" + a.category + "%"}` : undefined, sql`(${schema.documents.id} IS NULL OR ${schema.documents.id} IN (SELECT documents.id FROM documents WHERE ${docVisible(ctx)}))`))
        .orderBy(sql`array_position(ARRAY['critical','high','medium','low','info']::text[], ${schema.riskFindings.level}::text)`).limit(a.limit);
      if (!rows.length) return { text: "No open findings match. (This reflects stored review results; documents that have not been reviewed have no findings.)" };
      return { text: `${rows.length} open finding(s):\n` + rows.map(({ f, dn }) => `- [${LEVEL_LABEL[f.level]}] ${f.title}${dn ? ` in "${dn}"` : ""}${f.page ? ` (p.${f.page})` : ""}: ${f.explanation.slice(0, 160)}`).join("\n"), data: rows.map((r) => r.f), citations: rows.filter((r) => r.f.documentId).map(({ f, dn }) => ({ documentId: f.documentId!, title: dn ?? "", page: f.page, excerpt: f.excerpt ?? undefined })) };
    } }),
  document_summary: tool({ name: "document_summary", description: "Summary, key terms and risk of one document", args: z.object({ documentId: uuid }), perm: "documents:read", sensitive: false, describe: () => "Summarise document",
    async run(ctx, a) {
      const db = await getDb(); const doc = await loadDoc(ctx, a.documentId);
      const [rev] = await db.select().from(schema.contractReviews).where(eq(schema.contractReviews.documentId, doc.id)).orderBy(desc(schema.contractReviews.createdAt)).limit(1);
      if (!rev) return { text: `"${doc.name}" has no review yet (status: ${doc.status}).` };
      const kt = ((rev.details as { keyTerms?: { label: string; value: string }[] }).keyTerms ?? []).map((k) => `${k.label}: ${k.value}`).join("; ");
      return { text: `${rev.summary}${kt ? `\nKey terms: ${kt}` : ""}`, citations: [{ documentId: doc.id, title: doc.name }] };
    } }),
  compute_ratios: tool({ name: "compute_ratios", description: "Deterministic financial ratios from uploaded statements", args: z.object({ partyId: uuid.optional(), documentId: uuid.optional(), ratio: z.string().optional() }), perm: "finance:read", sensitive: false, describe: () => "Calculate financial ratios",
    async run(ctx, a) {
      if (a.documentId) await loadDoc(ctx, a.documentId);
      if (!a.partyId && !a.documentId) {
        // No entity in scope: report each entity separately rather than mixing statements across companies.
        const parties = (await statementParties(ctx)).slice(0, 8);
        if (!parties.length) return { text: "No financial statements are available, so no ratios can be calculated." };
        const lines: string[] = []; const cites: NonNullable<ToolResult["citations"]> = [];
        for (const p of parties) {
          const r = await ratiosForScope(ctx, { partyId: p.id });
          const pick = a.ratio ? r.ratios.filter((x) => x.key === a.ratio || x.name.toLowerCase().includes(a.ratio!.toLowerCase())) : r.ratios.filter((x) => ["current_ratio", "debt_to_equity", "net_margin", "interest_coverage"].includes(x.key));
          lines.push(`${p.name}: ${pick.map((x) => `${x.name} ${x.status === "ok" ? `${x.value}${x.unit === "%" ? "%" : x.unit === "x" ? "x" : ""}` : "insufficient data"}`).join("; ")}`);
          for (const pr of Object.values(r.provenance)) if (!cites.some((c) => c.documentId === pr.documentId)) cites.push({ documentId: pr.documentId, title: pr.name });
        }
        return { text: `Calculated deterministically, entity by entity (figures are never combined across companies):\n${lines.map((l) => `- ${l}`).join("\n")}\nSelect a borrower or document for the full ratio set with formulas.`, citations: cites };
      }
      const r = await ratiosForScope(ctx, { partyId: a.partyId, documentIds: a.documentId ? [a.documentId] : undefined });
      if (!r.records) return { text: "No financial statements are available in this scope, so no ratios can be calculated." };
      const want = a.ratio ? r.ratios.filter((x) => x.key === a.ratio || x.name.toLowerCase().includes(a.ratio!.toLowerCase())) : r.ratios;
      const lines = (want.length ? want : r.ratios).map((x) => `- ${x.name}: ${x.status === "ok" ? `${x.value}${x.unit === "%" ? "%" : x.unit === "x" ? "x" : ""}` : x.status === "insufficient_data" ? "Insufficient data" : "Not applicable"} (${x.formula})${x.assumption ? ` [Assumption: ${x.assumption}]` : ""}`);
      const ids = [...new Set(Object.values(r.provenance).map((p) => p.documentId))];
      return { text: `Calculated deterministically from extracted statement figures (units: ${r.unit}):\n${lines.join("\n")}`, data: r.ratios, citations: ids.map((id) => ({ documentId: id, title: Object.values(r.provenance).find((p) => p.documentId === id)!.name })) };
    } }),
  bank_analysis: tool({ name: "bank_analysis", description: "Cash-flow, trends and flagged transactions from imported bank statements", args: z.object({ documentId: uuid.optional(), months: z.number().int().min(1).max(36).default(6) }), perm: "finance:read", sensitive: false, describe: () => "Analyse bank transactions",
    async run(ctx, a) {
      const db = await getDb();
      const recs = await db.select({ r: schema.financialRecords, name: schema.documents.name }).from(schema.financialRecords).innerJoin(schema.documents, eq(schema.documents.id, schema.financialRecords.documentId)).where(and(docVisible(ctx), eq(schema.financialRecords.kind, "bank_statement"), a.documentId ? eq(schema.financialRecords.documentId, a.documentId) : undefined)).orderBy(desc(schema.financialRecords.createdAt)).limit(5);
      if (!recs.length) return { text: "No analysed bank statements are available." };
      const out: string[] = []; const cites: ToolResult["citations"] = [];
      for (const { r, name } of recs) {
        const d = r.data as { monthly?: { month: string; inflow: number; outflow: number; net: number }[]; totals?: { inflow: number; outflow: number; net: number }; recurring?: { description: string; amount: number }[]; anomalies?: number; reconciliation?: { ok: boolean; difference: number | null } };
        const m = (d.monthly ?? []).slice(-a.months);
        out.push(`${name}: inflow ${d.totals?.inflow}, outflow ${d.totals?.outflow}, net ${d.totals?.net}. Reconciliation ${d.reconciliation?.ok ? "OK" : `FAILED (difference ${d.reconciliation?.difference})`}. ${d.anomalies ?? 0} flagged transaction(s). Recurring: ${(d.recurring ?? []).slice(0, 4).map((x) => `${x.description} (${x.amount})`).join("; ") || "none"}.\n  Monthly net: ${m.map((x) => `${x.month} ${x.net}`).join(", ")}`);
        cites.push({ documentId: r.documentId!, title: name });
      }
      const flagged = await db.select({ t: schema.bankTransactions, dn: schema.documents.name, did: schema.documents.id }).from(schema.bankTransactions).innerJoin(schema.financialRecords, eq(schema.financialRecords.id, schema.bankTransactions.recordId)).innerJoin(schema.documents, eq(schema.documents.id, schema.financialRecords.documentId)).where(and(eq(schema.bankTransactions.orgId, ctx.orgId), eq(schema.bankTransactions.isAnomaly, true), a.documentId ? eq(schema.documents.id, a.documentId) : undefined)).limit(6);
      if (flagged.length) out.push("Flagged transactions:\n" + flagged.map(({ t }) => `- ${t.txnDate} ${t.description} (debit ${t.debit}, credit ${t.credit}): ${t.anomalyReason}`).join("\n"));
      return { text: out.join("\n\n"), citations: cites };
    } }),
  missing_documents: tool({ name: "missing_documents", description: "Checklist completeness for a property, matter or loan", args: z.object({ subjectType: z.enum(["property", "matter", "loan", "party"]), subjectId: uuid }), perm: "documents:read", sensitive: false, describe: () => "Check for missing documents",
    async run(ctx, a) {
      const c = await checklistFor(ctx, a.subjectType as SubjectType, a.subjectId);
      return { text: `Completeness ${c.completeness}%. ${c.items.map((i) => `- ${i.label}: ${i.status}${i.note ? ` (${i.note})` : ""}`).join("\n")}`, data: c };
    } }),
  list_obligations: tool({ name: "list_obligations", description: "Outstanding obligations: open tasks and upcoming expiries", args: z.object({ days: z.number().int().max(365).default(60) }), perm: "tasks:read", sensitive: false, describe: () => "List outstanding obligations",
    async run(ctx, a) {
      const db = await getDb();
      const t = await db.select().from(schema.tasks).where(and(eq(schema.tasks.orgId, ctx.orgId), sql`${schema.tasks.status} NOT IN ('done','cancelled')`, sql`${schema.tasks.dueDate} <= ${addDays(today(), a.days)}`)).orderBy(schema.tasks.dueDate).limit(15);
      return { text: t.length ? `${t.length} open item(s) due within ${a.days} days:\n` + t.map((x) => `- ${x.title}${x.dueDate ? ` (due ${fmtDate(x.dueDate)})` : ""} [${x.priority}]`).join("\n") : `No open tasks are due within ${a.days} days.`, data: t };
    } }),
  draft_email: tool({ name: "draft_email", description: "Draft an email (text only, nothing is sent)", args: z.object({ to: z.string().max(200).optional(), subject: z.string().max(200), points: z.array(z.string().max(300)).max(8) }), perm: "ai:use", sensitive: false, describe: (a) => `Draft email: ${a.subject}`,
    async run(_c, a) { return { text: `Subject: ${a.subject}\n${a.to ? `To: ${a.to}\n` : ""}\nHello,\n\n${a.points.map((p) => `- ${p}`).join("\n")}\n\nRegards`, data: { sent: false } }; } }),
  /* -------- write tools: proposed first, executed only after confirmation -------- */
  create_task: tool({ name: "create_task", description: "Create a review task", args: z.object({ title: z.string().min(3).max(200), description: z.string().max(2000).optional(), assigneeId: uuid.nullable().optional(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"), documentId: uuid.optional() }), perm: "tasks:manage", sensitive: true, describe: (a) => `Create task "${a.title}"`,
    async run(ctx, a) {
      const db = await getDb();
      if (a.documentId) await loadDoc(ctx, a.documentId);
      if (a.assigneeId) { const [m] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), eq(schema.memberships.userId, a.assigneeId))); if (!m) throw new HttpError(400, "bad_assignee", "Assignee is not a member of this organization"); }
      const [t] = await db.insert(schema.tasks).values({ orgId: ctx.orgId, workspaceId: ctx.workspaceId, title: a.title, description: a.description ?? null, assigneeId: a.assigneeId ?? null, createdBy: ctx.userId, dueDate: a.dueDate ?? null, priority: a.priority, subjectType: a.documentId ? "document" : null, subjectId: a.documentId ?? null, source: "ai" }).returning();
      if (a.assigneeId && a.assigneeId !== ctx.userId) await notify(ctx.orgId, a.assigneeId, `Task assigned: ${a.title}`, undefined, "/tasks");
      return { text: `Created task "${t.title}".`, data: { taskId: t.id } };
    } }),
  assign_document: tool({ name: "assign_document", description: "Assign a document to a reviewer", args: z.object({ documentId: uuid, assigneeId: uuid }), perm: "documents:write", sensitive: true, describe: () => "Assign document to a reviewer",
    async run(ctx, a) {
      const db = await getDb(); const d = await loadDoc(ctx, a.documentId);
      const [m] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), eq(schema.memberships.userId, a.assigneeId)));
      if (!m) throw new HttpError(400, "bad_assignee", "Assignee is not a member of this organization");
      await db.update(schema.documents).set({ ownerId: a.assigneeId, reviewStatus: "in_review" }).where(eq(schema.documents.id, d.id));
      await notify(ctx.orgId, a.assigneeId, `Document assigned: ${d.name}`, undefined, `/documents/${d.id}`);
      return { text: `Assigned "${d.name}".`, data: { documentId: d.id } };
    } }),
  generate_report: tool({ name: "generate_report", description: "Save a report definition for download", args: z.object({ kind: z.string().max(60), name: z.string().max(120).optional() }), perm: "reports:export", sensitive: true, describe: (a) => `Generate ${a.kind} report`,
    async run(ctx, a) { const db = await getDb(); const [r] = await db.insert(schema.savedReports).values({ orgId: ctx.orgId, workspaceId: ctx.workspaceId, kind: a.kind, name: a.name ?? `${a.kind} report`, params: {}, createdBy: ctx.userId }).returning(); return { text: `Report saved. Download it from Reports.`, data: { reportId: r.id } }; } }),
  add_risk_finding: tool({ name: "add_risk_finding", description: "Add a manual risk finding", args: manualFinding, perm: "findings:manage", sensitive: true, describe: (a) => `Add ${a.level} finding "${a.title}"`,
    async run(ctx, a) { const f = await addFinding(ctx, a); return { text: `Added finding "${f.title}".`, data: { findingId: f.id } }; } }),
  create_reminder: tool({ name: "create_reminder", description: "Create a reminder", args: z.object({ title: z.string().min(3).max(200), remindOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), perm: "tasks:manage", sensitive: true, describe: (a) => `Remind on ${a.remindOn}: ${a.title}`,
    async run(ctx, a) { const db = await getDb(); const [t] = await db.insert(schema.tasks).values({ orgId: ctx.orgId, title: `Reminder: ${a.title}`, assigneeId: ctx.userId, createdBy: ctx.userId, dueDate: a.remindOn, remindAt: new Date(a.remindOn + "T09:00:00Z"), priority: "medium", source: "ai" }).returning(); return { text: `Reminder set for ${fmtDate(a.remindOn)}.`, data: { taskId: t.id } }; } }),
  start_workflow: tool({ name: "start_workflow", description: "Start a workflow manually", args: z.object({ workflowId: uuid, documentId: uuid.optional() }), perm: "workflows:manage", sensitive: true, describe: () => "Start a workflow",
    async run(ctx, a) {
      const db = await getDb(); const [w] = await db.select().from(schema.workflows).where(and(eq(schema.workflows.id, a.workflowId), eq(schema.workflows.orgId, ctx.orgId)));
      if (!w) throw new HttpError(404, "not_found", "Workflow not found"); if (a.documentId) await loadDoc(ctx, a.documentId);
      const r = await runWorkflow(w.id, { event: "manual", documentId: a.documentId, startedBy: ctx.userId }); return { text: `Workflow "${w.name}" finished with status ${r.status}.`, data: r };
    } }),
} satisfies Record<string, Tool<any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type ToolName = keyof typeof TOOLS;

export async function executeTool(ctx: Ctx, name: string, rawArgs: unknown, opts: { sessionId?: string | null; confirmed?: boolean } = {}) {
  const t = (TOOLS as unknown as Record<string, Tool<any>>)[name];
  if (!t) throw new HttpError(400, "unknown_tool", `Unknown tool ${name}`);
  if (!ctx.can(t.perm)) throw new HttpError(403, "forbidden", "You do not have permission for this action");
  const args = t.args.parse(rawArgs);
  if (t.sensitive && !opts.confirmed) throw new HttpError(409, "confirmation_required", "This action changes data and needs confirmation");
  const db = await getDb();
  const [row] = await db.insert(schema.aiToolExecutions).values({ orgId: ctx.orgId, sessionId: opts.sessionId ?? null, userId: ctx.userId, tool: name, args: args as Record<string, unknown>, status: "confirmed" }).returning();
  try {
    const res = await t.run(ctx, args);
    await db.update(schema.aiToolExecutions).set({ status: "executed", result: { text: res.text, data: res.data ?? null } as Record<string, unknown>, executedAt: new Date() }).where(eq(schema.aiToolExecutions.id, row.id));
    if (t.sensitive) await audit(ctx, `ai.action.${name}`, "ai_tool", row.id, { args, via: "copilot" });
    return { ...res, executionId: row.id };
  } catch (e) {
    await db.update(schema.aiToolExecutions).set({ status: "failed", result: { error: e instanceof Error ? e.message : String(e) } }).where(eq(schema.aiToolExecutions.id, row.id));
    throw e;
  }
}
