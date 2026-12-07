import type { CovenantOp } from "./ratios";

export type CovenantDef = { name: string; metric: string; operator: CovenantOp; threshold: number; excerpt: string };

const METRICS: { metric: string; name: string; re: RegExp }[] = [
  { metric: "dscr", name: "Debt Service Coverage Ratio", re: /debt service coverage ratio|dscr/i },
  { metric: "debt_to_equity", name: "Debt to Equity", re: /debt[ -]to[ -]equity(?: ratio)?|d\/e ratio|leverage ratio/i },
  { metric: "current_ratio", name: "Current Ratio", re: /current ratio/i },
  { metric: "interest_coverage", name: "Interest Coverage Ratio", re: /interest coverage(?: ratio)?|icr\b/i },
  { metric: "quick_ratio", name: "Quick Ratio", re: /quick ratio/i },
];

/** Extract numeric financial covenants stated in loan/credit documents ("not less than 1.25", "not more than 2.5"). */
export function extractCovenants(text: string): CovenantDef[] {
  const out: CovenantDef[] = [];
  const flat = text.replace(/\s+/g, " ");
  for (const m of METRICS) {
    const re = new RegExp(`(${m.re.source})[^.;]{0,60}?(not (?:less|lower) than|at least|minimum of|not (?:more|greater|higher) than|not exceed(?:ing)?|maximum of|at most|exceed)\\s*(?:of\\s*)?(\\d+(?:\\.\\d+)?)\\s*(?:x|times)?`, "i");
    const x = re.exec(flat);
    if (!x) continue;
    const phrase = x[2].toLowerCase();
    const operator: CovenantOp = /less|lower|at least|minimum/.test(phrase) ? ">=" : "<=";
    if (out.some((c) => c.metric === m.metric)) continue;
    out.push({ name: m.name, metric: m.metric, operator, threshold: Number(x[3]), excerpt: flat.slice(Math.max(0, (x.index ?? 0) - 30), (x.index ?? 0) + x[0].length + 40) });
  }
  return out;
}
