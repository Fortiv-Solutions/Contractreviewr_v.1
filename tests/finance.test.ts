import { describe, it, expect } from "vitest";
import Papa from "papaparse";
import { computeRatios, checkCovenant, pctChange } from "../src/lib/finance/ratios";
import { parseStatement, parseNumber } from "../src/lib/finance/statements";
import { parseBankText, parseBankTable, analyzeBank } from "../src/lib/finance/bank";
import { synthBankStatement, synthBalanceSheet, synthProfitLoss } from "../src/lib/demo/finance";

const get = (rs: ReturnType<typeof computeRatios>, k: string) => rs.find((r) => r.key === k)!;

describe("financial ratio engine (deterministic)", () => {
  const f = { currentAssets: 600, inventory: 200, currentLiabilities: 300, totalAssets: 1500, totalLiabilities: 800, totalEquity: 700, totalDebt: 500, revenue: 4000, cogs: 2600, operatingIncome: 600, netIncome: 400, interestExpense: 100 };
  const rs = computeRatios(f);
  it("current ratio = CA / CL", () => expect(get(rs, "current_ratio").value).toBe(2));
  it("quick ratio excludes inventory", () => expect(get(rs, "quick_ratio").value).toBeCloseTo(1.3333, 4));
  it("debt-to-equity uses total debt when reported", () => { const r = get(rs, "debt_to_equity"); expect(r.value).toBeCloseTo(0.7143, 4); expect(r.assumption).toBeUndefined(); });
  it("margins", () => { expect(get(rs, "gross_margin").value).toBe(35); expect(get(rs, "net_margin").value).toBe(10); expect(get(rs, "operating_margin").value).toBe(15); });
  it("returns", () => { expect(get(rs, "roa").value).toBeCloseTo(26.6667, 4); expect(get(rs, "roe").value).toBeCloseTo(57.1429, 4); });
  it("interest coverage and working capital", () => { expect(get(rs, "interest_coverage").value).toBe(6); expect(get(rs, "working_capital").value).toBe(300); });
  it("falls back to total liabilities with a stated assumption", () => { const r = get(computeRatios({ ...f, totalDebt: null }), "debt_to_equity"); expect(r.value).toBeCloseTo(1.1429, 4); expect(r.assumption).toMatch(/total liabilities/); });
  it("reports insufficient data instead of inventing a number", () => {
    const r = get(computeRatios({ currentAssets: 100 }), "current_ratio");
    expect(r.value).toBeNull(); expect(r.status).toBe("insufficient_data");
  });
  it("zero interest is not applicable, zero denominators never divide", () => {
    expect(get(computeRatios({ ...f, interestExpense: 0 }), "interest_coverage").status).toBe("not_applicable");
    expect(get(computeRatios({ ...f, currentLiabilities: 0 }), "current_ratio").value).toBeNull();
  });
  it("covenant checks and percentage change", () => {
    expect(checkCovenant(1.1, ">=", 1.25)).toBe("breach"); expect(checkCovenant(1.3, ">=", 1.25)).toBe("pass"); expect(checkCovenant(null, "<=", 2)).toBe("unknown");
    expect(pctChange(110, 100)).toBe(10); expect(pctChange(5, 0)).toBeNull();
  });
});

describe("statement parsing", () => {
  it("parses numbers including negatives in brackets and Indian grouping", () => {
    expect(parseNumber("1,25,00,000")).toBe(12500000); expect(parseNumber("(1,200.50)")).toBe(-1200.5); expect(parseNumber("abc")).toBeNull();
  });
  it("extracts balance sheet and P&L figures with prior-year column", () => {
    const bs = parseStatement(synthBalanceSheet(1).split("\n"));
    expect(bs.current.totalAssets).toBeGreaterThan(0); expect(bs.previous.totalAssets).toBeGreaterThan(0); expect(bs.unit).toBe("lakhs");
    const pl = parseStatement(synthProfitLoss(1).split("\n"));
    expect(pl.current.revenue).toBeGreaterThan(0); expect(pl.current.netIncome).toBeGreaterThan(0);
  });
});

describe("bank statement engine", () => {
  const s = synthBankStatement(2, { months: 6, anomaly: true, duplicate: true });
  it("parses text rows", () => {
    const p = parseBankText(s.lines);
    expect(p.txns.length).toBe(s.rows.length); expect(p.meta.accountHolder).toBeTruthy(); expect(p.meta.openingBalance).toBe(s.opening);
  });
  it("parses CSV tables", () => {
    const p = parseBankTable(Papa.parse<string[]>(s.csv, { skipEmptyLines: true }).data);
    expect(p.txns.length).toBe(s.rows.length); expect(p.meta.closingBalance).toBe(s.closing);
  });
  const p = parseBankText(s.lines), a = analyzeBank(p.meta, p.txns);
  it("detects recurring rent and EMI", () => { const d = a.recurring.map((x) => x.description); expect(d.some((x) => /RENT/.test(x))).toBe(true); expect(d.some((x) => /EMI/.test(x))).toBe(true); });
  it("flags the large cash withdrawal and the duplicate", () => { expect(a.anomalies).toBeGreaterThanOrEqual(1); expect(a.duplicates).toBe(1); expect(a.txns.some((t) => t.isAnomaly && /cash/i.test(t.description))).toBe(true); });
  it("monthly summary adds up", () => { expect(a.monthly.length).toBe(6); expect(a.monthly.reduce((x, m) => x + m.net, 0)).toBeCloseTo(a.totals.net, 2); });
  it("reconciles opening + credits - debits = closing, and catches a mismatch", () => {
    const c = synthBankStatement(3), pc = parseBankText(c.lines), clean = analyzeBank(pc.meta, pc.txns);
    expect(clean.reconciliation.ok).toBe(true);
    const bad = synthBankStatement(3, { mismatch: true }), pb = parseBankText(bad.lines), ab = analyzeBank(pb.meta, pb.txns);
    expect(ab.reconciliation.ok).toBe(false); expect(ab.reconciliation.difference).toBe(25000);
  });
});
