import type { Industry } from "../documents/classify";
export type RiskLevel = "critical" | "high" | "medium" | "low" | "info";

export type PolicyRules = {
  requiredClauses: Record<string, string[]>;
  disabledRules: string[];
  levelOverrides: Record<string, RiskLevel>;
  thresholds: { maxPaymentDays: number; maxInterestPctPerYear: number; maxForfeitPct: number; maxEscalationPct: number; maxNoticeDays: number; maxLockInMonths: number };
};

const BASE_REQUIRED: Record<string, string[]> = {
  msa: ["term", "termination", "payment", "liability", "indemnity", "confidentiality", "ip", "warranties", "governing_law", "dispute_resolution"],
  nda: ["confidentiality", "term", "termination", "governing_law", "jurisdiction"],
  employment_agreement: ["termination", "confidentiality", "payment", "ip", "governing_law"],
  vendor_agreement: ["term", "termination", "payment", "liability", "warranties", "governing_law"],
  service_contract: ["term", "termination", "payment", "liability", "confidentiality", "governing_law"],
  partnership_agreement: ["term", "termination", "dispute_resolution", "governing_law"],
  shareholder_agreement: ["termination", "dispute_resolution", "governing_law", "assignment"],
  sale_purchase_agreement: ["payment", "possession", "title", "termination", "governing_law", "dispute_resolution"],
  builder_buyer_agreement: ["payment", "possession", "title", "termination", "force_majeure", "governing_law", "dispute_resolution"],
  lease_agreement: ["term", "payment", "termination", "governing_law", "notices"],
  development_agreement: ["term", "termination", "title", "dispute_resolution", "governing_law"],
  vendor_contractor_agreement: ["term", "payment", "termination", "liability", "warranties", "governing_law"],
  brokerage_agreement: ["payment", "term", "termination", "governing_law"],
  loan_agreement: ["interest", "default", "security", "prepayment", "financial_covenants", "governing_law"],
  credit_agreement: ["interest", "default", "security", "prepayment", "financial_covenants", "governing_law"],
  default: ["termination", "governing_law", "dispute_resolution"],
};

const baseThresholds = { maxPaymentDays: 60, maxInterestPctPerYear: 18, maxForfeitPct: 10, maxEscalationPct: 10, maxNoticeDays: 90, maxLockInMonths: 36 };

export const DEFAULT_POLICIES: { industry: Industry; name: string; rules: PolicyRules }[] = [
  { industry: "legal", name: "Legal - Standard Commercial Contract Policy", rules: { requiredClauses: BASE_REQUIRED, disabledRules: [], levelOverrides: {}, thresholds: baseThresholds } },
  { industry: "real_estate", name: "Real Estate - Transaction Review Policy", rules: { requiredClauses: BASE_REQUIRED, disabledRules: [], levelOverrides: {}, thresholds: { ...baseThresholds, maxLockInMonths: 36 } } },
  { industry: "finance", name: "Finance - Lending Document Policy", rules: { requiredClauses: BASE_REQUIRED, disabledRules: [], levelOverrides: {}, thresholds: { ...baseThresholds, maxInterestPctPerYear: 24 } } },
];
export const defaultPolicyFor = (i: Industry) => DEFAULT_POLICIES.find((p) => p.industry === i)!.rules;
