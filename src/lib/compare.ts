import { diffWords } from "diff";
import { segmentClauses, extractEntities, findMoney, clauseLabel, type Clause, type Entity, type Page } from "./documents/extract";
import { findDates } from "./dates";
import { runReview } from "./contracts/review";
import { classifyDocument, type Industry } from "./documents/classify";
import { pctChange } from "./finance/ratios";

export type DocInput = { name: string; pages: Page[]; docType?: string };
export type DiffSeg = { op: "same" | "add" | "del"; text: string };
export type ClauseChange = {
  type: "added" | "removed" | "modified" | "formatting_only"; clauseType: string; label: string; headingA: string | null; headingB: string | null; pageA: number | null; pageB: number | null;
  textA: string | null; textB: string | null; diff: DiffSeg[]; similarity: number; amountChanges: { from: string; to: string }[]; dateChanges: { from: string; to: string }[]; material: boolean;
};
export type CompareResult = {
  summary: { added: number; removed: number; modified: number; formattingOnly: number; unchanged: number; amountChanges: number; dateChanges: number; newRisks: number; resolvedRisks: number };
  changes: ClauseChange[]; newRisks: { ruleId: string; title: string; level: string; page: number | null }[]; resolvedRisks: { ruleId: string; title: string; level: string; page: number | null }[];
  explanation: string; a: { name: string; docType: string }; b: { name: string; docType: string };
};

const stripNum = (s: string) => s.replace(/^\s*(?:(?:article|section|clause)\s+)?(?:\d{1,2}(?:\.\d+)*|[ivx]+)[.)]\s*/i, "");
/** Normalisation that erases presentation only: case, whitespace, punctuation, numbering. */
export const canon = (s: string) => stripNum(s).toLowerCase().replace(/[^a-z0-9%.\s]/g, " ").replace(/\s+/g, " ").trim();
const tokens = (s: string) => new Set(canon(s).split(" ").filter((w) => w.length > 2));
const sim = (a: string, b: string) => { const A = tokens(a), B = tokens(b); if (!A.size && !B.size) return 1; const i = [...A].filter((x) => B.has(x)).length; return i / (A.size + B.size - i || 1); };

function toSegs(a: string, b: string): DiffSeg[] {
  return diffWords(a, b).map((p) => ({ op: p.added ? "add" : p.removed ? "del" : "same", text: p.value }) as DiffSeg);
}
const nums = (t: string) => findMoney(t).map((m) => ({ amount: m.amount, raw: m.raw }));
const diffSets = <T,>(a: T[], b: T[], key: (x: T) => string) => ({ removed: a.filter((x) => !b.some((y) => key(y) === key(x))), added: b.filter((x) => !a.some((y) => key(y) === key(x))) });

export function compareDocuments(A: DocInput, B: DocInput, industry: Industry = "legal"): CompareResult {
  const ca = segmentClauses(A.pages), cb = segmentClauses(B.pages);
  const textA = A.pages.map((p) => p.text).join("\n"), textB = B.pages.map((p) => p.text).join("\n");
  const typeA = A.docType ?? classifyDocument(A.name, textA, industry).type, typeB = B.docType ?? classifyDocument(B.name, textB, industry).type;
  const usedB = new Set<number>(), changes: ClauseChange[] = [];
  let unchanged = 0;
  const mk = (p: Partial<ClauseChange> & Pick<ClauseChange, "type" | "clauseType">): ClauseChange => ({ label: clauseLabel(p.clauseType), headingA: null, headingB: null, pageA: null, pageB: null, textA: null, textB: null, diff: [], similarity: 0, amountChanges: [], dateChanges: [], material: true, ...p });

  for (const a of ca) {
    let best = -1, bestS = 0;
    cb.forEach((b, i) => { if (usedB.has(i)) return; const s = (a.clauseType === b.clauseType ? 0.15 : 0) + sim(a.text, b.text) * 0.85 + (canon(a.heading) === canon(b.heading) ? 0.1 : 0); if (s > bestS) { bestS = s; best = i; } });
    if (best < 0 || bestS < 0.3) { changes.push(mk({ type: "removed", clauseType: a.clauseType, headingA: a.heading, pageA: a.page, textA: a.text, diff: [{ op: "del", text: a.text }] })); continue; }
    usedB.add(best); const b = cb[best];
    if (canon(a.text) === canon(b.text)) { if (a.text.trim() === b.text.trim()) unchanged++; else changes.push(mk({ type: "formatting_only", clauseType: a.clauseType, headingA: a.heading, headingB: b.heading, pageA: a.page, pageB: b.page, textA: a.text, textB: b.text, similarity: 1, material: false, diff: toSegs(a.text, b.text) })); continue; }
    const ma = diffSets(nums(a.text), nums(b.text), (x) => String(x.amount)), da = diffSets(findDates(a.text), findDates(b.text), (x) => x.iso);
    const amountChanges = ma.removed.map((r, i) => ({ from: r.raw, to: ma.added[i]?.raw ?? "(removed)" })).concat(ma.added.slice(ma.removed.length).map((x) => ({ from: "(none)", to: x.raw })));
    const dateChanges = da.removed.map((r, i) => ({ from: r.raw, to: da.added[i]?.raw ?? "(removed)" })).concat(da.added.slice(da.removed.length).map((x) => ({ from: "(none)", to: x.raw })));
    changes.push(mk({ type: "modified", clauseType: a.clauseType, headingA: a.heading, headingB: b.heading, pageA: a.page, pageB: b.page, textA: a.text, textB: b.text, similarity: Number(bestS.toFixed(2)), diff: toSegs(a.text, b.text), amountChanges, dateChanges }));
  }
  cb.forEach((b, i) => { if (!usedB.has(i)) changes.push(mk({ type: "added", clauseType: b.clauseType, headingB: b.heading, pageB: b.page, textB: b.text, diff: [{ op: "add", text: b.text }] })); });

  // risk delta
  const rv = (d: DocInput, c: Clause[], t: string) => { const pages = d.pages; const ents: Entity[] = extractEntities(pages, { docType: t, clauses: c }); return runReview({ pages, clauses: c, entities: ents, docType: t, industry }).findings; };
  const fa = rv(A, ca, typeA), fb = rv(B, cb, typeB);
  const key = (f: { ruleId: string; excerpt: string | null }) => `${f.ruleId}|${(f.excerpt ?? "").slice(0, 40)}`;
  const newRisks = fb.filter((f) => !fa.some((x) => key(x) === key(f)) && f.level !== "info").map((f) => ({ ruleId: f.ruleId, title: f.title, level: f.level, page: f.page }));
  const resolvedRisks = fa.filter((f) => !fb.some((x) => key(x) === key(f)) && f.level !== "info").map((f) => ({ ruleId: f.ruleId, title: f.title, level: f.level, page: f.page }));

  const order = { modified: 0, added: 1, removed: 2, formatting_only: 3 } as const;
  changes.sort((x, y) => order[x.type] - order[y.type]);
  const c = (t: ClauseChange["type"]) => changes.filter((x) => x.type === t).length;
  const summary = { added: c("added"), removed: c("removed"), modified: c("modified"), formattingOnly: c("formatting_only"), unchanged, amountChanges: changes.reduce((n, x) => n + x.amountChanges.length, 0), dateChanges: changes.reduce((n, x) => n + x.dateChanges.length, 0), newRisks: newRisks.length, resolvedRisks: resolvedRisks.length };
  const parts: string[] = [`Compared "${A.name}" with "${B.name}": ${summary.modified} clause(s) modified, ${summary.added} added, ${summary.removed} removed, ${summary.unchanged} unchanged${summary.formattingOnly ? `, ${summary.formattingOnly} formatting-only difference(s) ignored as non-substantive` : ""}.`];
  for (const x of changes.filter((x) => x.amountChanges.length).slice(0, 3)) parts.push(`${x.label}: amount changed ${x.amountChanges.map((a) => `${a.from} -> ${a.to}`).join(", ")}.`);
  for (const x of changes.filter((x) => x.dateChanges.length).slice(0, 2)) parts.push(`${x.label}: date changed ${x.dateChanges.map((a) => `${a.from} -> ${a.to}`).join(", ")}.`);
  if (newRisks.length) parts.push(`New risk(s) in the second document: ${newRisks.slice(0, 3).map((r) => r.title).join("; ")}.`);
  if (resolvedRisks.length) parts.push(`Risk(s) no longer present: ${resolvedRisks.slice(0, 3).map((r) => r.title).join("; ")}.`);
  return { summary, changes, newRisks, resolvedRisks, explanation: parts.join(" "), a: { name: A.name, docType: typeA }, b: { name: B.name, docType: typeB } };
}

/* ------------------------------------------------------------------ financial figures */
export type FigureDelta = { key: string; label: string; a: number | null; b: number | null; change: number | null; pct: number | null; direction: "up" | "down" | "flat" | "n/a" };
export function compareFigures(a: Record<string, number | null | undefined>, b: Record<string, number | null | undefined>, labels: Record<string, string> = {}): FigureDelta[] {
  const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)]));
  return keys.filter((k) => typeof a[k] === "number" || typeof b[k] === "number").map((key) => {
    const x = typeof a[key] === "number" ? (a[key] as number) : null, y = typeof b[key] === "number" ? (b[key] as number) : null;
    const change = x !== null && y !== null ? Math.round((y - x) * 100) / 100 : null;
    return { key, label: labels[key] ?? key, a: x, b: y, change, pct: pctChange(y, x), direction: change === null ? "n/a" : change > 0 ? "up" : change < 0 ? "down" : "flat" } as FigureDelta;
  });
}
