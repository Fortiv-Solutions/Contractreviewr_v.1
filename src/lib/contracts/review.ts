import type { Clause, Entity, Page } from "../documents/extract";
import { clauseLabel, fmtMoney } from "../documents/extract";
import { docTypeLabel } from "../documents/classify";
import { defaultPolicyFor, type PolicyRules, type RiskLevel } from "./policies";
import { RULES, missingClauseHits, type RuleCtx } from "./rules";
import { LEVEL_LABEL, LEVEL_ORDER, METHODOLOGY_ID, scoreFindings } from "./scoring";
import type { Industry } from "../documents/classify";

export type ReviewFinding = {
  ruleId: string; category: string; clauseType: string | null; level: RiskLevel; title: string; explanation: string; excerpt: string | null; page: number | null;
  businessImpact: string; suggestedAction: string; confidence: number; clauseIndex: number | null;
};
export type ReviewResult = { findings: ReviewFinding[]; score: number; level: RiskLevel; counts: Record<RiskLevel, number>; summary: string; methodology: string; keyTerms: { label: string; value: string }[]; deadlines: { label: string; date: string }[] };

export function runReview(input: { pages: Page[]; clauses: Clause[]; entities: Entity[]; docType: string; industry: Industry; policy?: PolicyRules }): ReviewResult {
  const policy = input.policy ?? defaultPolicyFor(input.industry);
  const ctx: RuleCtx = { clauses: input.clauses, entities: input.entities, pages: input.pages, docType: input.docType, policy, text: input.pages.map((p) => p.text).join("\n") };
  const findings: ReviewFinding[] = [];
  const seen = new Set<string>();
  for (const r of RULES) {
    if (policy.disabledRules.includes(r.id)) continue;
    if (r.applies && !r.applies(ctx)) continue;
    let hits;
    try { hits = r.run(ctx); } catch { continue; }
    for (const h of hits) {
      const key = `${r.id}:${h.clause ? input.clauses.indexOf(h.clause) : h.page}`;
      if (seen.has(key)) continue; seen.add(key);
      findings.push({
        ruleId: r.id, category: r.category, clauseType: h.clause?.clauseType ?? r.clauseType ?? null, level: policy.levelOverrides[r.id] ?? r.level, title: r.title,
        explanation: r.explanation(h), excerpt: h.excerpt.slice(0, 400), page: h.page, businessImpact: r.impact, suggestedAction: r.action, confidence: h.confidence,
        clauseIndex: h.clause ? input.clauses.indexOf(h.clause) : null,
      });
    }
  }
  for (const m of missingClauseHits(ctx)) {
    const id = `MISSING:${m.clauseType}`;
    if (policy.disabledRules.includes(id)) continue;
    findings.push({
      ruleId: id, category: "Missing contractual protections", clauseType: m.clauseType, level: policy.levelOverrides[id] ?? m.level, title: `No ${clauseLabel(m.clauseType).toLowerCase()} clause detected`,
      explanation: `The ${docTypeLabel(input.docType)} policy expects a ${clauseLabel(m.clauseType).toLowerCase()} clause, but none was detected in the extracted text. This is absence of evidence, not proof that the document lacks it; verify against the source.`,
      excerpt: null, page: null, businessImpact: "A protection or required term may be absent.", suggestedAction: `Confirm in the source; add a ${clauseLabel(m.clauseType).toLowerCase()} clause if it is genuinely missing.`, confidence: 0.65, clauseIndex: null,
    });
  }
  findings.sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level) || b.confidence - a.confidence);
  const { score, level, counts } = scoreFindings(findings.map((f) => ({ level: f.level, confidence: f.confidence })));
  const ev = (k: string) => input.entities.find((e) => e.kind === k && e.verification !== "missing");
  const keyTerms = ([["Contract type", docTypeLabel(input.docType)], ["Parties", ev("parties")?.value], ["Effective date", ev("effective_date")?.value], ["Expiry date", ev("expiry_date")?.value], ["Contract value", ev("contract_value")?.value],
    ["Payment terms", ev("payment_terms")?.value], ["Governing law", ev("governing_law")?.value], ["Jurisdiction", ev("jurisdiction")?.value]] as [string, string | null | undefined][])
    .filter(([, v]) => v).map(([label, value]) => ({ label, value: value! }));
  const deadlines: { label: string; date: string }[] = [];
  const exp = ev("expiry_date")?.normalized; if (exp) deadlines.push({ label: "Expiry", date: exp });
  const summary = buildSummary(input.docType, keyTerms, counts, score, level, findings, input.entities);
  return { findings, score, level, counts, summary, methodology: METHODOLOGY_ID, keyTerms, deadlines };
}

function buildSummary(docType: string, keyTerms: { label: string; value: string }[], counts: Record<RiskLevel, number>, score: number, level: RiskLevel, findings: ReviewFinding[], entities: Entity[]) {
  const t = (l: string) => keyTerms.find((k) => k.label === l)?.value;
  const parts: string[] = [];
  parts.push(`${docTypeLabel(docType)}${t("Parties") ? ` between ${t("Parties")!.replace(/;\s*/, " and ")}` : ""}.`);
  const terms = [t("Effective date") && `effective ${t("Effective date")}`, t("Expiry date") && `expiring ${t("Expiry date")}`, t("Contract value") && `value ${t("Contract value")}`, t("Governing law") && `governed by the laws of ${t("Governing law")}`].filter(Boolean);
  if (terms.length) parts.push(`Key terms: ${terms.join(", ")}.`);
  const missing = entities.filter((e) => e.verification === "missing" && ["effective_date", "expiry_date", "governing_law", "jurisdiction", "signature"].includes(e.kind)).map((e) => e.label.toLowerCase());
  if (missing.length) parts.push(`Not found in the text: ${missing.join(", ")}.`);
  const open = findings.filter((f) => f.level !== "info");
  parts.push(open.length ? `${open.length} finding(s) need attention: ${LEVEL_ORDER.filter((l) => counts[l] && l !== "info").map((l) => `${counts[l]} ${LEVEL_LABEL[l].toLowerCase()}`).join(", ")}. Overall risk ${LEVEL_LABEL[level].toLowerCase()} (score ${score}/100, ${METHODOLOGY_ID}).` : `No material findings detected by the rules engine (score ${score}/100).`);
  const top = open.slice(0, 3).map((f) => f.title);
  if (top.length) parts.push(`Top issues: ${top.join("; ")}.`);
  parts.push("This is an assistive, rules-based review of extracted text. It is not legal advice and must be confirmed by a qualified reviewer.");
  return parts.join(" ");
}
export { fmtMoney };
