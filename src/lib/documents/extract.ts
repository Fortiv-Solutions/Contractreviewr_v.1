import { findDates, termEnd, type FoundDate } from "../dates";
import { docTypeLabel } from "./classify";

export type Page = { pageNumber: number; text: string };
export type Verification = "verified" | "uncertain" | "missing";

export type Clause = { clauseType: string; heading: string; text: string; page: number; charStart: number; charEnd: number; confidence: number };
export type Entity = {
  kind: string; label: string; value: string | null; normalized: string | null; page: number | null; excerpt: string | null;
  charStart: number | null; charEnd: number | null; confidence: number; verification: Verification; method: "rules" | "computed" | "llm";
};

/* ------------------------------------------------------------------ clause taxonomy */
export const CLAUSE_TYPES: { id: string; label: string; heading: RegExp; body: RegExp[] }[] = [
  { id: "definitions", label: "Definitions", heading: /definitions?|interpretation/i, body: [/shall mean/i, /has the meaning/i] },
  { id: "term", label: "Term", heading: /\bterm\b|duration|commencement/i, body: [/shall (?:commence|continue)/i, /initial term/i, /for a (?:term|period) of/i] },
  { id: "renewal", label: "Renewal", heading: /renewal|extension/i, body: [/automatically renew/i, /renew(?:ed|al)? for/i, /successive (?:terms|periods)/i] },
  { id: "termination", label: "Termination", heading: /terminat|cancell?ation/i, body: [/may terminate/i, /terminat(?:e|ion) (?:this|the) agreement/i, /upon termination/i, /for convenience/i] },
  { id: "payment", label: "Payment", heading: /payment|fees?|consideration|price|rent|charges|remuneration|invoic/i, body: [/shall pay/i, /payable/i, /invoice/i, /within \d+ days/i] },
  { id: "confidentiality", label: "Confidentiality", heading: /confidential|non-disclosure/i, body: [/confidential information/i, /shall not disclose/i] },
  { id: "indemnity", label: "Indemnification", heading: /indemn/i, body: [/indemnif/i, /hold harmless/i] },
  { id: "liability", label: "Limitation of Liability", heading: /liabilit|limitation/i, body: [/liability (?:shall|will)/i, /aggregate liability/i, /consequential damages/i, /unlimited liability/i] },
  { id: "warranties", label: "Representations & Warranties", heading: /warrant|represent/i, body: [/represents? and warrants?/i, /warrants? that/i] },
  { id: "ip", label: "Intellectual Property", heading: /intellectual property|ownership of work|proprietary|copyright/i, body: [/intellectual property/i, /work product/i, /copyright/i] },
  { id: "governing_law", label: "Governing Law", heading: /governing law|applicable law/i, body: [/governed by (?:and construed )?(?:in accordance with )?the laws?/i] },
  { id: "jurisdiction", label: "Jurisdiction", heading: /jurisdiction|venue/i, body: [/exclusive jurisdiction/i, /courts? (?:at|of|in) /i, /submit to the jurisdiction/i] },
  { id: "dispute_resolution", label: "Dispute Resolution", heading: /dispute|arbitration|mediation/i, body: [/arbitrat/i, /mediation/i, /dispute(?:s)? (?:arising|shall)/i] },
  { id: "force_majeure", label: "Force Majeure", heading: /force majeure/i, body: [/force majeure/i, /act of god/i, /beyond (?:its|their) reasonable control/i] },
  { id: "assignment", label: "Assignment", heading: /assign|transfer|novation/i, body: [/may not assign/i, /assign(?:ed)? (?:its|this)/i] },
  { id: "notices", label: "Notices", heading: /notice/i, body: [/written notice/i, /deemed (?:received|delivered)/i] },
  { id: "amendment", label: "Amendment", heading: /amend|variation|modif/i, body: [/amended only/i, /in writing signed/i] },
  { id: "entire_agreement", label: "Entire Agreement", heading: /entire agreement|whole agreement|merger/i, body: [/entire agreement/i, /supersedes all prior/i] },
  { id: "non_compete", label: "Non-Compete / Non-Solicit", heading: /non-?compet|non-?solicit|restrictive/i, body: [/shall not (?:compete|solicit)/i, /restraint of trade/i] },
  { id: "insurance", label: "Insurance", heading: /insurance/i, body: [/maintain insurance/i] },
  { id: "penalties", label: "Penalties & Liquidated Damages", heading: /penalt|liquidated|late fee|default interest/i, body: [/liquidated damages/i, /penalty/i, /interest at/i, /per annum/i] },
  { id: "obligations", label: "Obligations", heading: /obligation|duties|responsibilit|covenant/i, body: [/shall (?:ensure|provide|deliver|maintain|comply)/i] },
  { id: "possession", label: "Possession", heading: /possession|handover|delivery of (?:the )?(?:unit|property)/i, body: [/possession of the/i, /handover/i, /delay in possession/i] },
  { id: "title", label: "Title & Ownership", heading: /title|ownership|encumbranc|conveyance/i, body: [/free from (?:all )?encumbrances/i, /marketable title/i, /absolute owner/i, /clear title/i] },
  { id: "default", label: "Events of Default", heading: /default|breach/i, body: [/event of default/i, /acceleration/i, /cross[- ]default/i] },
  { id: "security", label: "Security / Collateral", heading: /security|collateral|mortgage|guarantee|hypothecation/i, body: [/mortgage/i, /personal guarantee/i, /hypothecat/i, /collateral/i] },
  { id: "financial_covenants", label: "Financial Covenants", heading: /financial covenant|covenants/i, body: [/coverage ratio/i, /leverage ratio/i, /net worth/i, /shall (?:not )?(?:be )?(?:less|greater|exceed)/i] },
  { id: "interest", label: "Interest Rate", heading: /interest/i, body: [/rate of interest/i, /floating rate/i, /per annum/i, /spread/i] },
  { id: "prepayment", label: "Prepayment", heading: /prepay|pre-payment/i, body: [/prepay/i, /pre-payment/i, /foreclos/i] },
  { id: "signatures", label: "Signatures", heading: /signature|execution|witness/i, body: [/in witness whereof/i, /signed (?:by|and delivered)/i, /executed by/i] },
  { id: "miscellaneous", label: "Miscellaneous", heading: /miscellaneous|general provisions|severab|waiver/i, body: [/severab/i, /waiver/i, /counterparts/i] },
];
export const clauseLabel = (id: string) => CLAUSE_TYPES.find((c) => c.id === id)?.label ?? "General";

/* ------------------------------------------------------------------ segmentation */
const BOUNDARY = /^[ \t]*(?:(?:article|section|clause)\s+)?(?:\d{1,2}|[IVX]{1,5})[.)]\s+(\S.{0,200})$|^[ \t]*(?:article|section|clause)\s+(?:\d{1,2}|[IVX]{1,5})\b.{0,100}$|^[ \t]*[A-Z][A-Z0-9 &/,'\-]{3,70}$/;

export function segmentClauses(pages: Page[]): Clause[] {
  const raw: { page: number; start: number; heading: string }[] = [];
  const bodies = new Map<number, string>();
  for (const pg of pages) {
    bodies.set(pg.pageNumber, pg.text);
    let pos = 0;
    for (const line of pg.text.split("\n")) {
      const trimmed = line.trim();
      if (trimmed && BOUNDARY.test(line) && !/^\d{1,2}[.)]\s+\d/.test(trimmed)) raw.push({ page: pg.pageNumber, start: pos, heading: trimmed.replace(/^(?:(?:article|section|clause)\s+)?(?:\d{1,2}|[IVX]{1,5})[.)]?\s*/i, "").slice(0, 120) });
      pos += line.length + 1;
    }
  }
  const out: Clause[] = [];
  const toSlice = (a: { page: number; start: number }, b?: { page: number; start: number }) => {
    let t = "";
    for (const pg of pages) {
      if (pg.pageNumber < a.page || (b && pg.pageNumber > b.page)) continue;
      const s = pg.pageNumber === a.page ? a.start : 0;
      const e = b && pg.pageNumber === b.page ? b.start : pg.text.length;
      t += (t ? "\n" : "") + pg.text.slice(s, e);
    }
    return t.trim();
  };
  if (raw.length < 2) {
    // fall back to paragraph-based segmentation
    for (const pg of pages) {
      let pos = 0;
      for (const para of pg.text.split(/\n{2,}/)) {
        const idx = pg.text.indexOf(para, pos); pos = idx + para.length;
        const t = para.trim();
        if (t.length < 40) continue;
        out.push(typeClause({ heading: t.split(/[.\n]/)[0].slice(0, 80), text: t, page: pg.pageNumber, charStart: Math.max(0, idx), charEnd: idx + para.length }));
      }
    }
    return out;
  }
  for (let i = 0; i < raw.length; i++) {
    const text = toSlice(raw[i], raw[i + 1]);
    if (text.length < 20) continue;
    out.push(typeClause({ heading: raw[i].heading, text, page: raw[i].page, charStart: raw[i].start, charEnd: raw[i].start + text.length }));
  }
  return out;
}

function typeClause(c: { heading: string; text: string; page: number; charStart: number; charEnd: number }): Clause {
  let best = { id: "general", score: 0 };
  for (const t of CLAUSE_TYPES) {
    let s = t.heading.test(c.heading) ? 4 : 0;
    for (const b of t.body) if (b.test(c.text)) s += 1.5;
    if (s > best.score) best = { id: t.id, score: s };
  }
  const confidence = best.score >= 4 ? Math.min(0.95, 0.7 + best.score * 0.04) : best.score >= 1.5 ? 0.55 : 0.3;
  return { clauseType: best.score >= 1.5 ? best.id : "general", ...c, confidence: Number(confidence.toFixed(2)) };
}

/* ------------------------------------------------------------------ money */
export type Money = { amount: number; currency: string; raw: string; index: number };
const MULT: Record<string, number> = { lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7, cr: 1e7, million: 1e6, mn: 1e6, billion: 1e9, bn: 1e9, thousand: 1e3, k: 1e3 };
export function findMoney(text: string): Money[] {
  const out: Money[] = [];
  const re = /(Rs\.?|INR|₹|USD|US\$|\$|EUR|€|GBP|£)\s*([\d,]+(?:\.\d+)?)(?:\s*(lakhs?|lacs?|crores?|cr|million|mn|billion|bn|thousand|k)\b)?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const num = Number(m[2].replace(/,/g, ""));
    if (!isFinite(num) || num === 0) continue;
    const cur = /rs|inr|₹/i.test(m[1]) ? "INR" : /usd|us\$|\$/i.test(m[1]) ? "USD" : /eur|€/i.test(m[1]) ? "EUR" : "GBP";
    out.push({ amount: num * (m[3] ? MULT[m[3].toLowerCase()] ?? 1 : 1), currency: cur, raw: m[0], index: m.index });
  }
  return out;
}
export function fmtMoney(n: number, cur = "INR") {
  return new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en-US", { style: "currency", currency: cur, maximumFractionDigits: 0 }).format(n);
}

const AMOUNT_LABELS: [RegExp, string, number][] = [
  [/(sale|purchase|total)\s+(consideration|price)|consideration/i, "Sale consideration", 3],
  [/loan amount|principal|sanctioned|facility amount|credit limit/i, "Loan / facility amount", 3],
  [/\bmonthly rent\b|\brent\b/i, "Rent", 2], [/\bsecurity deposit\b|\bdeposit\b/i, "Security deposit", 2],
  [/liquidated damages|penalty|forfeit/i, "Penalty / damages", 1], [/aggregate liability|liability (?:shall )?not exceed|cap/i, "Liability cap", 1],
  [/fees?|charges|remuneration|retainer|contract value|contract price/i, "Fees / contract value", 2], [/brokerage|commission/i, "Commission", 1],
];

/* ------------------------------------------------------------------ entities */
const snippet = (text: string, start: number, end: number, pad = 90) => {
  const a = Math.max(0, start - pad), b = Math.min(text.length, end + pad);
  return text.slice(a, b).replace(/\s+/g, " ").trim();
};
const ent = (p: Partial<Entity> & Pick<Entity, "kind" | "label">): Entity => ({
  value: null, normalized: null, page: null, excerpt: null, charStart: null, charEnd: null, confidence: 0, verification: "missing", method: "rules", ...p,
});
const missing = (kind: string, label: string): Entity => ent({ kind, label, verification: "missing", confidence: 0 });
const ver = (c: number): Verification => (c >= 0.8 ? "verified" : "uncertain");

export const CONTRACT_FIELDS: [string, string][] = [
  ["title", "Contract title"], ["contract_type", "Contract type"], ["parties", "Parties"], ["effective_date", "Effective date"], ["expiry_date", "Expiry date"],
  ["renewal", "Renewal terms"], ["contract_value", "Contract value"], ["payment_terms", "Payment terms"], ["termination", "Termination terms"],
  ["governing_law", "Governing law"], ["jurisdiction", "Jurisdiction"], ["confidentiality", "Confidentiality provisions"], ["indemnification", "Indemnification"],
  ["liability_limitation", "Liability limitations"], ["dispute_resolution", "Dispute resolution"], ["intellectual_property", "Intellectual property"],
  ["obligations", "Obligations"], ["penalties", "Penalties"], ["warranties", "Representations and warranties"], ["signature", "Signature information"],
];

export function extractEntities(pages: Page[], opts: { docType?: string; clauses?: Clause[] } = {}): Entity[] {
  const clauses = opts.clauses ?? segmentClauses(pages);
  const out: Entity[] = [];
  const first = pages[0];
  const allText = pages.map((p) => p.text).join("\n");

  // title
  if (first) {
    const lines = first.text.split("\n").map((l) => l.trim()).filter((l) => l.length > 4 && l.length < 140);
    const t = lines.find((l) => /agreement|deed|contract|lease|memorandum|notice|statement|order|undertaking|letter|power of attorney|invoice|report/i.test(l)) ?? lines[0];
    if (t) { const i = first.text.indexOf(t); out.push(ent({ kind: "title", label: "Contract title", value: t, page: 1, excerpt: t, charStart: i, charEnd: i + t.length, confidence: /agreement|deed|contract|lease/i.test(t) ? 0.9 : 0.6, verification: ver(/agreement|deed|contract|lease/i.test(t) ? 0.9 : 0.6) })); }
  }
  out.push(ent({ kind: "contract_type", label: "Contract type", value: docTypeLabel(opts.docType), confidence: opts.docType && opts.docType !== "other" ? 0.75 : 0.2, verification: opts.docType && opts.docType !== "other" ? "uncertain" : "missing", method: "rules" }));

  // parties
  const head = pages.slice(0, 2).map((p) => p.text).join("\n").slice(0, 3000).replace(/\s*\n\s*/g, " ");
  const pm = /(?:by and )?between\s+(?:M\/s\.?\s*)?([A-Z][^,(]{2,90}?)\s*(?:,|\()[\s\S]{0,500}?\band\s+(?:M\/s\.?\s*)?([A-Z][^,(]{2,90}?)\s*(?:,|\()/.exec(head);
  if (pm) {
    const a = pm[1].trim(), b = pm[2].trim();
    const idx = first!.text.indexOf(pm[0].slice(0, 30));
    out.push(ent({ kind: "parties", label: "Parties", value: `${a}; ${b}`, normalized: JSON.stringify([a, b]), page: 1, excerpt: snippet(head, pm.index, pm.index + pm[0].length, 0).slice(0, 300), charStart: idx < 0 ? null : idx, charEnd: idx < 0 ? null : idx + pm[0].length, confidence: 0.7, verification: "uncertain" }));
    out.push(ent({ kind: "party", label: "Party A", value: a, page: 1, excerpt: a, confidence: 0.7, verification: "uncertain" }));
    out.push(ent({ kind: "party", label: "Party B", value: b, page: 1, excerpt: b, confidence: 0.7, verification: "uncertain" }));
  } else out.push(missing("parties", "Parties"));

  // dates
  type DP = FoundDate & { page: number; ctx: string; abs: number };
  const dates: DP[] = [];
  for (const pg of pages) for (const d of findDates(pg.text)) dates.push({ ...d, page: pg.pageNumber, ctx: pg.text.slice(Math.max(0, d.index - 90), d.index).toLowerCase(), abs: d.index });
  const pickDate = (re: RegExp) => dates.find((d) => re.test(d.ctx));
  const eff = pickDate(/effective (?:date|as of|from)|commenc(?:e|ing|ement)|dated|w\.e\.f|with effect from|made (?:and entered )?(?:on|into)|entered into on/) ?? undefined;
  const exp = pickDate(/expir(?:e|y|es|ing)|terminat(?:e|es|ion|ing) on|valid (?:until|till|upto)|until|end date|up to and including/);
  const dateEnt = (kind: string, label: string, d: DP | undefined, conf: number) => d
    ? ent({ kind, label, value: d.raw, normalized: d.iso, page: d.page, excerpt: snippet(pages[d.page - 1].text, d.index, d.index + d.raw.length), charStart: d.index, charEnd: d.index + d.raw.length, confidence: d.ambiguous ? Math.min(conf, 0.6) : conf, verification: ver(d.ambiguous ? Math.min(conf, 0.6) : conf) })
    : missing(kind, label);
  out.push(dateEnt("effective_date", "Effective date", eff, 0.88));
  let expiry = dateEnt("expiry_date", "Expiry date", exp && exp !== eff ? exp : undefined, 0.85);
  const tm = /(?:term|period|duration)\s+of\s+(?:([a-z-]+)\s*)?\(?(\d{1,3})\)?\s*(years?|months?)/i.exec(allText) ?? /for\s+(?:a\s+)?(?:period|term)\s+of\s+(?:([a-z-]+)\s*)?\(?(\d{1,3})\)?\s*(years?|months?)/i.exec(allText);
  if (tm) {
    const n = Number(tm[2]), months = /year/i.test(tm[3]) ? n * 12 : n;
    const pgIdx = pages.findIndex((p) => p.text.includes(tm[0]));
    out.push(ent({ kind: "term", label: "Term", value: `${n} ${/year/i.test(tm[3]) ? "year(s)" : "month(s)"}`, normalized: String(months), page: pgIdx + 1, excerpt: snippet(allText, tm.index, tm.index + tm[0].length), confidence: 0.85, verification: "verified" }));
    if (expiry.verification === "missing" && eff) {
      const computed = termEnd(eff.iso, months);
      expiry = ent({ kind: "expiry_date", label: "Expiry date", value: computed, normalized: computed, page: eff.page, excerpt: `Computed: ${eff.raw} + ${n} ${tm[3]} (${tm[0]})`, confidence: 0.7, verification: "uncertain", method: "computed" });
    }
  }
  out.push(expiry);

  // renewal
  const renew = clauses.find((c) => c.clauseType === "renewal") ?? clauses.find((c) => /automatically renew|renew(?:ed|al)? for/i.test(c.text));
  if (renew) {
    const sent = /[^.]*\b(?:automatically renew|renew(?:ed|al)? for|successive)[^.]*\./i.exec(renew.text)?.[0]?.trim() ?? renew.text.slice(0, 200);
    out.push(ent({ kind: "renewal", label: "Renewal terms", value: sent.slice(0, 260), page: renew.page, excerpt: sent.slice(0, 300), charStart: renew.charStart, charEnd: renew.charEnd, confidence: 0.8, verification: "verified" }));
  } else out.push(missing("renewal", "Renewal terms"));

  // amounts
  const amounts: (Money & { page: number; label: string; score: number })[] = [];
  for (const pg of pages) for (const m of findMoney(pg.text)) {
    const ctx = pg.text.slice(Math.max(0, m.index - 75), m.index + 20);
    let label = "Amount", score = 0;
    for (const [re, l, s] of AMOUNT_LABELS) if (re.test(ctx)) { label = l; score = s; break; }
    amounts.push({ ...m, page: pg.pageNumber, label, score });
  }
  for (const a of amounts.slice(0, 40)) {
    const pg = pages[a.page - 1].text;
    out.push(ent({ kind: "amount", label: a.label, value: a.raw, normalized: String(a.amount), page: a.page, excerpt: snippet(pg, a.index, a.index + a.raw.length), charStart: a.index, charEnd: a.index + a.raw.length, confidence: a.score ? 0.82 : 0.55, verification: a.score ? "verified" : "uncertain" }));
  }
  const valueCand = amounts.filter((a) => ["Sale consideration", "Loan / facility amount", "Fees / contract value"].includes(a.label)).sort((x, y) => y.amount - x.amount)[0];
  out.push(valueCand ? ent({ kind: "contract_value", label: "Contract value", value: valueCand.raw, normalized: `${valueCand.currency} ${valueCand.amount}`, page: valueCand.page, excerpt: snippet(pages[valueCand.page - 1].text, valueCand.index, valueCand.index + valueCand.raw.length), confidence: 0.8, verification: "verified" }) : missing("contract_value", "Contract value"));

  // payment terms
  const payC = clauses.find((c) => c.clauseType === "payment");
  const pd = /(?:within|net)\s*(\d{1,3})\s*(?:\(\w+\)\s*)?(?:calendar\s+|business\s+|working\s+)?days/i.exec(payC?.text ?? allText);
  if (pd) {
    const pgIdx = payC ? payC.page : pages.findIndex((p) => p.text.includes(pd[0])) + 1;
    out.push(ent({ kind: "payment_terms", label: "Payment terms", value: `Payment within ${pd[1]} days`, normalized: pd[1], page: pgIdx, excerpt: snippet(payC?.text ?? allText, pd.index, pd.index + pd[0].length), confidence: 0.85, verification: "verified" }));
  } else if (payC) out.push(ent({ kind: "payment_terms", label: "Payment terms", value: firstSentence(payC.text), page: payC.page, excerpt: firstSentence(payC.text), charStart: payC.charStart, charEnd: payC.charEnd, confidence: 0.6, verification: "uncertain" }));
  else out.push(missing("payment_terms", "Payment terms"));

  // termination notice
  const termC = clauses.find((c) => c.clauseType === "termination");
  if (termC) {
    const nm = /(\d{1,3})\s*(?:\(\w+\)\s*)?days'?\s*(?:prior\s+)?(?:written\s+)?notice/i.exec(termC.text);
    out.push(ent({ kind: "termination", label: "Termination terms", value: nm ? `${nm[1]} days' notice. ${firstSentence(termC.text)}` : firstSentence(termC.text), normalized: nm?.[1] ?? null, page: termC.page, excerpt: firstSentence(termC.text), charStart: termC.charStart, charEnd: termC.charEnd, confidence: 0.85, verification: "verified" }));
  } else out.push(missing("termination", "Termination terms"));

  // governing law & jurisdiction
  const gl = /governed by(?: and construed(?: in accordance)? (?:with|under))?(?: and interpreted in accordance with)? the laws? of\s+([A-Z][A-Za-z ]{2,40}?)(?=[.,;]|\s+and\b|\s+without|\s+shall)/.exec(allText);
  if (gl) { const pgi = pages.findIndex((p) => p.text.includes(gl[0])) + 1; out.push(ent({ kind: "governing_law", label: "Governing law", value: gl[1].trim(), page: pgi, excerpt: snippet(allText, gl.index, gl.index + gl[0].length), confidence: 0.9, verification: "verified" })); }
  else out.push(missing("governing_law", "Governing law"));
  const js = /(?:exclusive\s+)?jurisdiction of (?:the\s+)?(?:competent\s+)?courts?\s+(?:at|of|in)\s+([A-Z][A-Za-z ,]{2,40}?)(?=[.;]|\s+shall|\s+and)/.exec(allText) ?? /courts?\s+(?:at|of|in)\s+([A-Z][A-Za-z]{2,30})\s+(?:shall have|alone shall have)/.exec(allText) ?? /seat (?:and venue )?of (?:the )?arbitration\s+(?:shall be|is)\s+([A-Z][A-Za-z ]{2,30}?)(?=[.,;])/.exec(allText);
  if (js) { const pgi = pages.findIndex((p) => p.text.includes(js[0])) + 1; out.push(ent({ kind: "jurisdiction", label: "Jurisdiction", value: js[1].trim().replace(/,$/, ""), page: pgi, excerpt: snippet(allText, js.index, js.index + js[0].length), confidence: 0.85, verification: "verified" })); }
  else out.push(missing("jurisdiction", "Jurisdiction"));

  // clause-presence fields
  const presence: [string, string, string][] = [
    ["confidentiality", "Confidentiality provisions", "confidentiality"], ["indemnification", "Indemnification", "indemnity"], ["liability_limitation", "Liability limitations", "liability"],
    ["dispute_resolution", "Dispute resolution", "dispute_resolution"], ["intellectual_property", "Intellectual property", "ip"], ["penalties", "Penalties", "penalties"], ["warranties", "Representations and warranties", "warranties"],
  ];
  for (const [kind, label, ct] of presence) {
    const c = clauses.find((x) => x.clauseType === ct);
    out.push(c ? ent({ kind, label, value: firstSentence(c.text), page: c.page, excerpt: firstSentence(c.text), charStart: c.charStart, charEnd: c.charEnd, confidence: Math.max(0.6, c.confidence), verification: ver(c.confidence) }) : missing(kind, label));
  }
  const ob = clauses.filter((c) => c.clauseType === "obligations" || /\bshall\b/i.test(c.heading));
  if (ob.length) out.push(ent({ kind: "obligations", label: "Obligations", value: `${ob.length} obligation clause(s): ${ob.slice(0, 4).map((c) => c.heading).join("; ")}`, page: ob[0].page, excerpt: firstSentence(ob[0].text), confidence: 0.65, verification: "uncertain" }));
  else out.push(missing("obligations", "Obligations"));

  // signatures
  const sg = /in witness whereof|signed (?:by|and delivered)|executed by|signature of|authori[sz]ed signatory/i.exec(allText);
  if (sg) { const pgi = pages.findIndex((p) => p.text.includes(sg[0])) + 1; out.push(ent({ kind: "signature", label: "Signature information", value: "Signature block present", page: pgi, excerpt: snippet(allText, sg.index, sg.index + sg[0].length, 140), confidence: 0.7, verification: "uncertain" })); }
  else out.push(missing("signature", "Signature information"));

  return out;
}

export function firstSentence(t: string) {
  const body = t.replace(/^[^\n]*\n/, "").trim() || t;
  const m = /^[\s\S]{20,400}?[.;](?=\s|$)/.exec(body);
  return (m ? m[0] : body.slice(0, 260)).replace(/\s+/g, " ").trim();
}
