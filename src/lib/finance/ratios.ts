/**
 * Deterministic financial ratio engine. No LLM is involved in any number here.
 * Each ratio reports its formula, the inputs it used, and any assumption applied.
 * When a required input is missing the result is `insufficient_data` (value null), never a guess.
 */
export type StatementFigures = {
  // balance sheet
  currentAssets?: number | null; inventory?: number | null; cash?: number | null; currentLiabilities?: number | null; totalAssets?: number | null;
  totalLiabilities?: number | null; totalEquity?: number | null; totalDebt?: number | null;
  // profit & loss
  revenue?: number | null; cogs?: number | null; grossProfit?: number | null; operatingIncome?: number | null; netIncome?: number | null; interestExpense?: number | null;
};

export type RatioResult = {
  key: string; name: string; value: number | null; status: "ok" | "insufficient_data" | "not_applicable"; formula: string;
  inputs: Record<string, number | null>; assumption?: string; unit: "x" | "%" | "amount"; healthy?: "good" | "watch" | "poor" | null;
};

const n = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
const round = (v: number, dp = 4) => Math.round(v * 10 ** dp) / 10 ** dp;

function ratio(key: string, name: string, formula: string, unit: RatioResult["unit"], inputs: Record<string, number | null | undefined>, calc: () => number | null, opts: { assumption?: string; na?: boolean } = {}): RatioResult {
  const clean: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(inputs)) clean[k] = n(v) ? v : null;
  const base = { key, name, formula, unit, inputs: clean, assumption: opts.assumption };
  if (Object.values(clean).some((v) => v === null)) return { ...base, value: null, status: "insufficient_data", healthy: null };
  if (opts.na) return { ...base, value: null, status: "not_applicable", healthy: null };
  const v = calc();
  if (v === null || !Number.isFinite(v)) return { ...base, value: null, status: "not_applicable", healthy: null };
  return { ...base, value: round(v), status: "ok", healthy: null };
}

export function computeRatios(f: StatementFigures): RatioResult[] {
  const out: RatioResult[] = [];
  out.push(ratio("current_ratio", "Current Ratio", "Current assets / Current liabilities", "x", { currentAssets: f.currentAssets, currentLiabilities: f.currentLiabilities },
    () => f.currentLiabilities === 0 ? null : f.currentAssets! / f.currentLiabilities!));
  out.push(ratio("quick_ratio", "Quick Ratio", "(Current assets - Inventory) / Current liabilities", "x", { currentAssets: f.currentAssets, inventory: f.inventory, currentLiabilities: f.currentLiabilities },
    () => f.currentLiabilities === 0 ? null : (f.currentAssets! - f.inventory!) / f.currentLiabilities!));
  const debit = n(f.totalDebt) ? f.totalDebt : f.totalLiabilities;
  out.push(ratio("debt_to_equity", "Debt-to-Equity", "Total debt / Total equity", "x", { totalDebt: debit ?? null, totalEquity: f.totalEquity },
    () => f.totalEquity === 0 ? null : debit! / f.totalEquity!, { assumption: n(f.totalDebt) ? undefined : "Total borrowings not reported separately; total liabilities used as the debt measure." }));
  out.push(ratio("gross_margin", "Gross Profit Margin", "(Revenue - COGS) / Revenue", "%", { revenue: f.revenue, grossProfit: n(f.grossProfit) ? f.grossProfit : n(f.revenue) && n(f.cogs) ? f.revenue - f.cogs : null },
    () => f.revenue === 0 ? null : (n(f.grossProfit) ? f.grossProfit : f.revenue! - f.cogs!) / f.revenue! * 100));
  out.push(ratio("net_margin", "Net Profit Margin", "Net income / Revenue", "%", { netIncome: f.netIncome, revenue: f.revenue }, () => f.revenue === 0 ? null : f.netIncome! / f.revenue! * 100));
  out.push(ratio("operating_margin", "Operating Margin", "Operating income / Revenue", "%", { operatingIncome: f.operatingIncome, revenue: f.revenue }, () => f.revenue === 0 ? null : f.operatingIncome! / f.revenue! * 100));
  out.push(ratio("roa", "Return on Assets", "Net income / Total assets (period-end)", "%", { netIncome: f.netIncome, totalAssets: f.totalAssets }, () => f.totalAssets === 0 ? null : f.netIncome! / f.totalAssets! * 100,
    { assumption: "Uses period-end total assets rather than the average of opening and closing assets." }));
  out.push(ratio("roe", "Return on Equity", "Net income / Total equity (period-end)", "%", { netIncome: f.netIncome, totalEquity: f.totalEquity }, () => f.totalEquity === 0 ? null : f.netIncome! / f.totalEquity! * 100,
    { assumption: "Uses period-end equity rather than average equity." }));
  out.push(ratio("interest_coverage", "Interest Coverage Ratio", "Operating income (EBIT) / Interest expense", "x", { operatingIncome: f.operatingIncome, interestExpense: f.interestExpense }, () => f.interestExpense === 0 ? null : f.operatingIncome! / f.interestExpense!,
    { na: n(f.interestExpense) && f.interestExpense === 0, assumption: "Operating income is used as a proxy for EBIT." }));
  out.push(ratio("working_capital", "Working Capital", "Current assets - Current liabilities", "amount", { currentAssets: f.currentAssets, currentLiabilities: f.currentLiabilities }, () => f.currentAssets! - f.currentLiabilities!));
  return out.map(grade);
}

/** Simple indicative bands (documented in docs/FINANCE_METHODOLOGY.md); not a credit decision. */
function grade(r: RatioResult): RatioResult {
  if (r.value === null) return r;
  const v = r.value;
  const bands: Record<string, [number, number, "higher" | "lower"]> = {
    current_ratio: [1.5, 1.0, "higher"], quick_ratio: [1.0, 0.7, "higher"], debt_to_equity: [1.5, 2.5, "lower"], interest_coverage: [3, 1.5, "higher"],
    net_margin: [10, 3, "higher"], gross_margin: [30, 15, "higher"], operating_margin: [12, 4, "higher"], roa: [8, 3, "higher"], roe: [15, 8, "higher"],
  };
  const b = bands[r.key];
  if (!b) return r;
  const [good, watch, dir] = b;
  const healthy = dir === "higher" ? (v >= good ? "good" : v >= watch ? "watch" : "poor") : (v <= good ? "good" : v <= watch ? "watch" : "poor");
  return { ...r, healthy };
}

export function pctChange(curr: number | null | undefined, prev: number | null | undefined): number | null {
  if (!n(curr) || !n(prev) || prev === 0) return null;
  return round(((curr - prev) / Math.abs(prev)) * 100, 2);
}

export type CovenantOp = ">=" | "<=" | ">" | "<";
export function checkCovenant(value: number | null, op: CovenantOp, threshold: number): "pass" | "breach" | "unknown" {
  if (value === null || !Number.isFinite(value)) return "unknown";
  const ok = op === ">=" ? value >= threshold : op === "<=" ? value <= threshold : op === ">" ? value > threshold : value < threshold;
  return ok ? "pass" : "breach";
}
