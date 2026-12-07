import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "../db";
import type { Ctx } from "../auth/session";
import { docVisible } from "../access";
import { computeRatios, checkCovenant, type CovenantOp, type StatementFigures, type RatioResult } from "../finance/ratios";
import { compareFigures } from "../compare";
import { audit } from "../audit";
import { HttpError } from "../http";

type Scope = { partyId?: string | null; loanId?: string | null; documentIds?: string[] };
const STATEMENT_KINDS = ["balance_sheet", "profit_loss", "cash_flow", "annual_report", "income_statement"];

export type Provenance = Record<string, { documentId: string; name: string; kind: string; period: string | null }>;

export async function figuresForScope(ctx: Ctx, scope: Scope) {
  const db = await getDb();
  const conds = [docVisible(ctx), inArray(schema.financialRecords.kind, STATEMENT_KINDS)];
  if (scope.partyId) conds.push(eq(schema.financialRecords.partyId, scope.partyId));
  if (scope.loanId) conds.push(eq(schema.financialRecords.loanId, scope.loanId));
  if (scope.documentIds?.length) conds.push(inArray(schema.financialRecords.documentId, scope.documentIds));
  const recs = await db.select({ r: schema.financialRecords, name: schema.documents.name }).from(schema.financialRecords).innerJoin(schema.documents, eq(schema.documents.id, schema.financialRecords.documentId)).where(and(...conds)).orderBy(desc(schema.financialRecords.createdAt));
  const current: StatementFigures = {}, previous: StatementFigures = {}; const provenance: Provenance = {}; let unit = "units";
  // Never mix figures from different entities: merge only records belonging to the same party as the most recent one
  // (or, for records with no party, only the same document).
  const anchor = recs[0]?.r;
  const same = recs.filter(({ r }) => (anchor?.partyId ? r.partyId === anchor.partyId : r.documentId === anchor?.documentId));
  for (const { r, name } of same) {
    const d = r.data as { current?: StatementFigures; previous?: StatementFigures; unit?: string };
    unit = d.unit && d.unit !== "units" ? d.unit : unit;
    for (const [k, v] of Object.entries(d.current ?? {})) if (typeof v === "number" && (current as Record<string, number | null | undefined>)[k] == null) { (current as Record<string, number>)[k] = v; provenance[k] = { documentId: r.documentId!, name, kind: r.kind, period: r.periodLabel }; }
    for (const [k, v] of Object.entries(d.previous ?? {})) if (typeof v === "number" && (previous as Record<string, number | null | undefined>)[k] == null) (previous as Record<string, number>)[k] = v;
  }
  return { current, previous, provenance, unit, records: same.length, partyId: anchor?.partyId ?? null };
}

/** Parties that have financial statements visible to the user (used to compute ratios entity by entity). */
export async function statementParties(ctx: Ctx) {
  const db = await getDb();
  const rows = await db.selectDistinct({ id: schema.parties.id, name: schema.parties.name }).from(schema.financialRecords).innerJoin(schema.documents, eq(schema.documents.id, schema.financialRecords.documentId)).innerJoin(schema.parties, eq(schema.parties.id, schema.financialRecords.partyId)).where(and(docVisible(ctx), inArray(schema.financialRecords.kind, STATEMENT_KINDS)));
  return rows;
}

export async function ratiosForScope(ctx: Ctx, scope: Scope) {
  const f = await figuresForScope(ctx, scope);
  const cur = computeRatios(f.current), prev = f.previous && Object.keys(f.previous).length ? computeRatios(f.previous) : null;
  const rows = cur.map((r) => { const p = prev?.find((x) => x.key === r.key); return { ...r, previous: p?.value ?? null }; });
  const labels = { revenue: "Revenue", cogs: "Cost of goods sold", grossProfit: "Gross profit", operatingIncome: "Operating income", netIncome: "Net income", interestExpense: "Interest expense", currentAssets: "Current assets", currentLiabilities: "Current liabilities", totalAssets: "Total assets", totalLiabilities: "Total liabilities", totalEquity: "Total equity", totalDebt: "Total debt", inventory: "Inventory", cash: "Cash" };
  return { ratios: rows as (RatioResult & { previous: number | null })[], figures: compareFigures(f.previous as Record<string, number>, f.current as Record<string, number>, labels), provenance: f.provenance, unit: f.unit, records: f.records, hasPrevious: !!prev };
}

export async function evaluateCovenants(ctx: Ctx, loanId?: string | null) {
  const db = await getDb();
  const cov = await db.select().from(schema.covenants).where(loanId ? and(eq(schema.covenants.orgId, ctx.orgId), eq(schema.covenants.loanId, loanId)) : eq(schema.covenants.orgId, ctx.orgId));
  const out: (typeof cov[number] & { value: number | null; note: string })[] = [];
  const cache = new Map<string, RatioResult[]>();
  for (const c of cov) {
    let value: number | null = null, note = "";
    const [loan] = c.loanId ? await db.select().from(schema.loanApplications).where(eq(schema.loanApplications.id, c.loanId)) : [];
    const key = loan?.borrowerId ?? "all";
    if (!cache.has(key)) cache.set(key, (await ratiosForScope(ctx, loan?.borrowerId ? { partyId: loan.borrowerId } : {})).ratios);
    const r = cache.get(key)!.find((x) => x.key === c.metric);
    if (c.metric === "dscr") note = "DSCR needs scheduled debt service, which is not in the uploaded statements. Provide it to evaluate.";
    else if (r?.status === "ok") value = r.value; else note = "Insufficient statement data for this metric.";
    const th = Number(c.threshold); let status = checkCovenant(value, c.operator as CovenantOp, th) as string;
    if (status === "pass" && value !== null && Math.abs(value - th) / (Math.abs(th) || 1) < 0.1) status = "warning";
    await db.update(schema.covenants).set({ status, lastValue: value === null ? null : String(value) }).where(eq(schema.covenants.id, c.id));
    out.push({ ...c, status, lastValue: value === null ? null : String(value), value, note });
  }
  return out;
}

export async function bankSummary(ctx: Ctx, documentId: string) {
  const db = await getDb();
  const [r] = await db.select().from(schema.financialRecords).where(and(eq(schema.financialRecords.documentId, documentId), eq(schema.financialRecords.orgId, ctx.orgId), eq(schema.financialRecords.kind, "bank_statement")));
  if (!r) throw new HttpError(404, "not_found", "No bank statement analysis for this document");
  return r;
}

/** Reconcile invoices against bank credits: deterministic exact/tolerance match on amount, then reference text. */
export async function autoReconcile(ctx: Ctx, workspaceId: string | null, tolerance = 0.01) {
  const db = await getDb();
  const invs = await db.select({ r: schema.financialRecords, name: schema.documents.name }).from(schema.financialRecords).innerJoin(schema.documents, eq(schema.documents.id, schema.financialRecords.documentId)).where(and(docVisible(ctx), eq(schema.financialRecords.kind, "invoice")));
  const txns = await db.select().from(schema.bankTransactions).where(eq(schema.bankTransactions.orgId, ctx.orgId));
  let created = 0;
  for (const { r, name } of invs) {
    const amt = Number((r.data as { total?: number }).total ?? 0); if (!amt) continue;
    const m = txns.find((t) => Math.abs(Number(t.credit) - amt) <= tolerance);
    await db.insert(schema.reconciliationRecords).values({ orgId: ctx.orgId, workspaceId, kind: "invoice_vs_bank", reference: name, leftLabel: "Invoice", rightLabel: m ? `${m.txnDate} ${m.description}` : "No matching bank credit", leftAmount: String(amt), rightAmount: m ? m.credit : null, status: m ? "matched" : "exception", note: m ? "Matched on amount" : "No credit with this amount found in imported statements" });
    created++;
  }
  await audit(ctx, "finance.auto_reconcile", "reconciliation", null, { created });
  return created;
}
export { sql };
