/** Deterministic date helpers. All dates are handled as UTC calendar dates (YYYY-MM-DD). */
export const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_RE = MONTHS.join("|") + "|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec";

export function monthIndex(name: string): number {
  const n = name.toLowerCase();
  const i = MONTHS.findIndex((m) => m === n || m.startsWith(n.slice(0, 3)));
  return i;
}

export function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null; // e.g. 31 Feb
  return dt.toISOString().slice(0, 10);
}

export type FoundDate = { iso: string; raw: string; index: number; ambiguous: boolean };

export function findDates(text: string): FoundDate[] {
  const out: FoundDate[] = [];
  const push = (isoDate: string | null, raw: string, index: number, ambiguous = false) => { if (isoDate) out.push({ iso: isoDate, raw, index, ambiguous }); };
  let m: RegExpExecArray | null;
  const r1 = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:day\\s+of\\s+)?(${MONTH_RE})\\.?,?\\s+(\\d{4})\\b`, "gi");
  while ((m = r1.exec(text))) push(iso(+m[3], monthIndex(m[2]) + 1, +m[1]), m[0], m.index);
  const r2 = new RegExp(`\\b(${MONTH_RE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "gi");
  while ((m = r2.exec(text))) push(iso(+m[3], monthIndex(m[1]) + 1, +m[2]), m[0], m.index);
  const r3 = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
  while ((m = r3.exec(text))) push(iso(+m[1], +m[2], +m[3]), m[0], m.index);
  const r4 = /\b(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})\b/g; // DD/MM/YYYY (India/UK convention)
  while ((m = r4.exec(text))) push(iso(+m[3], +m[2], +m[1]), m[0], m.index, +m[1] <= 12 && +m[2] <= 12 && +m[1] !== +m[2]);
  return out.sort((a, b) => a.index - b.index).filter((d, i, a) => i === 0 || d.index !== a[i - 1].index);
}

export function addMonths(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const total = (m - 1) + months;
  const ny = y + Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ny, nm, Math.min(d, last))).toISOString().slice(0, 10);
}
/** "Expiry" for a term running N months from start is the day before the anniversary. */
export function termEnd(startIso: string, months: number): string {
  const d = new Date(addMonths(startIso, months) + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
export function daysBetween(aIso: string, bIso: string): number {
  return Math.round((Date.parse(bIso + "T00:00:00Z") - Date.parse(aIso + "T00:00:00Z")) / 86400000);
}
export const today = () => new Date().toISOString().slice(0, 10);
export function addDays(isoDate: string, n: number) {
  const d = new Date(isoDate + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
export function fmtDate(isoDate?: string | null) {
  if (!isoDate) return "-";
  const d = new Date(isoDate + "T00:00:00Z");
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}
