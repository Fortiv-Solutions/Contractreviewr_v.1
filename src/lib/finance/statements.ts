import type { StatementFigures } from "./ratios";

/** Extract statement line items from text/table rows. Deterministic label matching, no LLM. */
const LABELS: { key: keyof StatementFigures; re: RegExp }[] = [
  { key: "currentAssets", re: /^total current assets\b|^current assets\b/i },
  { key: "currentLiabilities", re: /^total current liabilities\b|^current liabilities\b/i },
  { key: "inventory", re: /^inventor(?:y|ies)\b/i },
  { key: "cash", re: /^cash(?: and (?:cash )?equivalents| & bank balances?| and bank balances?)?\b/i },
  { key: "totalAssets", re: /^total assets\b/i },
  { key: "totalLiabilities", re: /^total liabilities\b/i },
  { key: "totalEquity", re: /^total (?:shareholders'? )?(?:equity|funds)\b|^shareholders'? (?:equity|funds)\b|^net worth\b/i },
  { key: "totalDebt", re: /^total (?:debt|borrowings)\b|^borrowings\b/i },
  { key: "revenue", re: /^(?:total )?(?:revenue(?: from operations)?|net sales|sales|turnover)\b/i },
  { key: "cogs", re: /^cost of (?:goods sold|sales|materials consumed)\b|^cogs\b/i },
  { key: "grossProfit", re: /^gross profit\b/i },
  { key: "operatingIncome", re: /^(?:operating (?:profit|income)|ebit)\b/i },
  { key: "netIncome", re: /^(?:net profit|net income|profit after tax|pat|profit for the (?:year|period))\b/i },
  { key: "interestExpense", re: /^(?:interest expense|finance costs?|interest and finance charges)\b/i },
];

export function parseNumber(s: string): number | null {
  const t = s.trim().replace(/[₹$,]|Rs\.?|INR/gi, "").replace(/\s+/g, "");
  if (!t || !/\d/.test(t)) return null;
  const neg = /^\(.*\)$/.test(t) || /^-/.test(t) || /(dr|-)$/i.test(t);
  const num = Number(t.replace(/[()\-]|dr$|cr$/gi, ""));
  return Number.isFinite(num) ? (neg ? -num : num) : null;
}

export type ParsedStatement = { current: StatementFigures; previous: StatementFigures; unit: string; matched: string[]; hasPrevious: boolean };

export function parseStatement(lines: string[]): ParsedStatement {
  const current: StatementFigures = {}, previous: StatementFigures = {}, matched: string[] = [];
  let unit = "units";
  const text = lines.join("\n");
  const u = /(?:rs\.?|inr|₹)?\s*in\s+(crores?|lakhs?|lacs?|millions?|thousands?)/i.exec(text) ?? /\((?:amounts? )?in\s+(?:rs\.?\s*)?(crores?|lakhs?|millions?|thousands?)\)/i.exec(text);
  if (u) unit = u[1].toLowerCase();
  let hasPrev = false;
  for (const raw of lines) {
    const line = raw.replace(/\|/g, "  ").replace(/\t/g, "  ").trim();
    if (!line) continue;
    const m = /^(.*?[A-Za-z)'])\s*[:\-]?\s{1,}((?:\(?-?[\d,]+(?:\.\d+)?\)?(?:\s+|$)){1,4})$/.exec(line) ?? /^(.*?[A-Za-z)'])\s*:\s*((?:\(?-?[\d,]+(?:\.\d+)?\)?(?:\s+|$)){1,4})$/.exec(line);
    if (!m) continue;
    const label = m[1].trim();
    const nums = m[2].trim().split(/\s+/).map(parseNumber).filter((x): x is number => x !== null);
    if (!nums.length) continue;
    for (const { key, re } of LABELS) {
      if (re.test(label) && current[key] == null) {
        current[key] = nums[0]; matched.push(label);
        if (nums.length > 1) { previous[key] = nums[1]; hasPrev = true; }
        break;
      }
    }
  }
  return { current, previous, unit, matched, hasPrevious: hasPrev };
}
