import { sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import type { Ctx } from "../auth/session";
import { docVisibleAs } from "../access";
import { addDays, today, fmtDate } from "../dates";
import { LEVEL_LABEL } from "../contracts/scoring";
import { docTypeLabel } from "../documents/classify";
import { checklistSummaryForWorkspace } from "./agreement";

type Industry = "real_estate" | "legal" | "finance";
export type Kpi = { key: string; label: string; value: number; href: string; hint?: string; tone?: "neutral" | "warn" | "bad" | "good" };
export type Range = { from: string; to: string };

async function q<T = Record<string, unknown>>(query: SQL): Promise<T[]> { const db = await getDb(); return (await db.execute(query)).rows as T[]; }
const n = async (query: SQL) => Number((await q<{ c: number }>(query))[0]?.c ?? 0);

const RE_AGREEMENT = ["sale_purchase_agreement", "builder_buyer_agreement", "lease_agreement", "lease_deed", "sale_deed", "development_agreement", "joint_venture_agreement", "brokerage_agreement", "vendor_contractor_agreement"];
const LEGAL_CONTRACT = ["msa", "nda", "employment_agreement", "vendor_agreement", "partnership_agreement", "shareholder_agreement", "service_contract", "commercial_agreement", "amendment", "memorandum", "lease_agreement"];
const inList = (xs: string[]) => sql.join(xs.map((x) => sql`${x}`), sql`, `);

export async function workspaceIndustry(ctx: Ctx, workspaceId: string | null): Promise<Industry> {
  if (!workspaceId) return ctx.orgIndustry as Industry;
  const r = await q<{ industry: Industry }>(sql`SELECT industry FROM workspaces WHERE id = ${workspaceId} AND org_id = ${ctx.orgId}`);
  return r[0]?.industry ?? (ctx.orgIndustry as Industry);
}

export function defaultRange(days = 365): Range { return { from: addDays(today(), -days), to: addDays(today(), 1) }; }

export async function dashboardKpis(ctx: Ctx, workspaceId: string | null, range: Range): Promise<{ industry: Industry; kpis: Kpi[] }> {
  const industry = await workspaceIndustry(ctx, workspaceId);
  const vis = docVisibleAs(ctx, "d");
  const ws = workspaceId ? sql`AND d.workspace_id = ${workspaceId}` : sql``;
  const base = sql`FROM documents d WHERE ${vis} ${ws} AND d.is_knowledge = false AND d.archived_at IS NULL AND d.created_at >= ${range.from} AND d.created_at < ${range.to}`;
  const wsOnly = workspaceId ? sql`AND workspace_id = ${workspaceId}` : sql``;
  const org = ctx.orgId;
  const common: Kpi[] = [
    { key: "docs", label: "Total Documents", value: await n(sql`SELECT count(*)::int c ${base}`), href: "/documents" },
    { key: "processed", label: "Documents Processed", value: await n(sql`SELECT count(*)::int c ${base} AND d.status = 'processed'`), href: "/documents?status=processed", tone: "good" },
    { key: "pending_reviews", label: "Pending Reviews", value: await n(sql`SELECT count(*)::int c ${base} AND d.status = 'processed' AND d.review_status IN ('not_started','in_review','changes_requested')`), href: "/documents?review=pending", tone: "warn" },
    { key: "high_risk", label: "High-Risk Documents", value: await n(sql`SELECT count(*)::int c ${base} AND d.risk_level IN ('critical','high')`), href: "/documents?risk=high", tone: "bad" },
    { key: "workflows", label: "Active Workflows", value: await n(sql`SELECT count(*)::int c FROM workflows WHERE org_id = ${org} AND status = 'active'`), href: "/workflows" },
    { key: "approvals", label: "Pending Approvals", value: await n(sql`SELECT count(*)::int c FROM approvals WHERE org_id = ${org} AND status = 'pending' ${wsOnly}`), href: "/tasks?tab=approvals", tone: "warn" },
    { key: "obligations", label: "Upcoming Obligations", value: (await n(sql`SELECT count(*)::int c FROM documents d WHERE ${vis} ${ws} AND d.expiry_date BETWEEN ${today()} AND ${addDays(today(), 60)} AND d.archived_at IS NULL`)) + (await n(sql`SELECT count(*)::int c FROM tasks WHERE org_id = ${org} AND status NOT IN ('done','cancelled') AND due_date BETWEEN ${today()} AND ${addDays(today(), 30)}`)), href: "/risk?tab=deadlines", hint: "Expiries in 60 days + tasks due in 30 days" },
    { key: "ai_activity", label: "AI Processing Activity", value: await n(sql`SELECT count(*)::int c FROM jobs WHERE org_id = ${org} AND status = 'succeeded' AND finished_at >= now() - interval '7 days'`), href: "/documents?status=processed", hint: "Jobs completed in the last 7 days" },
  ];
  let specific: Kpi[] = [];
  if (industry === "real_estate") {
    const ag = sql`${base} AND d.doc_type IN (${inList(RE_AGREEMENT)})`;
    const cl = await checklistSummaryForWorkspace(ctx, workspaceId);
    specific = [
      { key: "properties", label: "Active Properties", value: await n(sql`SELECT count(*)::int c FROM properties WHERE org_id = ${org} AND status = 'active' ${wsOnly}`), href: "/entities/properties" },
      { key: "agreements", label: "Active Agreements", value: await n(sql`SELECT count(*)::int c ${ag} AND d.status = 'processed'`), href: "/documents?type=agreements" },
      { key: "txn_review", label: "Transactions Under Review", value: await n(sql`SELECT count(*)::int c ${ag} AND d.review_status = 'in_review'`), href: "/contracts?status=in_review", tone: "warn" },
      { key: "pending_docs", label: "Pending Documentation", value: cl.missing, href: "/agreements", tone: "warn", hint: `${cl.subjects} properties checked against their checklists` },
      { key: "payment_due", label: "Upcoming Payment Obligations", value: await n(sql`SELECT count(*)::int c FROM tasks WHERE org_id = ${org} AND source = 'obligation' AND status NOT IN ('done','cancelled') AND due_date <= ${addDays(today(), 30)}`), href: "/tasks?source=obligation" },
      { key: "high_risk_txn", label: "High-Risk Transactions", value: await n(sql`SELECT count(*)::int c ${ag} AND d.risk_level IN ('critical','high')`), href: "/documents?risk=high&type=agreements", tone: "bad" },
    ];
  } else if (industry === "legal") {
    specific = [
      { key: "matters", label: "Active Matters", value: await n(sql`SELECT count(*)::int c FROM matters WHERE org_id = ${org} AND status = 'open' ${wsOnly}`), href: "/entities/matters" },
      { key: "under_review", label: "Contracts Under Review", value: await n(sql`SELECT count(*)::int c ${base} AND d.doc_type IN (${inList(LEGAL_CONTRACT)}) AND d.review_status = 'in_review'`), href: "/contracts?status=in_review", tone: "warn" },
      { key: "hr_clauses", label: "High-Risk Clauses", value: await n(sql`SELECT count(*)::int c FROM risk_findings WHERE org_id = ${org} AND level IN ('critical','high') AND status IN ('open','rejected','legal_review','escalated') ${wsOnly}`), href: "/risk?level=high", tone: "bad" },
      { key: "client_reviews", label: "Pending Client Reviews", value: await n(sql`SELECT count(*)::int c FROM approvals WHERE org_id = ${org} AND status IN ('pending','changes_requested') AND kind = 'contract' ${wsOnly}`), href: "/tasks?tab=approvals", tone: "warn" },
      { key: "renewals", label: "Upcoming Contract Renewals", value: await n(sql`SELECT count(*)::int c FROM documents d WHERE ${vis} ${ws} AND d.expiry_date BETWEEN ${today()} AND ${addDays(today(), 60)} AND d.archived_at IS NULL`), href: "/risk?tab=deadlines" },
      { key: "legal_tasks", label: "Outstanding Legal Tasks", value: await n(sql`SELECT count(*)::int c FROM tasks WHERE org_id = ${org} AND status NOT IN ('done','cancelled') ${wsOnly}`), href: "/tasks" },
    ];
  } else {
    const fin = sql`${base} AND d.doc_type IN ('bank_statement','balance_sheet','profit_loss','cash_flow','annual_report','tax_return','gst_document','income_statement','invoice','audit_report','financial_projection')`;
    specific = [
      { key: "fin_docs", label: "Financial Documents Processed", value: await n(sql`SELECT count(*)::int c ${fin} AND d.status = 'processed'`), href: "/finance?tab=documents", tone: "good" },
      { key: "loans", label: "Loan Applications Under Review", value: await n(sql`SELECT count(*)::int c FROM loan_applications WHERE org_id = ${org} AND status = 'under_review' ${wsOnly}`), href: "/finance?tab=loans" },
      { key: "recon", label: "Reconciliation Exceptions", value: (await n(sql`SELECT count(*)::int c FROM reconciliation_records WHERE org_id = ${org} AND status = 'exception' ${wsOnly}`)) + (await n(sql`SELECT count(*)::int c FROM risk_findings WHERE org_id = ${org} AND category = 'Reconciliation discrepancies' AND status = 'open' ${wsOnly}`)), href: "/finance?tab=reconciliation", tone: "warn" },
      { key: "covenants", label: "Covenant Breaches or Alerts", value: await n(sql`SELECT count(*)::int c FROM covenants WHERE org_id = ${org} AND status IN ('breach','warning')`), href: "/finance?tab=covenants", tone: "bad" },
      { key: "fin_reviews", label: "Outstanding Financial Reviews", value: await n(sql`SELECT count(*)::int c ${fin} AND d.review_status <> 'approved'`), href: "/documents?review=pending&type=financial", tone: "warn" },
      { key: "hr_txn", label: "High-Risk Transactions", value: await n(sql`SELECT count(*)::int c FROM bank_transactions t JOIN financial_records r ON r.id = t.record_id WHERE t.org_id = ${org} AND t.is_anomaly = true`), href: "/finance?tab=bank&flag=anomaly", tone: "bad" },
    ];
  }
  return { industry, kpis: [...specific, ...common] };
}

export async function riskDistribution(ctx: Ctx, workspaceId: string | null, range: Range) {
  const ws = workspaceId ? sql`AND d.workspace_id = ${workspaceId}` : sql``;
  const rows = await q<{ level: string; c: number }>(sql`SELECT COALESCE(d.risk_level::text,'unrated') level, count(*)::int c FROM documents d WHERE ${docVisibleAs(ctx, "d")} ${ws} AND d.is_knowledge = false AND d.archived_at IS NULL AND d.created_at >= ${range.from} AND d.created_at < ${range.to} GROUP BY 1`);
  return ["critical", "high", "medium", "low", "info", "unrated"].map((level) => ({ level, count: rows.find((r) => r.level === level)?.c ?? 0 }));
}

export async function recentDocuments(ctx: Ctx, workspaceId: string | null, limit = 6) {
  const ws = workspaceId ? sql`AND d.workspace_id = ${workspaceId}` : sql``;
  return q(sql`SELECT d.id, d.name, d.doc_type, d.status, d.risk_level, d.risk_score, d.created_at FROM documents d WHERE ${docVisibleAs(ctx, "d")} ${ws} AND d.is_knowledge = false AND d.archived_at IS NULL ORDER BY d.created_at DESC LIMIT ${limit}`);
}

export async function upcomingDeadlines(ctx: Ctx, workspaceId: string | null, days = 90) {
  const ws = workspaceId ? sql`AND d.workspace_id = ${workspaceId}` : sql``;
  const docs = await q<{ id: string; name: string; date: string; doc_type: string | null }>(sql`SELECT d.id, d.name, d.expiry_date::text date, d.doc_type FROM documents d WHERE ${docVisibleAs(ctx, "d")} ${ws} AND d.expiry_date BETWEEN ${today()} AND ${addDays(today(), days)} AND d.archived_at IS NULL ORDER BY d.expiry_date LIMIT 20`);
  const tasks = await q<{ id: string; title: string; date: string; priority: string }>(sql`SELECT id, title, due_date::text date, priority FROM tasks WHERE org_id = ${ctx.orgId} AND status NOT IN ('done','cancelled') AND due_date BETWEEN ${today()} AND ${addDays(today(), days)} ORDER BY due_date LIMIT 20`);
  return [...docs.map((d) => ({ kind: "expiry" as const, id: d.id, title: d.name, date: d.date, href: `/documents/${d.id}`, sub: docTypeLabel(d.doc_type) })),
    ...tasks.map((t) => ({ kind: "task" as const, id: t.id, title: t.title, date: t.date, href: `/tasks`, sub: `Task, ${t.priority} priority` }))].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 12);
}

export async function workflowActivity(ctx: Ctx) {
  return q(sql`SELECT e.id, e.status, e.started_at, w.name FROM workflow_executions e JOIN workflows w ON w.id = e.workflow_id WHERE e.org_id = ${ctx.orgId} ORDER BY e.started_at DESC LIMIT 6`);
}
export async function recentActivity(ctx: Ctx, limit = 8) {
  return q(sql`SELECT id, action, entity_type, entity_id, actor_label, created_at FROM audit_logs WHERE org_id = ${ctx.orgId} AND action NOT LIKE 'contract.expiring%' ORDER BY created_at DESC LIMIT ${limit}`);
}
export async function processingPerformance(ctx: Ctx) {
  const r = await q<{ total: number; ok: number; failed: number; review: number; avg_s: number | null }>(sql`
    SELECT count(*)::int total, count(*) FILTER (WHERE status = 'processed')::int ok, count(*) FILTER (WHERE status = 'failed')::int failed, count(*) FILTER (WHERE status = 'needs_review')::int review,
           avg(EXTRACT(EPOCH FROM (updated_at - created_at))) FILTER (WHERE status = 'processed') avg_s FROM documents WHERE org_id = ${ctx.orgId} AND is_knowledge = false AND archived_at IS NULL`);
  const a = r[0]; return { total: a.total, processed: a.ok, failed: a.failed, needsReview: a.review, avgSeconds: a.avg_s === null ? null : Math.round(Number(a.avg_s) * 10) / 10 };
}

export async function recommendations(ctx: Ctx, workspaceId: string | null) {
  const out: { text: string; href: string; tone: "bad" | "warn" | "neutral" }[] = [];
  const ws = workspaceId ? sql`AND workspace_id = ${workspaceId}` : sql``;
  const unassigned = await n(sql`SELECT count(*)::int c FROM risk_findings WHERE org_id = ${ctx.orgId} AND level IN ('critical','high') AND status = 'open' AND owner_id IS NULL ${ws}`);
  if (unassigned) out.push({ text: `${unassigned} critical/high finding(s) have no owner. Assign reviewers.`, href: "/risk?level=high&owner=none", tone: "bad" });
  const exp30 = await n(sql`SELECT count(*)::int c FROM documents d WHERE ${docVisibleAs(ctx, "d")} ${workspaceId ? sql`AND d.workspace_id = ${workspaceId}` : sql``} AND d.expiry_date BETWEEN ${today()} AND ${addDays(today(), 30)} AND d.archived_at IS NULL`);
  if (exp30) out.push({ text: `${exp30} contract(s) expire within 30 days. Decide on renewal or exit.`, href: "/risk?tab=deadlines", tone: "warn" });
  const failed = await n(sql`SELECT count(*)::int c FROM documents WHERE org_id = ${ctx.orgId} AND status IN ('failed','needs_review') AND archived_at IS NULL`);
  if (failed) out.push({ text: `${failed} document(s) failed processing or need manual review.`, href: "/documents?status=failed", tone: "warn" });
  const breach = await n(sql`SELECT count(*)::int c FROM covenants WHERE org_id = ${ctx.orgId} AND status = 'breach'`);
  if (breach) out.push({ text: `${breach} financial covenant(s) are in breach. Escalate to credit.`, href: "/finance?tab=covenants", tone: "bad" });
  const pend = await n(sql`SELECT count(*)::int c FROM approvals WHERE org_id = ${ctx.orgId} AND status = 'pending' AND created_at < now() - interval '3 days'`);
  if (pend) out.push({ text: `${pend} approval(s) have waited more than 3 days.`, href: "/tasks?tab=approvals", tone: "warn" });
  const noreview = await n(sql`SELECT count(*)::int c FROM documents d WHERE ${docVisibleAs(ctx, "d")} ${workspaceId ? sql`AND d.workspace_id = ${workspaceId}` : sql``} AND d.status = 'processed' AND d.review_status = 'not_started' AND d.is_knowledge = false AND d.archived_at IS NULL`);
  if (noreview) out.push({ text: `${noreview} processed document(s) have not started review.`, href: "/documents?review=not_started", tone: "neutral" });
  return out;
}

/** Executive summary composed from actual tenant data. An LLM (if configured) may rephrase it, but the facts come from SQL. */
export async function executiveSummary(ctx: Ctx, workspaceId: string | null, range: Range) {
  const { industry, kpis } = await dashboardKpis(ctx, workspaceId, range);
  const dist = await riskDistribution(ctx, workspaceId, range);
  const perf = await processingPerformance(ctx);
  const recs = await recommendations(ctx, workspaceId);
  const k = (key: string) => kpis.find((x) => x.key === key)?.value ?? 0;
  const lines: string[] = [];
  lines.push(`${k("docs")} document(s) in scope, ${k("processed")} processed${perf.failed ? `, ${perf.failed} failed` : ""}${perf.needsReview ? `, ${perf.needsReview} need manual attention` : ""}.`);
  const hi = dist.filter((d) => d.level === "critical" || d.level === "high").reduce((s, d) => s + d.count, 0);
  lines.push(hi ? `${hi} document(s) are rated high or critical risk (${dist.filter((d) => d.count && ["critical", "high"].includes(d.level)).map((d) => `${d.count} ${LEVEL_LABEL[d.level as "critical"].toLowerCase()}`).join(", ")}).` : "No documents are currently rated high or critical risk.");
  if (industry === "legal") lines.push(`${k("matters")} active matter(s); ${k("hr_clauses")} open high-risk clause finding(s); ${k("renewals")} contract(s) up for renewal within 60 days.`);
  if (industry === "real_estate") lines.push(`${k("properties")} active propert${k("properties") === 1 ? "y" : "ies"}, ${k("agreements")} agreement(s) processed; ${k("pending_docs")} supporting document(s) still missing against checklists.`);
  if (industry === "finance") lines.push(`${k("loans")} loan application(s) under review; ${k("recon")} reconciliation exception(s); ${k("covenants")} covenant alert(s).`);
  if (recs.length) lines.push(`Priorities: ${recs.slice(0, 3).map((r) => r.text).join(" ")}`);
  return { text: lines.join(" "), asOf: fmtDate(today()), industry, facts: { kpis: kpis.map((x) => ({ label: x.label, value: x.value })), dist }, engine: "sql" as const };
}
