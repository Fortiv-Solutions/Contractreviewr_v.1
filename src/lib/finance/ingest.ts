import { eq } from "drizzle-orm";
import { schema, type DB } from "../db";
import type { ParseResult } from "../documents/parse";
import { analyzeBank, parseBankTable, parseBankText, maskAccount } from "./bank";
import { parseStatement } from "./statements";
import { computeRatios, type StatementFigures } from "./ratios";

export type FindingInput = {
  ruleId: string; category: string; level: "critical" | "high" | "medium" | "low" | "info"; title: string; explanation: string; excerpt?: string | null; page?: number | null;
  businessImpact: string; suggestedAction: string; confidence: number;
};
export type IngestResult = { findings: FindingInput[]; detail: string; recordId?: string; empty?: boolean };

const STATEMENT_TYPES = ["balance_sheet", "profit_loss", "cash_flow", "annual_report", "income_statement", "financial_projection"];
export const FINANCIAL_TYPES = ["bank_statement", "invoice", ...STATEMENT_TYPES];
const money = (n: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(n);

export async function ingestFinancial(db: DB, doc: { id: string; orgId: string; partyId: string | null; loanId: string | null; docType: string }, parsed: ParseResult): Promise<IngestResult> {
  await db.delete(schema.financialRecords).where(eq(schema.financialRecords.documentId, doc.id));
  const textLines = parsed.pages.flatMap((p) => p.text.split("\n"));
  if (doc.docType === "bank_statement") {
    const tbl = parsed.tables.find((t) => t.rows.some((r) => r.some((c) => /date/i.test(c)) && r.some((c) => /debit|withdraw|credit|deposit|amount/i.test(c))));
    const p = tbl ? parseBankTable(tbl.rows) : parseBankText(textLines);
    if (!p.txns.length) return { findings: [], detail: "No transaction rows could be parsed from this statement", empty: true };
    const a = analyzeBank(p.meta, p.txns);
    const [rec] = await db.insert(schema.financialRecords).values({
      orgId: doc.orgId, documentId: doc.id, partyId: doc.partyId, loanId: doc.loanId, kind: "bank_statement", periodStart: p.meta.periodStart, periodEnd: p.meta.periodEnd,
      periodLabel: p.meta.periodStart && p.meta.periodEnd ? `${p.meta.periodStart} to ${p.meta.periodEnd}` : null,
      data: { holder: p.meta.accountHolder, accountMasked: maskAccount(p.meta.accountNumber), openingBalance: p.meta.openingBalance, closingBalance: p.meta.closingBalance, monthly: a.monthly, totals: a.totals, categories: a.categories, recurring: a.recurring, reconciliation: a.reconciliation, income: a.income, duplicates: a.duplicates, anomalies: a.anomalies, unparsedRows: p.unparsed },
    }).returning();
    const rows = a.txns.map((t) => ({ orgId: doc.orgId, recordId: rec.id, txnDate: t.date, description: t.description, debit: String(t.debit), credit: String(t.credit), balance: t.balance === null ? null : String(t.balance), category: t.category, isRecurring: !!t.isRecurring, isDuplicate: !!t.isDuplicate, isAnomaly: !!t.isAnomaly, anomalyReason: t.anomalyReason, rowIndex: t.row }));
    for (let i = 0; i < rows.length; i += 200) await db.insert(schema.bankTransactions).values(rows.slice(i, i + 200));
    const f: FindingInput[] = [];
    const rc = a.reconciliation;
    if (rc.difference !== null && Math.abs(rc.difference) > 0.01) f.push({ ruleId: "BANK-RECON", category: "Reconciliation discrepancies", level: "high", title: "Statement does not reconcile to its closing balance", explanation: `Opening balance + credits - debits = ${money(rc.expectedClosing!)}, but the statement reports a closing balance of ${money(rc.reportedClosing!)} (difference ${money(rc.difference)}). Computed deterministically from the parsed rows.`, businessImpact: "Possible missing/altered rows or a tampered statement.", suggestedAction: "Obtain the statement directly from the bank and re-verify.", confidence: 0.95 });
    else if (rc.rowMismatches.length) f.push({ ruleId: "BANK-RUNNING", category: "Reconciliation discrepancies", level: "medium", title: `${rc.rowMismatches.length} running-balance mismatch(es)`, explanation: `First mismatch at row ${rc.rowMismatches[0].row}: expected ${money(rc.rowMismatches[0].expected)}, statement shows ${money(rc.rowMismatches[0].reported)}.`, businessImpact: "Row-level integrity of the statement is in doubt.", suggestedAction: "Verify the flagged rows against the bank record.", confidence: 0.9 });
    if (a.anomalies) { const top = a.txns.filter((t) => t.isAnomaly).slice(0, 3); f.push({ ruleId: "BANK-ANOMALY", category: "Unusual transactions", level: "medium", title: `${a.anomalies} unusual transaction(s)`, explanation: top.map((t) => `${t.date} ${t.description}: ${t.anomalyReason}`).join(" | "), excerpt: top[0] ? `${top[0].date} ${top[0].description}` : null, businessImpact: "Possible irregular activity or one-off exposure.", suggestedAction: "Ask the account holder to explain flagged transactions.", confidence: 0.75 }); }
    if (a.txns.some((t) => t.balance !== null && t.balance < 0)) f.push({ ruleId: "BANK-OVERDRAWN", category: "Liquidity risk indicators", level: "high", title: "Account went negative", explanation: "The running balance dropped below zero at least once in the period.", businessImpact: "Liquidity stress or reliance on overdraft.", suggestedAction: "Review overdraft usage and cash-flow cover.", confidence: 0.9 });
    if (p.unparsed) f.push({ ruleId: "BANK-UNPARSED", category: "Missing documentation", level: "info", title: `${p.unparsed} row(s) could not be parsed`, explanation: "Some lines looked like transactions but their amounts could not be read reliably.", businessImpact: "Totals may be incomplete.", suggestedAction: "Check the source layout or upload a CSV export.", confidence: 0.8 });
    return { findings: f, detail: `${a.totals.count} transactions, ${a.monthly.length} month(s), reconciliation ${rc.ok ? "OK" : "FAILED"}`, recordId: rec.id };
  }
  if (doc.docType === "invoice") {
    const text = parsed.pages.map((p) => p.text).join("\n");
    const tot = /total(?: amount)?(?: due| payable)?\s*[:\-]?\s*(?:rs\.?|inr)?\s*([\d,]+(?:\.\d+)?)/i.exec(text);
    if (!tot) return { findings: [], detail: "No invoice total could be found", empty: true };
    const no = /invoice\s*(?:no\.?|number)\s*[:\-]?\s*([A-Z0-9-]+)/i.exec(text)?.[1] ?? null;
    const [rec] = await db.insert(schema.financialRecords).values({ orgId: doc.orgId, documentId: doc.id, partyId: doc.partyId, loanId: doc.loanId, kind: "invoice", periodLabel: no, data: { total: Number(tot[1].replace(/,/g, "")), invoiceNo: no } }).returning();
    return { findings: [], detail: `Invoice ${no ?? ""} total ${money(Number(tot[1].replace(/,/g, "")))}`, recordId: rec.id };
  }
  // financial statements
  const rowsText = parsed.tables.length ? parsed.tables.flatMap((t) => t.rows.map((r) => r.join("  "))) : textLines;
  const st = parseStatement(rowsText);
  if (!st.matched.length) return { findings: [], detail: "No recognisable statement line items were found", empty: true };
  const kind = doc.docType === "income_statement" ? "profit_loss" : doc.docType;
  const [rec] = await db.insert(schema.financialRecords).values({
    orgId: doc.orgId, documentId: doc.id, partyId: doc.partyId, loanId: doc.loanId, kind, periodLabel: /FY\s?\d{4}-\d{2}/.exec(parsed.pages.map((p) => p.text).join(" "))?.[0] ?? null,
    data: { current: st.current, previous: st.previous, unit: st.unit, matched: st.matched, hasPrevious: st.hasPrevious },
  }).returning();
  const findings = statementFindings(st.current);
  return { findings, detail: `${st.matched.length} line items (${st.unit}), prior-period column ${st.hasPrevious ? "present" : "absent"}`, recordId: rec.id };
}

export function statementFindings(f: StatementFigures): FindingInput[] {
  const r = Object.fromEntries(computeRatios(f).map((x) => [x.key, x]));
  const out: FindingInput[] = [];
  const v = (k: string) => r[k]?.value ?? null;
  const add = (cond: boolean, x: FindingInput) => cond && out.push(x);
  add(v("current_ratio") !== null && v("current_ratio")! < 1, { ruleId: "FIN-CURRENT", category: "Liquidity risk indicators", level: "high", title: "Current ratio below 1.0", explanation: `Current ratio is ${v("current_ratio")}: current liabilities exceed current assets.`, businessImpact: "Short-term obligations may not be met from liquid resources.", suggestedAction: "Review working-capital and refinancing options.", confidence: 0.95 });
  add(v("quick_ratio") !== null && v("quick_ratio")! < 0.7 && (v("current_ratio") ?? 9) >= 1, { ruleId: "FIN-QUICK", category: "Liquidity risk indicators", level: "medium", title: "Quick ratio below 0.7", explanation: `Quick ratio is ${v("quick_ratio")}.`, businessImpact: "Reliance on inventory to meet short-term liabilities.", suggestedAction: "Assess inventory liquidity.", confidence: 0.9 });
  add(v("debt_to_equity") !== null && v("debt_to_equity")! > 2.5, { ruleId: "FIN-DE", category: "Financial covenant exceptions", level: "high", title: "High leverage", explanation: `Debt-to-equity is ${v("debt_to_equity")}, above 2.5.`, businessImpact: "Elevated financial risk.", suggestedAction: "Check against covenant limits.", confidence: 0.9 });
  add(v("interest_coverage") !== null && v("interest_coverage")! < 1.5, { ruleId: "FIN-ICR", category: "Liquidity risk indicators", level: "high", title: "Weak interest coverage", explanation: `Interest coverage is ${v("interest_coverage")}, below 1.5.`, businessImpact: "Thin cushion to service interest.", suggestedAction: "Stress-test debt service.", confidence: 0.9 });
  add(f.netIncome != null && f.netIncome < 0, { ruleId: "FIN-LOSS", category: "Liquidity risk indicators", level: "high", title: "Net loss reported", explanation: `Net income is ${f.netIncome}.`, businessImpact: "Eroding equity.", suggestedAction: "Review profitability drivers.", confidence: 0.95 });
  return out;
}
