import { sql, type SQL } from "drizzle-orm";
import ExcelJS from "exceljs";
import { getDb } from "../db";
import type { Ctx } from "../auth/session";
import { docVisibleAs } from "../access";
import { buildPdf, type PdfBlock } from "../pdfgen";
import { docTypeLabel } from "../documents/classify";
import { fmtDate, today, addDays } from "../dates";
import { LEVEL_LABEL } from "../contracts/scoring";

export const REPORT_KINDS = [
  { kind: "document_processing", label: "Document Processing", group: "Documents", description: "Processing status, duration and failures for every document." },
  { kind: "contract_risk", label: "Contract Risk", group: "Contracts", description: "Risk score and level per contract with finding counts." },
  { kind: "clause_analysis", label: "Clause Analysis", group: "Contracts", description: "Clause types found across the portfolio and findings per clause type." },
  { kind: "agreement_completeness", label: "Agreement Completeness", group: "Contracts", description: "Checklist completeness for properties, matters and loans." },
  { kind: "financial_analysis", label: "Financial Analysis", group: "Finance", description: "Financial records with key balances and deterministic figures." },
  { kind: "bank_statement", label: "Bank Statement", group: "Finance", description: "Cash-flow summary and flags per bank statement." },
  { kind: "reconciliation", label: "Reconciliation", group: "Finance", description: "Reconciliation exceptions and discrepancy findings." },
  { kind: "risk", label: "Risk Register", group: "Risk", description: "All risk findings with owner, status and due date." },
  { kind: "workflow_performance", label: "Workflow Performance", group: "Operations", description: "Executions, success rate and failures per workflow." },
  { kind: "audit", label: "Audit", group: "Governance", description: "Audit trail of actions in the selected period." },
] as const;
export type ReportKind = (typeof REPORT_KINDS)[number]["kind"];
export type ReportParams = { from?: string; to?: string; workspaceId?: string | null; documentId?: string | null; level?: string | null };
export type Report = { kind: ReportKind; title: string; generatedAt: string; params: ReportParams; summary: string[]; columns: { key: string; label: string }[]; rows: Record<string, string | number | null>[]; sources: { documentId: string; name: string }[]; chart?: { label: string; value: number }[] };

async function rows<T = Record<string, unknown>>(q: SQL): Promise<T[]> { const db = await getDb(); return (await db.execute(q)).rows as T[]; }
const d = (v: unknown) => (v ? fmtDate(String(v).slice(0, 10)) : "-");

export async function runReport(ctx: Ctx, kind: ReportKind, p: ReportParams = {}): Promise<Report> {
  const from = p.from || addDays(today(), -365), to = p.to ? addDays(p.to, 1) : addDays(today(), 1);
  const ws = p.workspaceId ?? ctx.workspaceId ?? null;
  const dws = ws ? sql`AND d.workspace_id = ${ws}` : sql``, vis = docVisibleAs(ctx, "d");
  const meta = REPORT_KINDS.find((k) => k.kind === kind)!;
  const out: Report = { kind, title: meta.label + " Report", generatedAt: new Date().toISOString(), params: p, summary: [], columns: [], rows: [], sources: [] };
  const src = (list: { id: string; name: string }[]) => { out.sources = list.slice(0, 200).map((x) => ({ documentId: x.id, name: x.name })); };

  if (kind === "document_processing") {
    const r = await rows<{ id: string; name: string; doc_type: string; status: string; page_count: number; secs: number | null; created_at: string; failed_stage: string | null; err: string | null }>(sql`
      SELECT d.id, d.name, d.doc_type, d.status, d.page_count, EXTRACT(EPOCH FROM (d.updated_at - d.created_at)) secs, d.created_at,
        (SELECT s.stage FROM processing_stages s WHERE s.document_id = d.id AND s.status = 'failed' LIMIT 1) failed_stage, (SELECT s.error FROM processing_stages s WHERE s.document_id = d.id AND s.status = 'failed' LIMIT 1) err
      FROM documents d WHERE ${vis} ${dws} AND d.is_knowledge = false AND d.created_at >= ${from} AND d.created_at < ${to} ORDER BY d.created_at DESC`);
    out.columns = [["name", "Document"], ["type", "Type"], ["status", "Status"], ["pages", "Pages"], ["secs", "Seconds"], ["uploaded", "Uploaded"], ["failed", "Failed stage"], ["error", "Error"]].map(([key, label]) => ({ key, label }));
    out.rows = r.map((x) => ({ name: x.name, type: docTypeLabel(x.doc_type), status: x.status, pages: x.page_count, secs: x.secs === null ? null : Math.round(Number(x.secs) * 10) / 10, uploaded: d(x.created_at), failed: x.failed_stage, error: x.err }));
    const by = (s: string) => r.filter((x) => x.status === s).length;
    out.summary = [`${r.length} document(s) in the period: ${by("processed")} processed, ${by("failed")} failed, ${by("needs_review")} need review, ${by("processing") + by("uploaded")} in progress.`];
    out.chart = ["processed", "failed", "needs_review", "processing", "uploaded"].map((s) => ({ label: s, value: by(s) })); src(r);
  } else if (kind === "contract_risk" || kind === "risk") {
    if (kind === "contract_risk") {
      const r = await rows<{ id: string; name: string; doc_type: string; risk_score: number | null; risk_level: string | null; review_status: string; expiry_date: string | null; nf: number; crit: number }>(sql`
        SELECT d.id, d.name, d.doc_type, d.risk_score, d.risk_level, d.review_status, d.expiry_date,
          (SELECT count(*)::int FROM risk_findings f WHERE f.document_id = d.id AND f.status NOT IN ('accepted','resolved')) nf,
          (SELECT count(*)::int FROM risk_findings f WHERE f.document_id = d.id AND f.level IN ('critical','high') AND f.status NOT IN ('accepted','resolved')) crit
        FROM documents d WHERE ${vis} ${dws} AND d.is_knowledge = false AND d.risk_score IS NOT NULL AND d.created_at >= ${from} AND d.created_at < ${to} ORDER BY d.risk_score DESC`);
      out.columns = [["name", "Contract"], ["type", "Type"], ["score", "Risk score"], ["level", "Risk level"], ["open", "Open findings"], ["high", "Critical/High"], ["review", "Review status"], ["expiry", "Expiry"]].map(([key, label]) => ({ key, label }));
      out.rows = r.map((x) => ({ name: x.name, type: docTypeLabel(x.doc_type), score: x.risk_score, level: x.risk_level ? LEVEL_LABEL[x.risk_level as "high"] : "-", open: x.nf, high: x.crit, review: x.review_status, expiry: d(x.expiry_date) }));
      out.summary = [`${r.length} scored document(s); ${r.filter((x) => x.risk_level === "critical" || x.risk_level === "high").length} rated high or critical. Scores follow methodology fortiv-risk-v1.`];
      const lv = ["critical", "high", "medium", "low", "info"]; out.chart = lv.map((l) => ({ label: l, value: r.filter((x) => x.risk_level === l).length })); src(r);
    } else {
      const lvl = p.level && p.level !== "all" ? sql`AND f.level = ${p.level}` : sql``;
      const r = await rows<{ doc_id: string | null; dname: string | null; category: string; level: string; title: string; status: string; page: number | null; owner: string | null; due_date: string | null; created_at: string; source: string }>(sql`
        SELECT f.document_id doc_id, d.name dname, f.category, f.level, f.title, f.status, f.page, u.name owner, f.due_date, f.created_at, f.source
        FROM risk_findings f LEFT JOIN documents d ON d.id = f.document_id LEFT JOIN users u ON u.id = f.owner_id
        WHERE f.org_id = ${ctx.orgId} ${ws ? sql`AND (f.workspace_id = ${ws})` : sql``} ${lvl} AND f.created_at >= ${from} AND f.created_at < ${to} AND (d.id IS NULL OR d.id IN (SELECT d.id FROM documents d WHERE ${vis}))
        ORDER BY array_position(ARRAY['critical','high','medium','low','info']::text[], f.level::text), f.created_at DESC`);
      out.columns = [["title", "Finding"], ["category", "Category"], ["level", "Level"], ["status", "Status"], ["doc", "Document"], ["page", "Page"], ["owner", "Owner"], ["due", "Due"], ["source", "Source"]].map(([key, label]) => ({ key, label }));
      out.rows = r.map((x) => ({ title: x.title, category: x.category, level: LEVEL_LABEL[x.level as "high"], status: x.status, doc: x.dname, page: x.page, owner: x.owner, due: d(x.due_date), source: x.source }));
      const open = r.filter((x) => !["accepted", "resolved"].includes(x.status));
      out.summary = [`${r.length} finding(s); ${open.length} open. ${open.filter((x) => x.level === "critical" || x.level === "high").length} critical/high.`];
      out.chart = ["critical", "high", "medium", "low", "info"].map((l) => ({ label: l, value: open.filter((x) => x.level === l).length }));
      src(r.filter((x) => x.doc_id).map((x) => ({ id: x.doc_id!, name: x.dname ?? "" })));
    }
  } else if (kind === "clause_analysis") {
    const r = await rows<{ clause_type: string; n: number; docs: number; findings: number; avg_conf: number }>(sql`
      SELECT c.clause_type, count(*)::int n, count(DISTINCT c.document_id)::int docs, avg(c.confidence)::float avg_conf,
        (SELECT count(*)::int FROM risk_findings f WHERE f.org_id = ${ctx.orgId} AND f.clause_type = c.clause_type AND f.status NOT IN ('accepted','resolved')) findings
      FROM extracted_clauses c JOIN documents d ON d.id = c.document_id WHERE ${vis} ${dws} AND d.created_at >= ${from} AND d.created_at < ${to} GROUP BY c.clause_type ORDER BY n DESC`);
    out.columns = [["type", "Clause type"], ["count", "Occurrences"], ["docs", "Documents"], ["findings", "Open findings"], ["conf", "Avg. extraction confidence"]].map(([key, label]) => ({ key, label }));
    out.rows = r.map((x) => ({ type: x.clause_type, count: x.n, docs: x.docs, findings: x.findings, conf: Math.round(x.avg_conf * 100) / 100 }));
    out.summary = [`${r.reduce((s, x) => s + x.n, 0)} clause(s) across ${new Set(r.map((x) => x.clause_type)).size} type(s).`]; out.chart = r.slice(0, 10).map((x) => ({ label: x.clause_type, value: x.n }));
  } else if (kind === "agreement_completeness") {
    const { checklistFor } = await import("./agreement");
    const db = await getDb();
    const props = (await db.execute(sql`SELECT id, name FROM properties WHERE org_id = ${ctx.orgId} ${ws ? sql`AND workspace_id = ${ws}` : sql``}`)).rows as { id: string; name: string }[];
    const matters = (await db.execute(sql`SELECT id, title name FROM matters WHERE org_id = ${ctx.orgId} ${ws ? sql`AND workspace_id = ${ws}` : sql``}`)).rows as { id: string; name: string }[];
    const loans = (await db.execute(sql`SELECT l.id, COALESCE(p.name,'Loan') || ' - ' || COALESCE(l.product_type,'') name FROM loan_applications l LEFT JOIN parties p ON p.id = l.borrower_id WHERE l.org_id = ${ctx.orgId} ${ws ? sql`AND l.workspace_id = ${ws}` : sql``}`)).rows as { id: string; name: string }[];
    const list = [...props.map((x) => ({ ...x, t: "property" as const })), ...matters.map((x) => ({ ...x, t: "matter" as const })), ...loans.map((x) => ({ ...x, t: "loan" as const }))];
    out.columns = [["subject", "Subject"], ["kind", "Kind"], ["pct", "Completeness %"], ["missing", "Missing required"], ["verify", "Needs verification"], ["docs", "Documents"]].map(([key, label]) => ({ key, label }));
    for (const s of list) { const c = await checklistFor(ctx, s.t, s.id); out.rows.push({ subject: s.name, kind: s.t, pct: c.completeness, missing: c.missing, verify: c.requiresVerification, docs: c.total }); }
    out.summary = [`${list.length} subject(s) checked; average completeness ${out.rows.length ? Math.round(out.rows.reduce((s, x) => s + Number(x.pct), 0) / out.rows.length) : 0}%.`]; out.chart = out.rows.slice(0, 12).map((x) => ({ label: String(x.subject).slice(0, 18), value: Number(x.pct) }));
  } else if (kind === "financial_analysis" || kind === "bank_statement") {
    const k = kind === "bank_statement" ? sql`r.kind = 'bank_statement'` : sql`r.kind <> 'bank_statement'`;
    const r = await rows<{ id: string; document_id: string; dname: string; kind: string; period_label: string | null; data: Record<string, unknown>; party: string | null }>(sql`
      SELECT r.id, r.document_id, d.name dname, r.kind, r.period_label, r.data, p.name party FROM financial_records r JOIN documents d ON d.id = r.document_id LEFT JOIN parties p ON p.id = r.party_id
      WHERE ${vis} ${dws} AND ${k} AND r.created_at >= ${from} AND r.created_at < ${to} ORDER BY r.created_at DESC`);
    if (kind === "bank_statement") {
      out.columns = [["doc", "Statement"], ["holder", "Account holder"], ["account", "Account"], ["period", "Period"], ["inflow", "Total inflow"], ["outflow", "Total outflow"], ["net", "Net"], ["txns", "Transactions"], ["anomalies", "Flagged"], ["recon", "Reconciles"]].map(([key, label]) => ({ key, label }));
      out.rows = r.map((x) => { const t = (x.data.totals ?? {}) as Record<string, number>; const rc = (x.data.reconciliation ?? {}) as { ok?: boolean }; return { doc: x.dname, holder: (x.data.holder as string) ?? x.party, account: (x.data.accountMasked as string) ?? "-", period: x.period_label, inflow: t.inflow ?? null, outflow: t.outflow ?? null, net: t.net ?? null, txns: t.count ?? null, anomalies: (x.data.anomalies as number) ?? 0, recon: rc.ok ? "Yes" : "No" }; });
    } else {
      out.columns = [["doc", "Document"], ["kind", "Statement"], ["entity", "Entity"], ["period", "Period"], ["unit", "Unit"], ["items", "Line items"]].map(([key, label]) => ({ key, label }));
      out.rows = r.map((x) => ({ doc: x.dname, kind: x.kind, entity: x.party, period: x.period_label, unit: (x.data.unit as string) ?? null, items: Array.isArray(x.data.matched) ? (x.data.matched as unknown[]).length : null }));
    }
    out.summary = [`${r.length} record(s). Figures are extracted and calculated deterministically; ratios are listed in the Finance workspace with their formulas and inputs.`]; src(r.map((x) => ({ id: x.document_id, name: x.dname })));
  } else if (kind === "reconciliation") {
    const rr = await rows<{ kind: string; reference: string | null; la: string | null; ra: string | null; status: string; note: string | null }>(sql`SELECT kind, reference, left_amount::text la, right_amount::text ra, status, note FROM reconciliation_records WHERE org_id = ${ctx.orgId} ${ws ? sql`AND workspace_id = ${ws}` : sql``} ORDER BY created_at DESC`);
    const ff = await rows<{ title: string; level: string; status: string; dname: string | null; explanation: string; doc_id: string | null }>(sql`SELECT f.title, f.level, f.status, d.name dname, f.explanation, f.document_id doc_id FROM risk_findings f LEFT JOIN documents d ON d.id = f.document_id WHERE f.org_id = ${ctx.orgId} AND f.category = 'Reconciliation discrepancies' ORDER BY f.created_at DESC`);
    out.columns = [["source", "Source"], ["ref", "Reference"], ["left", "Left amount"], ["right", "Right amount"], ["diff", "Difference"], ["status", "Status"], ["note", "Detail"]].map(([key, label]) => ({ key, label }));
    out.rows = [...rr.map((x) => ({ source: x.kind, ref: x.reference, left: x.la ? Number(x.la) : null, right: x.ra ? Number(x.ra) : null, diff: x.la && x.ra ? Math.round((Number(x.la) - Number(x.ra)) * 100) / 100 : null, status: x.status, note: x.note })), ...ff.map((x) => ({ source: "statement check", ref: x.dname, left: null, right: null, diff: null, status: x.status, note: x.explanation }))];
    out.summary = [`${rr.filter((x) => x.status === "exception").length} open reconciliation exception(s) and ${ff.length} statement discrepancy finding(s).`]; src(ff.filter((x) => x.doc_id).map((x) => ({ id: x.doc_id!, name: x.dname ?? "" })));
  } else if (kind === "workflow_performance") {
    const r = await rows<{ name: string; status: string; runs: number; ok: number; failed: number; last: string | null }>(sql`
      SELECT w.name, w.status, count(e.id)::int runs, count(e.id) FILTER (WHERE e.status = 'succeeded')::int ok, count(e.id) FILTER (WHERE e.status = 'failed')::int failed, max(e.started_at) last
      FROM workflows w LEFT JOIN workflow_executions e ON e.workflow_id = w.id AND e.started_at >= ${from} AND e.started_at < ${to} WHERE w.org_id = ${ctx.orgId} GROUP BY w.id ORDER BY runs DESC`);
    out.columns = [["name", "Workflow"], ["status", "Status"], ["runs", "Executions"], ["ok", "Succeeded"], ["failed", "Failed"], ["rate", "Success rate %"], ["last", "Last run"]].map(([key, label]) => ({ key, label }));
    out.rows = r.map((x) => ({ name: x.name, status: x.status, runs: x.runs, ok: x.ok, failed: x.failed, rate: x.runs ? Math.round((x.ok / x.runs) * 100) : null, last: d(x.last) }));
    out.summary = [`${r.length} workflow(s); ${r.reduce((s, x) => s + x.runs, 0)} execution(s) in the period.`]; out.chart = r.slice(0, 10).map((x) => ({ label: x.name.slice(0, 18), value: x.runs }));
  } else if (kind === "audit") {
    const r = await rows<{ created_at: string; actor_label: string | null; action: string; entity_type: string | null; entity_id: string | null; meta: Record<string, unknown> }>(sql`SELECT created_at, actor_label, action, entity_type, entity_id, meta FROM audit_logs WHERE org_id = ${ctx.orgId} AND created_at >= ${from} AND created_at < ${to} ORDER BY created_at DESC LIMIT 2000`);
    out.columns = [["at", "When"], ["actor", "Actor"], ["action", "Action"], ["entity", "Entity"], ["id", "Entity id"], ["detail", "Detail"]].map(([key, label]) => ({ key, label }));
    out.rows = r.map((x) => ({ at: new Date(x.created_at).toISOString().replace("T", " ").slice(0, 19), actor: x.actor_label, action: x.action, entity: x.entity_type, id: x.entity_id, detail: JSON.stringify(x.meta).slice(0, 160) }));
    out.summary = [`${r.length} audit event(s) in the period (latest 2,000 shown).`];
  }
  return out;
}

export async function reportToXlsx(r: Report): Promise<Buffer> {
  const wb = new ExcelJS.Workbook(); wb.creator = "Fortiv Intelligence"; wb.created = new Date();
  const ws = wb.addWorksheet(r.title.slice(0, 28));
  ws.addRow([r.title]).font = { bold: true, size: 14 };
  ws.addRow([`Generated ${r.generatedAt.slice(0, 19).replace("T", " ")} UTC`]);
  r.summary.forEach((s) => ws.addRow([s]));
  ws.addRow([]);
  const h = ws.addRow(r.columns.map((c) => c.label)); h.font = { bold: true }; h.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE3F0EF" } }; });
  for (const row of r.rows) ws.addRow(r.columns.map((c) => row[c.key] ?? ""));
  r.columns.forEach((_, i) => { ws.getColumn(i + 1).width = Math.min(48, Math.max(12, ...r.rows.slice(0, 50).map((x) => String(x[r.columns[i].key] ?? "").length + 2), r.columns[i].label.length + 2)); });
  if (r.sources.length) { const s = wb.addWorksheet("Sources"); s.addRow(["Document ID", "Document"]).font = { bold: true }; r.sources.forEach((x) => s.addRow([x.documentId, x.name])); s.getColumn(1).width = 40; s.getColumn(2).width = 50; }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function reportToPdf(r: Report): Promise<Buffer> {
  const blocks: PdfBlock[] = [{ type: "title", text: r.title }, { type: "p", text: `Generated ${r.generatedAt.slice(0, 19).replace("T", " ")} UTC` }, { type: "gap" }, ...r.summary.map((s) => ({ type: "p", text: s }) as PdfBlock), { type: "gap" }];
  const cols = r.columns.slice(0, 6), w = (595 - 112) / cols.length;
  blocks.push({ type: "row", cols: cols.map((c) => c.label), widths: cols.map(() => w), bold: true });
  for (const row of r.rows.slice(0, 400)) blocks.push({ type: "row", cols: cols.map((c) => String(row[c.key] ?? "")), widths: cols.map(() => w) });
  if (r.rows.length > 400) blocks.push({ type: "p", text: `... ${r.rows.length - 400} more row(s). Export to XLSX for the full data set.` });
  if (r.columns.length > 6) blocks.push({ type: "p", text: `Showing ${cols.length} of ${r.columns.length} columns. Export to XLSX for all columns.` });
  if (r.sources.length) { blocks.push({ type: "gap" }, { type: "h", text: "Sources" }); r.sources.slice(0, 40).forEach((s) => blocks.push({ type: "p", text: `${s.name} (${s.documentId})` })); }
  return buildPdf(blocks, { footer: "Fortiv Intelligence report. AI-assisted analysis; verify before relying." });
}

export function reportToCsv(r: Report): string {
  const esc = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [r.columns.map((c) => esc(c.label)).join(","), ...r.rows.map((row) => r.columns.map((c) => esc(row[c.key])).join(","))].join("\n");
}
