import { companyName, personName } from "./texts";
import { addDays } from "../dates";

/** Seeded PRNG so demo data is stable across runs. */
export function rng(seed: number) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return (s >>> 0) / 4294967296; }; }

export type SynthTxn = { date: string; desc: string; debit: number; credit: number; balance: number };
export type SynthBank = { holder: string; account: string; start: string; end: string; opening: number; closing: number; rows: SynthTxn[]; lines: string[]; csv: string };

const fmt = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ddmmyyyy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export function synthBankStatement(i: number, opts: { months?: number; anomaly?: boolean; duplicate?: boolean; mismatch?: boolean; startMonth?: string } = {}): SynthBank {
  const r = rng(1000 + i * 7), months = opts.months ?? 6, holder = companyName(i);
  const start = `${opts.startMonth ?? "2025-04"}-01`;
  let bal = Math.round(800000 + r() * 400000), opening = bal;
  const rows: SynthTxn[] = [];
  const add = (date: string, desc: string, debit: number, credit: number) => { bal = Math.round((bal - debit + credit) * 100) / 100; rows.push({ date, desc, debit, credit, balance: bal }); };
  const monthStart = (k: number) => { const [y, m] = start.split("-").map(Number); const t = (m - 1) + k; return `${y + Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`; };
  for (let k = 0; k < months; k++) {
    const mo = monthStart(k);
    add(`${mo}-01`, "NEFT CR CUSTOMER COLLECTION INV", 0, Math.round(350000 + r() * 250000));
    add(`${mo}-02`, "RENT OFFICE PREMISES", 85000, 0);
    add(`${mo}-03`, "EMI TERM LOAN REPAYMENT NORTHSTAR", 62500, 0);
    add(`${mo}-05`, "NEFT DR VENDOR PAYMENT PO", Math.round(120000 + r() * 90000), 0);
    add(`${mo}-08`, "PAYROLL SALARY DISBURSEMENT", Math.round(210000 + r() * 20000), 0);
    add(`${mo}-12`, "RTGS CR CLIENT RECEIPT", 0, Math.round(180000 + r() * 150000));
    add(`${mo}-15`, "ELECTRIC POWER BILL PAYMENT", Math.round(18000 + r() * 6000), 0);
    add(`${mo}-18`, "GST PAYMENT CHALLAN", Math.round(40000 + r() * 30000), 0);
    add(`${mo}-22`, "UPI CR CUSTOMER SALES", 0, Math.round(60000 + r() * 90000));
    add(`${mo}-25`, "BANK CHARGES SMS ALERT FEE", 590, 0);
    if (k % 2 === 1) add(`${mo}-27`, "ATM CASH WITHDRAWAL", 20000, 0);
  }
  if (opts.anomaly) add(`${monthStart(months - 1)}-28`, "CASH WITHDRAWAL SELF CHEQUE", 450000, 0);
  if (opts.duplicate) { const last = rows[rows.length - 3]; rows.push({ ...last, balance: Math.round((bal - last.debit + last.credit) * 100) / 100 }); bal = rows[rows.length - 1].balance; }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  // recompute running balance after sorting
  let b2 = opening; for (const t of rows) { b2 = Math.round((b2 - t.debit + t.credit) * 100) / 100; t.balance = b2; }
  const closing = opts.mismatch ? b2 + 25000 : b2;
  const end = addDays(`${monthStart(months)}-01`, -1);
  const account = `XXXXXX${String(4000 + i)}`;
  const lines = [
    "BANK STATEMENT", `Account Holder: ${holder}`, `Account Number: ${account}`, `Statement Period: ${ddmmyyyy(start)} to ${ddmmyyyy(end)}`, `Opening Balance: ${fmt(opening)}`,
    "Date  Narration  Debit  Credit  Balance",
    ...rows.map((t) => `${ddmmyyyy(t.date)}  ${t.desc}  ${fmt(t.debit)}  ${fmt(t.credit)}  ${fmt(t.balance)}`),
    `Closing Balance: ${fmt(closing)}`,
  ];
  const csv = ["Account Holder," + holder, "Account Number," + account, `Statement Period,${ddmmyyyy(start)} to ${ddmmyyyy(end)}`, `Opening Balance,${opening}`, "Date,Description,Debit,Credit,Balance",
    ...rows.map((t) => `${ddmmyyyy(t.date)},${t.desc},${t.debit || ""},${t.credit || ""},${t.balance}`), `Closing Balance,${closing}`].join("\n");
  return { holder, account, start, end, opening, closing, rows, lines, csv };
}

export type SynthStatements = { text: string; figures: Record<string, number>; prev: Record<string, number> };
export function synthBalanceSheet(i: number, opts: { distressed?: boolean } = {}): string {
  const r = rng(77 + i * 13), co = companyName(i), k = opts.distressed ? 0.6 : 1;
  const ca = Math.round((520 + r() * 200) * k), cl = Math.round(opts.distressed ? ca * 1.4 : ca * 0.62), inv = Math.round(ca * 0.3);
  const fa = Math.round(900 + r() * 300), ta = ca + fa, debt = Math.round(opts.distressed ? ta * 0.7 : ta * 0.32), tl = cl + debt, eq = ta - tl;
  const p = (v: number) => Math.round(v * 0.88);
  return [`BALANCE SHEET`, `${co}`, `As at 31 March 2025 (Rs. in lakhs)`, `Particulars  FY 2024-25  FY 2023-24`,
    `Cash and cash equivalents  ${Math.round(ca * 0.25)}  ${p(Math.round(ca * 0.25))}`, `Inventories  ${inv}  ${p(inv)}`, `Total current assets  ${ca}  ${p(ca)}`, `Fixed assets  ${fa}  ${p(fa)}`, `Total assets  ${ta}  ${p(ta)}`,
    `Total current liabilities  ${cl}  ${p(cl)}`, `Total borrowings  ${debt}  ${p(debt)}`, `Total liabilities  ${tl}  ${p(tl)}`, `Total shareholders' equity  ${eq}  ${p(eq)}`].join("\n");
}
export function synthProfitLoss(i: number, opts: { distressed?: boolean } = {}): string {
  const r = rng(91 + i * 11), co = companyName(i), rev = Math.round(3800 + r() * 1200), cogs = Math.round(rev * (opts.distressed ? 0.86 : 0.64)), gp = rev - cogs;
  const opx = Math.round(gp * (opts.distressed ? 0.95 : 0.55)), ebit = gp - opx, intr = Math.round(opts.distressed ? 140 : 70), pat = Math.round((ebit - intr) * 0.75);
  const p = (v: number) => Math.round(v * 0.9);
  return [`PROFIT AND LOSS STATEMENT`, `${co}`, `For the year ended 31 March 2025 (Rs. in lakhs)`, `Particulars  FY 2024-25  FY 2023-24`,
    `Revenue from operations  ${rev}  ${p(rev)}`, `Cost of goods sold  ${cogs}  ${p(cogs)}`, `Gross profit  ${gp}  ${p(gp)}`, `Operating profit  ${ebit}  ${p(ebit)}`, `Interest expense  ${intr}  ${p(intr)}`, `Net profit  ${pat}  ${p(pat)}`].join("\n");
}
export { personName };

export function synthInvoice(i: number, no: string, total: number): string {
  const taxable = Math.round(total / 1.18), gst = total - taxable;
  return ["TAX INVOICE", "Invoice No: " + no, "Invoice Date: 12/05/2025", "Bill To: " + companyName(i), "Description of services - professional services", "Taxable value  " + taxable, "GST at 18%  " + gst, "Total amount due: Rs. " + total.toLocaleString("en-IN")].join("\n");
}
