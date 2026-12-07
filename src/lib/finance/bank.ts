import { findDates } from "../dates";
import { parseNumber } from "./statements";

export type Txn = { date: string; description: string; debit: number; credit: number; balance: number | null; row: number; category?: string; isRecurring?: boolean; isDuplicate?: boolean; isAnomaly?: boolean; anomalyReason?: string };
export type StatementMeta = { accountHolder: string | null; accountNumber: string | null; periodStart: string | null; periodEnd: string | null; openingBalance: number | null; closingBalance: number | null };

const cents = (n: number) => Math.round(n * 100);

/* ------------------------------------------------------------------ parsing */
const DATE_AT_START = /^\s*(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9}\.?,?\s+\d{4})\s+(.*)$/;
const NUM = /\(?-?\d[\d,]*(?:\.\d{1,2})?\)?(?:\s?(?:Dr|Cr))?/gi;

export function parseBankText(lines: string[]): { meta: StatementMeta; txns: Txn[]; unparsed: number } {
  const meta = extractMeta(lines.join("\n"));
  const txns: Txn[] = [];
  let unparsed = 0, prevBal: number | null = meta.openingBalance;
  lines.forEach((raw, idx) => {
    const m = DATE_AT_START.exec(raw.replace(/\|/g, "  "));
    if (!m) return;
    const d = findDates(m[1])[0]?.iso;
    if (!d) { unparsed++; return; }
    const rest = m[2];
    // trailing numeric tokens = amounts
    const tokens = [...rest.matchAll(NUM)].filter((t) => /[.,]\d{2}\b|\d{2,}/.test(t[0]));
    let k = tokens.length; const picked: { v: number; i: number; s: string }[] = [];
    while (k > 0 && picked.length < 3) {
      const t = tokens[k - 1]; const after = rest.slice((t.index ?? 0) + t[0].length).trim();
      if (after && !/^(Dr|Cr)?$/i.test(after) && picked.length === 0 && /[A-Za-z]/.test(after)) break;
      const v = parseNumber(t[0]); if (v === null) break;
      picked.unshift({ v, i: t.index ?? 0, s: t[0] }); k--;
    }
    if (picked.length < 2) { unparsed++; return; }
    const descEnd = picked[0].i;
    const description = rest.slice(0, descEnd).replace(/\s+/g, " ").trim();
    if (!description) { unparsed++; return; }
    let debit = 0, credit = 0, balance: number | null = null;
    if (picked.length === 3) { debit = Math.abs(picked[0].v); credit = Math.abs(picked[1].v); balance = picked[2].v; }
    else {
      const amt = Math.abs(picked[0].v); balance = picked[1].v;
      const marker = /dr\b/i.test(picked[0].s) ? "d" : /cr\b/i.test(picked[0].s) ? "c" : null;
      if (marker) { if (marker === "d") debit = amt; else credit = amt; }
      else if (prevBal !== null) { if (Math.abs(cents(prevBal - amt) - cents(balance)) <= 1) debit = amt; else if (Math.abs(cents(prevBal + amt) - cents(balance)) <= 1) credit = amt; else { unparsed++; return; } }
      else { unparsed++; return; }
    }
    prevBal = balance;
    txns.push({ date: d, description, debit, credit, balance, row: idx + 1 });
  });
  if (!meta.openingBalance && txns.length && txns[0].balance !== null) meta.openingBalance = round2(txns[0].balance + txns[0].debit - txns[0].credit);
  if (!meta.closingBalance && txns.length) meta.closingBalance = txns[txns.length - 1].balance;
  if (txns.length) { meta.periodStart ??= txns[0].date; meta.periodEnd ??= txns[txns.length - 1].date; }
  return { meta, txns, unparsed };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function parseBankTable(rows: string[][]): { meta: StatementMeta; txns: Txn[]; unparsed: number } {
  const hdrIdx = rows.findIndex((r) => r.some((c) => /date/i.test(c)) && r.some((c) => /debit|withdraw|credit|deposit|amount/i.test(c)));
  const metaText = rows.slice(0, Math.max(hdrIdx, 0)).map((r) => r.join(" ")).join("\n");
  const meta = extractMeta(metaText);
  if (hdrIdx < 0) return { meta, txns: [], unparsed: rows.length };
  const h = rows[hdrIdx].map((c) => c.toLowerCase());
  const col = (re: RegExp) => h.findIndex((c) => re.test(c));
  const cDate = col(/date/), cDesc = col(/desc|narration|particular|details|remarks/), cDebit = col(/debit|withdraw|dr\b/), cCredit = col(/credit|deposit|cr\b/), cBal = col(/balance/), cAmt = col(/^amount/);
  const txns: Txn[] = []; let unparsed = 0;
  rows.slice(hdrIdx + 1).forEach((r, i) => {
    const d = findDates(r[cDate] ?? "")[0]?.iso;
    if (!d) { if (r.some((c) => c.trim())) unparsed++; return; }
    let debit = Math.abs(parseNumber(r[cDebit] ?? "") ?? 0), credit = Math.abs(parseNumber(r[cCredit] ?? "") ?? 0);
    if (cAmt >= 0 && !debit && !credit) { const a = parseNumber(r[cAmt] ?? ""); if (a !== null) { if (a < 0) debit = -a; else credit = a; } }
    txns.push({ date: d, description: (r[cDesc] ?? "").replace(/\s+/g, " ").trim() || "(no description)", debit, credit, balance: cBal >= 0 ? parseNumber(r[cBal] ?? "") : null, row: hdrIdx + i + 2 });
  });
  if (!meta.openingBalance && txns.length && txns[0].balance !== null) meta.openingBalance = round2(txns[0].balance + txns[0].debit - txns[0].credit);
  if (!meta.closingBalance && txns.length) meta.closingBalance = txns[txns.length - 1].balance;
  if (txns.length) { meta.periodStart ??= txns[0].date; meta.periodEnd ??= txns[txns.length - 1].date; }
  return { meta, txns, unparsed };
}

function extractMeta(text: string): StatementMeta {
  const holder = /(?:account (?:holder|name)|customer name|name)\s*[:\-]\s*([A-Za-z][A-Za-z .&'-]{2,60})/i.exec(text)?.[1]?.trim() ?? null;
  const acct = /(?:account (?:no\.?|number)|a\/c(?: no\.?)?)\s*[:\-]?\s*([Xx*\d-]{6,24})/i.exec(text)?.[1] ?? null;
  const per = /(?:statement )?period\s*[:\-]?\s*(.{6,30}?)\s+(?:to|-|through)\s+(.{6,30}?)(?:\n|$)/i.exec(text);
  const ob = /opening balance\s*[:\-]?\s*(?:rs\.?|inr|₹)?\s*(\(?-?[\d,]+(?:\.\d+)?\)?)/i.exec(text)?.[1];
  const cb = /closing balance\s*[:\-]?\s*(?:rs\.?|inr|₹)?\s*(\(?-?[\d,]+(?:\.\d+)?\)?)/i.exec(text)?.[1];
  return {
    accountHolder: holder, accountNumber: acct,
    periodStart: per ? findDates(per[1])[0]?.iso ?? null : null, periodEnd: per ? findDates(per[2])[0]?.iso ?? null : null,
    openingBalance: ob ? parseNumber(ob) : null, closingBalance: cb ? parseNumber(cb) : null,
  };
}

export const maskAccount = (a?: string | null) => (a ? a.replace(/[\dA-Za-z](?=[\dA-Za-z-]{4})/g, "X") : "-");

/* ------------------------------------------------------------------ categorisation */
const CATS: [string, RegExp][] = [
  ["Salary / Income", /salary|payroll|wages|stipend|bonus/i],
  ["Revenue receipts", /neft cr|rtgs cr|imps cr|customer|client|invoice|receipt from|sales|collection|upi cr/i],
  ["Loan EMI", /\bemi\b|loan repay|loan instal|nach.*loan|home loan|term loan/i],
  ["Rent", /\brent\b|lease rental|landlord/i],
  ["Utilities", /electric|power bill|water bill|broadband|telecom|airtel|jio|vodafone|gas bill|utility/i],
  ["Taxes", /\bgst\b|income tax|tds|advance tax|challan|tax payment/i],
  ["Insurance", /insurance|lic\b|premium/i],
  ["Bank charges", /charges|fee\b|gst on charges|sms alert|annual fee|penalty/i],
  ["Interest", /interest (?:credit|paid|earned|cr)|int\.? ?pd|int\.? ?credit/i],
  ["Cash withdrawal", /atm|cash withdrawal|self cheque|cash wdl/i],
  ["Investments", /mutual fund|sip\b|fd (?:booking|creation)|zerodha|groww|securities/i],
  ["Vendor payments", /vendor|supplier|neft dr|rtgs dr|payment to|purchase|po no|material/i],
  ["Travel & food", /uber|ola\b|swiggy|zomato|irctc|airline|hotel|restaurant/i],
  ["Transfers", /transfer|trf|upi|imps|neft|rtgs|cheque|chq/i],
];
export function categorize(t: Txn): string {
  for (const [c, re] of CATS) if (re.test(t.description)) {
    if (c === "Revenue receipts" && t.credit === 0) continue;
    return c;
  }
  return t.credit > 0 ? "Other income" : "Other expense";
}
export const INCOME_CATS = new Set(["Salary / Income", "Revenue receipts", "Interest", "Other income"]);

const norm = (d: string) => d.toLowerCase().replace(/\d+/g, "#").replace(/[^a-z#]+/g, " ").trim().slice(0, 40);

/* ------------------------------------------------------------------ analysis */
export type BankAnalysis = {
  txns: Txn[]; monthly: { month: string; inflow: number; outflow: number; net: number; closing: number | null; count: number }[];
  totals: { inflow: number; outflow: number; net: number; count: number }; categories: { category: string; debit: number; credit: number; count: number }[];
  recurring: { description: string; amount: number; months: number; kind: "debit" | "credit" }[]; duplicates: number; anomalies: number;
  reconciliation: { ok: boolean; expectedClosing: number | null; reportedClosing: number | null; difference: number | null; rowMismatches: { row: number; expected: number; reported: number }[] };
  income: { total: number; months: number; monthlyAvg: number };
};

const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0; };

export function analyzeBank(meta: StatementMeta, input: Txn[]): BankAnalysis {
  const txns = input.map((t) => ({ ...t })).sort((a, b) => a.date.localeCompare(b.date) || a.row - b.row);
  for (const t of txns) t.category = categorize(t);
  // duplicates: same date + description + amounts (flag the repeats, not the first)
  const seen = new Set<string>(); let dups = 0;
  for (const t of txns) { const k = `${t.date}|${norm(t.description)}|${cents(t.debit)}|${cents(t.credit)}|${t.description.replace(/\s+/g, "")}`; if (seen.has(k)) { t.isDuplicate = true; dups++; } else seen.add(k); }
  // recurring: same normalised description + amount within 2%, across >= 3 distinct months
  const groups = new Map<string, Txn[]>();
  for (const t of txns) { const g = `${norm(t.description)}|${t.debit > 0 ? "d" : "c"}`; (groups.get(g) ?? groups.set(g, []).get(g)!).push(t); }
  const recurring: BankAnalysis["recurring"] = [];
  for (const [, g] of groups) {
    const months = new Set(g.map((t) => t.date.slice(0, 7)));
    if (months.size < 3) continue;
    const amts = g.map((t) => t.debit || t.credit), med = median(amts);
    if (!amts.every((a) => Math.abs(a - med) <= med * 0.02 + 1)) continue;
    g.forEach((t) => (t.isRecurring = true));
    recurring.push({ description: g[0].description, amount: med, months: months.size, kind: g[0].debit > 0 ? "debit" : "credit" });
  }
  // anomalies
  const debits = txns.filter((t) => t.debit > 0 && !t.isRecurring).map((t) => t.debit);
  const med = median(debits), mad = median(debits.map((d) => Math.abs(d - med)));
  let anomalies = 0;
  for (const t of txns) {
    const reasons: string[] = [];
    if (debits.length >= 8 && t.debit > 0 && !t.isRecurring && mad > 0 && (t.debit - med) / (1.4826 * mad) > 4 && t.debit > med * 3) reasons.push(`Debit is ${(t.debit / (med || 1)).toFixed(1)}x the median debit (robust z-score > 4)`);
    if (t.debit >= 100000 && t.debit % 10000 === 0 && /cash|atm|self/i.test(t.description)) reasons.push("Large round-number cash withdrawal");
    if (t.balance !== null && t.balance < 0) reasons.push("Account balance is negative after this transaction");
    if (t.isDuplicate) reasons.push("Possible duplicate of an earlier transaction");
    if (reasons.length) { t.isAnomaly = true; t.anomalyReason = reasons.join("; "); anomalies++; }
  }
  // reconciliation (deterministic)
  const totalIn = txns.reduce((s, t) => s + t.credit, 0), totalOut = txns.reduce((s, t) => s + t.debit, 0);
  const expected = meta.openingBalance !== null ? round2(meta.openingBalance + totalIn - totalOut) : null;
  const rowMismatches: { row: number; expected: number; reported: number }[] = [];
  let prev = meta.openingBalance;
  for (const t of txns) {
    if (prev !== null && t.balance !== null) { const e = round2(prev + t.credit - t.debit); if (Math.abs(e - t.balance) > 0.01) rowMismatches.push({ row: t.row, expected: e, reported: t.balance }); }
    if (t.balance !== null) prev = t.balance;
  }
  const reported = meta.closingBalance;
  const diff = expected !== null && reported !== null ? round2(reported - expected) : null;
  // monthly
  const mm = new Map<string, { inflow: number; outflow: number; closing: number | null; count: number }>();
  for (const t of txns) { const k = t.date.slice(0, 7); const m = mm.get(k) ?? { inflow: 0, outflow: 0, closing: null, count: 0 }; m.inflow += t.credit; m.outflow += t.debit; m.count++; if (t.balance !== null) m.closing = t.balance; mm.set(k, m); }
  const monthly = [...mm.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, m]) => ({ month, inflow: round2(m.inflow), outflow: round2(m.outflow), net: round2(m.inflow - m.outflow), closing: m.closing, count: m.count }));
  const cats = new Map<string, { debit: number; credit: number; count: number }>();
  for (const t of txns) { const c = cats.get(t.category!) ?? { debit: 0, credit: 0, count: 0 }; c.debit += t.debit; c.credit += t.credit; c.count++; cats.set(t.category!, c); }
  const incomeTotal = txns.filter((t) => t.credit > 0 && INCOME_CATS.has(t.category!)).reduce((s, t) => s + t.credit, 0);
  return {
    txns, monthly, totals: { inflow: round2(totalIn), outflow: round2(totalOut), net: round2(totalIn - totalOut), count: txns.length },
    categories: [...cats.entries()].map(([category, v]) => ({ category, debit: round2(v.debit), credit: round2(v.credit), count: v.count })).sort((a, b) => b.debit + b.credit - (a.debit + a.credit)),
    recurring, duplicates: dups, anomalies,
    reconciliation: { ok: (diff === null || Math.abs(diff) <= 0.01) && rowMismatches.length === 0, expectedClosing: expected, reportedClosing: reported, difference: diff, rowMismatches },
    income: { total: round2(incomeTotal), months: monthly.length, monthlyAvg: monthly.length ? round2(incomeTotal / monthly.length) : 0 },
  };
}
