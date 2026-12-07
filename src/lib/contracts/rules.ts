import type { Clause, Entity, Page } from "../documents/extract";
import { clauseLabel } from "../documents/extract";
import { isContractType } from "../documents/classify";
import type { PolicyRules, RiskLevel } from "./policies";

export type RuleCtx = { clauses: Clause[]; entities: Entity[]; pages: Page[]; docType: string; policy: PolicyRules; text: string };
export type Hit = { clause?: Clause; excerpt: string; page: number; confidence: number; vars?: Record<string, string | number> };
export type Rule = {
  id: string; category: string; clauseType?: string; level: RiskLevel; title: string;
  explanation: (h: Hit) => string; impact: string; action: string;
  applies?: (c: RuleCtx) => boolean; run: (c: RuleCtx) => Hit[];
};

const win = (t: string, i: number, len: number, pad = 110) => t.slice(Math.max(0, i - pad), Math.min(t.length, i + len + pad)).replace(/\s+/g, " ").trim();

function scan(c: RuleCtx, types: string[] | null, re: RegExp, confidence = 0.85): Hit[] {
  const out: Hit[] = [];
  for (const cl of c.clauses) {
    if (types && !types.includes(cl.clauseType)) continue;
    const m = re.exec(cl.text);
    if (m) out.push({ clause: cl, excerpt: win(cl.text, m.index, m[0].length), page: cl.page, confidence, vars: { match: m[0], g1: m[1] ?? "" } });
  }
  return out;
}
const has = (c: RuleCtx, type: string, fallback?: RegExp) => c.clauses.some((x) => x.clauseType === type) || (fallback ? fallback.test(c.text) : false);
const entity = (c: RuleCtx, kind: string) => c.entities.find((e) => e.kind === kind && e.verification !== "missing");
const isContract = (c: RuleCtx) => isContractType(c.docType) || c.docType === "other";
const one = (c: RuleCtx, re: RegExp, types: string[] | null = null) => scan(c, types, re).slice(0, 1);

const REAL_ESTATE = ["sale_purchase_agreement", "builder_buyer_agreement", "sale_deed", "lease_agreement", "lease_deed", "development_agreement"];
const LOAN = ["loan_agreement", "credit_agreement"];

export const RULES: Rule[] = [
  /* ---------------- liability ---------------- */
  { id: "LIAB-UNLIMITED", category: "Unlimited liability", clauseType: "liability", level: "critical", title: "Potentially unlimited liability",
    explanation: () => "The wording indicates liability is not capped or is expressly unlimited, so exposure is not bounded by contract value.",
    impact: "Uncapped financial exposure that could exceed the value of the engagement.", action: "Escalate to legal. Negotiate an aggregate cap (for example, fees paid in the prior 12 months).",
    run: (c) => scan(c, null, /unlimited liability|liability (?:shall be|is|will be) unlimited|without (?:any )?(?:limit|cap)\b|no (?:limit|cap|ceiling) (?:on|to|upon) (?:its |the )?liability|shall not be (?:limited|subject to any cap)/i, 0.9) },
  { id: "LIAB-NO-CAP", category: "Missing contractual protections", clauseType: "liability", level: "high", title: "Liability clause without a monetary cap",
    explanation: () => "A liability clause was found but no monetary cap (\"shall not exceed\", \"limited to\", \"aggregate liability\") was detected in it.",
    impact: "Exposure may be unbounded by contract; recoverable damages are not limited.", action: "Confirm with legal whether a cap exists elsewhere; if not, request one.",
    applies: (c) => isContract(c),
    run: (c) => c.clauses.filter((x) => x.clauseType === "liability" && !/not exceed|limited to|aggregate liability|capped|maximum liability|cap\b/i.test(x.text) && !/unlimited|without (?:any )?(?:limit|cap)/i.test(x.text)).map((x) => ({ clause: x, excerpt: x.text.slice(0, 220).replace(/\s+/g, " "), page: x.page, confidence: 0.7 })).slice(0, 1) },
  { id: "IND-BROAD", category: "Indemnification exposure", clauseType: "indemnity", level: "high", title: "Broad indemnification wording",
    explanation: () => "The indemnity covers \"any and all\" claims or losses, or applies regardless of fault, which widens exposure beyond third-party claims.",
    impact: "Open-ended liability for losses including those not caused by the indemnifying party.", action: "Narrow to third-party claims caused by breach or negligence; add a cap and a notice-and-defence procedure.",
    run: (c) => scan(c, ["indemnity", "liability"], /any and all (?:claims|losses|liabilit|damages|costs)|all (?:claims|losses|damages)[^.]{0,60}whatsoever|regardless of (?:fault|negligence)|including (?:the )?(?:indemnitee's|its own) (?:negligence|fault)/i, 0.88) },
  { id: "IND-ONE-SIDED", category: "Indemnification exposure", clauseType: "indemnity", level: "medium", title: "One-sided indemnity",
    explanation: () => "The indemnity appears to run from one party only; no mutual or reciprocal wording was detected.",
    impact: "Asymmetric risk allocation.", action: "Request mutual indemnities or confirm the asymmetry is commercially acceptable.",
    run: (c) => c.clauses.filter((x) => x.clauseType === "indemnity" && /shall indemnify|agrees to indemnify/i.test(x.text) && !/each party|either party|mutual|both parties/i.test(x.text) && !/any and all/i.test(x.text)).map((x) => ({ clause: x, excerpt: x.text.slice(0, 220).replace(/\s+/g, " "), page: x.page, confidence: 0.7 })).slice(0, 1) },
  /* ---------------- termination ---------------- */
  { id: "TERM-UNILATERAL", category: "Unfavorable termination", clauseType: "termination", level: "high", title: "Unilateral termination right",
    explanation: () => "One party may terminate for convenience or at its sole discretion, and no reciprocal right for the other party was detected in this clause.",
    impact: "The counterparty can exit at will, leaving you with stranded costs and no recourse.", action: "Request a mutual right or a minimum commitment period with a termination fee.",
    run: (c) => c.clauses.filter((x) => x.clauseType === "termination").flatMap((x) => {
      const m = /may terminate[^.]{0,120}(?:at any time|for convenience|without cause|sole discretion)|(?:sole|absolute) discretion[^.]{0,80}terminat/i.exec(x.text);
      if (!m || /either party|each party|both parties|the other party may/i.test(x.text)) return [];
      return [{ clause: x, excerpt: win(x.text, m.index, m[0].length), page: x.page, confidence: 0.82 }];
    }).slice(0, 1) },
  { id: "TERM-IMMEDIATE", category: "Unfavorable termination", clauseType: "termination", level: "medium", title: "Immediate termination without cure period",
    explanation: () => "Termination can take effect immediately and no cure/remedy period was detected in the clause.",
    impact: "No opportunity to remedy a breach before losing the contract.", action: "Add a 15-30 day cure period for remediable breaches.",
    run: (c) => c.clauses.filter((x) => x.clauseType === "termination" && /terminate[^.]{0,60}immediately|with immediate effect/i.test(x.text) && !/cure|remed(?:y|ied)/i.test(x.text)).map((x) => ({ clause: x, excerpt: x.text.slice(0, 220).replace(/\s+/g, " "), page: x.page, confidence: 0.78 })).slice(0, 1) },
  { id: "TERM-LONG-NOTICE", category: "Unfavorable termination", clauseType: "termination", level: "low", title: "Long termination notice period",
    explanation: (h) => `Termination notice of ${h.vars?.g1} days exceeds the policy threshold.`, impact: "Reduced flexibility to exit.", action: "Check whether a shorter notice period is acceptable.",
    run: (c) => scan(c, ["termination"], /(\d{2,3})\s*(?:\(\w+\)\s*)?days'?\s*(?:prior\s+)?(?:written\s+)?notice/i).filter((h) => Number(h.vars?.g1) > c.policy.thresholds.maxNoticeDays) },
  { id: "AUTO-RENEW", category: "Renewal risk", clauseType: "renewal", level: "medium", title: "Automatic renewal",
    explanation: () => "The agreement renews automatically unless notice is given. A missed notice window locks the business into another term.",
    impact: "Unintended renewal and continued payment obligations.", action: "Calendar the non-renewal notice deadline and assign an owner.",
    run: (c) => scan(c, null, /automatically renew|renew(?:s|ed)? automatically|auto-?renew/i, 0.9).slice(0, 1) },
  /* ---------------- governing law / disputes ---------------- */
  { id: "GOVLAW-MISSING", category: "Jurisdiction concerns", clauseType: "governing_law", level: "medium", title: "No governing law detected",
    explanation: () => "No governing-law provision was detected in the extracted text. This is an absence of evidence, not proof the contract lacks one; verify against the source.",
    impact: "Uncertainty about which law interprets the agreement.", action: "Confirm in the source document; add a governing-law clause if absent.",
    applies: (c) => isContract(c) && c.pages.length > 0,
    run: (c) => (entity(c, "governing_law") || has(c, "governing_law") ? [] : [{ excerpt: "(no governing-law language found)", page: 1, confidence: 0.65 }]) },
  { id: "DISPUTE-MISSING", category: "Jurisdiction concerns", clauseType: "dispute_resolution", level: "medium", title: "No dispute-resolution or jurisdiction clause detected",
    explanation: () => "Neither a dispute-resolution mechanism nor a jurisdiction clause was detected. Verify against the source before relying on this.",
    impact: "Disputes may be litigated in an unfavourable forum.", action: "Add arbitration/mediation or an exclusive-jurisdiction clause.",
    applies: (c) => isContract(c) && c.pages.length > 0,
    run: (c) => (has(c, "dispute_resolution") || has(c, "jurisdiction") || entity(c, "jurisdiction") ? [] : [{ excerpt: "(no dispute-resolution or jurisdiction language found)", page: 1, confidence: 0.65 }]) },
  { id: "JURIS-EXCLUSIVE", category: "Jurisdiction concerns", clauseType: "jurisdiction", level: "info", title: "Exclusive jurisdiction clause",
    explanation: () => "An exclusive-jurisdiction clause fixes the forum. Confirm the named forum is acceptable and practical.",
    impact: "Cost and convenience of enforcing rights.", action: "Verify the forum with legal.",
    run: (c) => scan(c, null, /exclusive jurisdiction/i).slice(0, 1) },
  /* ---------------- confidentiality / IP ---------------- */
  { id: "CONF-PERPETUAL", category: "Confidentiality", clauseType: "confidentiality", level: "medium", title: "Perpetual confidentiality obligation",
    explanation: () => "Confidentiality obligations survive indefinitely with no end date.", impact: "Indefinite compliance burden.", action: "Consider a fixed survival period (for example 3-5 years), with trade secrets carved out.",
    run: (c) => scan(c, null, /(?:confidential|surviv)[^.]{0,160}?(?:perpetu|indefinite(?:ly)?|in perpetuity)/i).slice(0, 1) },
  { id: "IP-BROAD", category: "Intellectual property", clauseType: "ip", level: "high", title: "Broad IP assignment",
    explanation: () => "Intellectual property assignment language is broad and may capture pre-existing or unrelated IP.", impact: "Loss of ownership of background IP.", action: "Limit assignment to deliverables created specifically for the engagement; carve out background IP.",
    run: (c) => scan(c, ["ip"], /all (?:right, title and interest|intellectual property)[^.]{0,160}(?:shall (?:vest|belong)|assign|transfer)|whether or not (?:related|developed)|pre-?existing/i, 0.78).slice(0, 1) },
  /* ---------------- money ---------------- */
  { id: "PENALTY-INTEREST", category: "Unusual financial obligations", clauseType: "penalties", level: "high", title: "High interest / late-payment rate",
    explanation: (h) => `A rate of ${h.vars?.annual}% per year was detected, above the policy threshold.`, impact: "Costly late-payment exposure.", action: "Negotiate a lower rate or a grace period.",
    run: (c) => {
      const out: Hit[] = [];
      for (const cl of c.clauses) {
        const re = /(\d{1,2}(?:\.\d+)?)\s*%\s*(per annum|p\.a\.|per year|annually|per month|p\.m\.|monthly)?/gi; let m: RegExpExecArray | null;
        while ((m = re.exec(cl.text))) {
          const near = cl.text.slice(Math.max(0, m.index - 80), m.index + 60);
          if (!/interest|late|delay|default|penal/i.test(near)) continue;
          const annual = /month|p\.m\./i.test(m[2] ?? "") ? Number(m[1]) * 12 : Number(m[1]);
          if (m[2] && annual > c.policy.thresholds.maxInterestPctPerYear) out.push({ clause: cl, excerpt: win(cl.text, m.index, m[0].length), page: cl.page, confidence: 0.85, vars: { annual } });
        }
      }
      return out.slice(0, 1);
    } },
  { id: "PENALTY-LD", category: "Unusual financial obligations", clauseType: "penalties", level: "medium", title: "Penalty / liquidated damages clause",
    explanation: () => "The agreement imposes penalties or liquidated damages. Check amounts and enforceability.", impact: "Fixed financial consequences for breach or delay.", action: "Review quantum and triggers with legal/finance.",
    run: (c) => scan(c, null, /liquidated damages|penalt(?:y|ies)\b/i).slice(0, 1) },
  { id: "PAY-LONG", category: "Unusual financial obligations", clauseType: "payment", level: "medium", title: "Extended payment terms",
    explanation: (h) => `Payment is due in ${h.vars?.g1} days, longer than the ${"policy"} threshold.`, impact: "Working-capital strain on the receiving party.", action: "Negotiate shorter terms or early-payment incentives.",
    run: (c) => scan(c, ["payment"], /(?:within|net)\s*(\d{2,3})\s*(?:\(\w+\)\s*)?days/i).filter((h) => Number(h.vars?.g1) > c.policy.thresholds.maxPaymentDays).slice(0, 1) },
  /* ---------------- other contract terms ---------------- */
  { id: "NONCOMPETE", category: "Restrictive covenants", clauseType: "non_compete", level: "medium", title: "Non-compete / non-solicit restriction",
    explanation: () => "A restrictive covenant was found. Enforceability varies by jurisdiction and scope; qualified legal judgment is needed.", impact: "Limits future business or hiring.", action: "Review scope, duration and geography with counsel.",
    run: (c) => c.clauses.filter((x) => x.clauseType === "non_compete").map((x) => ({ clause: x, excerpt: x.text.slice(0, 220).replace(/\s+/g, " "), page: x.page, confidence: 0.8 })).slice(0, 1) },
  { id: "ASSIGN-FREE", category: "Unfavorable terms", clauseType: "assignment", level: "medium", title: "Assignment without consent",
    explanation: () => "A party may assign its rights without the other's consent.", impact: "Counterparty could change without your approval.", action: "Require prior written consent or a change-of-control notice.",
    run: (c) => scan(c, null, /may assign[^.]{0,80}without[^.]{0,30}consent/i).slice(0, 1) },
  { id: "AMBIG-DISCRETION", category: "Ambiguous wording", level: "low", title: "Discretionary wording",
    explanation: () => "\"Sole discretion\"-type wording gives one party unchecked latitude and can be hard to challenge.", impact: "Unpredictable decisions.", action: "Add objective criteria or a reasonableness standard.",
    run: (c) => scan(c, null, /sole (?:and absolute )?discretion|absolute discretion|as it deems fit/i, 0.8).slice(0, 2) },
  { id: "AMBIG-VAGUE", category: "Ambiguous wording", level: "info", title: "Vague timing/effort language",
    explanation: () => "Terms like \"as soon as practicable\" or \"best efforts\" are open to interpretation.", impact: "Disputes over performance standards.", action: "Replace with measurable deadlines or standards.",
    run: (c) => scan(c, null, /as soon as practicable|reasonable time|best efforts|from time to time/i, 0.7).slice(0, 1) },
  { id: "SIG-MISSING", category: "Missing documentation", level: "medium", title: "No signature block detected",
    explanation: () => "No signature or execution block was detected. The document may be an unsigned draft or the signature page may be missing.", impact: "Enforceability depends on proper execution.", action: "Obtain the signed copy or confirm execution status.",
    applies: (c) => isContract(c) && c.pages.length > 0,
    run: (c) => (entity(c, "signature") || has(c, "signatures") ? [] : [{ excerpt: "(no signature/execution language found)", page: c.pages.length || 1, confidence: 0.6 }]) },
  { id: "DATE-CONFLICT", category: "Conflicting provisions", level: "high", title: "Expiry date is not after effective date",
    explanation: () => "The detected expiry date falls on or before the effective date, which is inconsistent.", impact: "The term may be mis-stated.", action: "Verify dates against the source document.",
    run: (c) => { const e = entity(c, "effective_date"), x = entity(c, "expiry_date"); return e?.normalized && x?.normalized && x.normalized <= e.normalized ? [{ excerpt: `${e.value} -> ${x.value}`, page: x.page ?? 1, confidence: 0.8 }] : []; } },
  /* ---------------- real estate ---------------- */
  { id: "RE-POSSESSION-REMEDY", category: "Agreement inconsistencies", clauseType: "possession", level: "high", title: "No remedy for delayed possession",
    explanation: () => "A possession clause exists, but no compensation, interest or refund for delay was detected in it.", impact: "Buyer bears the cost of developer delay.", action: "Request delay compensation or refund-with-interest wording; check RERA entitlements with counsel.",
    applies: (c) => REAL_ESTATE.includes(c.docType),
    run: (c) => c.clauses.filter((x) => x.clauseType === "possession" && !/interest|compensat|penalt|refund|damages/i.test(x.text)).map((x) => ({ clause: x, excerpt: x.text.slice(0, 220).replace(/\s+/g, " "), page: x.page, confidence: 0.75 })).slice(0, 1) },
  { id: "RE-FORFEIT", category: "Unusual financial obligations", level: "high", title: "High forfeiture of amounts paid",
    explanation: (h) => `Forfeiture of ${h.vars?.g1}% was detected, above the policy threshold.`, impact: "Large loss on cancellation or default.", action: "Negotiate a lower forfeiture percentage.",
    applies: (c) => REAL_ESTATE.includes(c.docType),
    run: (c) => scan(c, null, /forfeit[^.]{0,100}?(\d{1,3}(?:\.\d+)?)\s*%/i).filter((h) => Number(h.vars?.g1) > c.policy.thresholds.maxForfeitPct).slice(0, 1) },
  { id: "RE-TITLE-EVIDENCE", category: "Missing title evidence", level: "high", title: "Title evidence not referenced",
    explanation: () => "No reference to title, encumbrance or chain-of-title evidence was detected. Ownership and authenticity cannot be established from document text alone and require human verification.", impact: "Risk of defective title.", action: "Request title report, encumbrance certificate and chain-of-title documents; verify with counsel.",
    applies: (c) => ["sale_purchase_agreement", "sale_deed", "builder_buyer_agreement", "development_agreement"].includes(c.docType),
    run: (c) => (/title|encumbrance|chain of title|marketable/i.test(c.text) ? [] : [{ excerpt: "(no title/encumbrance language found)", page: 1, confidence: 0.7 }]) },
  { id: "RE-FORCE-EXTENSION", category: "Agreement inconsistencies", level: "medium", title: "Long force-majeure extension of possession date",
    explanation: (h) => `Possession can be extended by ${h.vars?.g1} months under force majeure.`, impact: "Extended delay without remedy.", action: "Cap extensions at 6 months and require notice.",
    applies: (c) => REAL_ESTATE.includes(c.docType),
    run: (c) => scan(c, null, /(?:extend|extension)[^.]{0,120}?(\d{1,2})\s*\(?\w*\)?\s*months/i).filter((h) => Number(h.vars?.g1) > 6 && /force majeure|beyond/i.test(h.excerpt + (h.clause?.text ?? ""))).slice(0, 1) },
  { id: "RE-ESCALATION", category: "Unusual financial obligations", level: "medium", title: "High rent escalation",
    explanation: (h) => `Escalation of ${h.vars?.g1}% was detected, above the policy threshold.`, impact: "Rising occupancy cost.", action: "Negotiate a lower or CPI-linked escalation.",
    applies: (c) => ["lease_agreement", "lease_deed"].includes(c.docType),
    run: (c) => scan(c, null, /escalat[^.]{0,80}?(\d{1,2}(?:\.\d+)?)\s*%/i).filter((h) => Number(h.vars?.g1) > c.policy.thresholds.maxEscalationPct).slice(0, 1) },
  { id: "RE-LOCKIN", category: "Unusual financial obligations", level: "low", title: "Long lock-in period",
    explanation: (h) => `A lock-in of ${h.vars?.g1} months exceeds the policy threshold.`, impact: "Reduced flexibility.", action: "Seek a shorter lock-in or a break option.",
    applies: (c) => ["lease_agreement", "lease_deed"].includes(c.docType),
    run: (c) => scan(c, null, /lock-?in[^.]{0,60}?(\d{1,3})\s*\(?\w*\)?\s*months/i).filter((h) => Number(h.vars?.g1) > c.policy.thresholds.maxLockInMonths).slice(0, 1) },
  { id: "RE-PAYMENT-SUM", category: "Payment schedule conflicts", level: "high", title: "Payment schedule percentages do not total 100%",
    explanation: (h) => `Milestone percentages in the payment schedule add up to ${h.vars?.sum}%.`, impact: "Ambiguity over amounts due; possible overpayment or underpayment.", action: "Reconcile the schedule with the consideration stated in the agreement.",
    applies: (c) => REAL_ESTATE.includes(c.docType) || c.docType === "payment_schedule",
    run: (c) => {
      for (const cl of c.clauses) {
        if (!/payment|schedule|instal/i.test(cl.clauseType + cl.heading)) continue;
        const pcts = [...cl.text.matchAll(/(?:^|\n)[^\n%]{3,140}?(\d{1,3}(?:\.\d+)?)\s*%/g)].map((m) => Number(m[1]));
        if (pcts.length < 3) continue;
        const sum = Math.round(pcts.reduce((a, b) => a + b, 0) * 100) / 100;
        if (Math.abs(sum - 100) > 0.5) return [{ clause: cl, excerpt: cl.text.slice(0, 220).replace(/\s+/g, " "), page: cl.page, confidence: 0.8, vars: { sum } }];
      }
      return [];
    } },
  /* ---------------- finance / lending ---------------- */
  { id: "FIN-CROSS-DEFAULT", category: "Financial covenant exceptions", level: "medium", title: "Cross-default provision",
    explanation: () => "A default under other obligations can trigger default here.", impact: "Contagion of defaults.", action: "Map related facilities and monitor.",
    applies: (c) => LOAN.includes(c.docType), run: (c) => scan(c, null, /cross[- ]default/i).slice(0, 1) },
  { id: "FIN-MAC", category: "Financial covenant exceptions", level: "medium", title: "Material adverse change trigger",
    explanation: () => "A MAC clause may let the lender accelerate or withhold funding on a subjective test.", impact: "Funding/acceleration uncertainty.", action: "Seek objective MAC definition and a cure right.",
    applies: (c) => LOAN.includes(c.docType), run: (c) => scan(c, null, /material adverse (?:change|effect)/i).slice(0, 1) },
  { id: "FIN-PREPAY", category: "Unusual financial obligations", level: "medium", title: "Prepayment charges",
    explanation: (h) => `Prepayment charge${h.vars?.g1 ? ` of ${h.vars.g1}%` : ""} detected.`, impact: "Cost of early repayment.", action: "Check whether charges apply to refinancing.",
    applies: (c) => LOAN.includes(c.docType), run: (c) => scan(c, null, /(?:prepayment|pre-payment|foreclosure)\s+(?:charges?|penalty|premium|fee)[^.]{0,80}?(\d+(?:\.\d+)?)?\s*%/i).slice(0, 1) },
  { id: "FIN-PERSONAL-GUARANTEE", category: "Financial covenant exceptions", level: "high", title: "Personal guarantee",
    explanation: () => "A personal guarantee extends recourse to individuals.", impact: "Personal exposure for guarantors.", action: "Confirm guarantor consent and limits.",
    applies: (c) => LOAN.includes(c.docType), run: (c) => scan(c, null, /personal guarantee/i).slice(0, 1) },
  { id: "FIN-ON-DEMAND", category: "Financial covenant exceptions", level: "high", title: "Repayable on demand / lender recall right",
    explanation: () => "The lender may recall the facility on demand.", impact: "Liquidity risk.", action: "Seek committed tenor or notice period.",
    applies: (c) => LOAN.includes(c.docType), run: (c) => scan(c, null, /repayable on demand|recall (?:the )?(?:facility|loan)|at any time (?:call|demand) (?:repayment|the loan)/i).slice(0, 1) },
];

/** Severity of an absent required clause (absence of evidence, so confidence is modest). */
export const MISSING_LEVEL: Record<string, RiskLevel> = {
  liability: "high", termination: "high", confidentiality: "high", title: "high", possession: "high", default: "high",
  indemnity: "medium", payment: "medium", governing_law: "medium", dispute_resolution: "medium", jurisdiction: "medium", security: "medium", interest: "medium", financial_covenants: "medium", ip: "medium", warranties: "low", term: "medium", force_majeure: "low", notices: "low", assignment: "low", prepayment: "low",
};

export function missingClauseHits(c: RuleCtx): { clauseType: string; level: RiskLevel }[] {
  if (!c.pages.length) return [];
  const required = c.policy.requiredClauses[c.docType] ?? c.policy.requiredClauses.default ?? [];
  const out: { clauseType: string; level: RiskLevel }[] = [];
  for (const t of required) {
    // governing_law / dispute_resolution / signature handled by dedicated rules
    if (["governing_law", "dispute_resolution"].includes(t)) continue;
    const re: Record<string, RegExp> = { liability: /limitation of liability|limit(?:ed)? (?:its )?liability/i, termination: /terminat/i, confidentiality: /confidential/i, title: /title|encumbrance/i, indemnity: /indemn/i };
    const kind: Record<string, string> = { termination: "termination", confidentiality: "confidentiality", indemnity: "indemnification", liability: "liability_limitation", payment: "payment_terms", ip: "intellectual_property", warranties: "warranties", jurisdiction: "jurisdiction", renewal: "renewal", signatures: "signature" };
    if (kind[t] && entity(c, kind[t])) continue;
    if (!has(c, t, re[t])) out.push({ clauseType: t, level: MISSING_LEVEL[t] ?? "low" });
  }
  return out;
}
export { clauseLabel };
