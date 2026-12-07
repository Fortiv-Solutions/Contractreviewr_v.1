import type { RiskLevel } from "./policies";

/**
 * Risk scoring methodology "fortiv-risk-v1" (documented in docs/RISK_METHODOLOGY.md).
 *
 *  1. Each open finding contributes   weight(level) x (0.5 + 0.5 x confidence)
 *       critical 40 | high 20 | medium 8 | low 3 | informational 0
 *  2. Findings whose status is `accepted` or `resolved` no longer contribute.
 *  3. Document score = min(100, round(sum of contributions)).
 *  4. Band: >=70 critical | >=45 high | >=20 medium | >=1 low | 0 informational.
 *  5. Floor rule: one or more open critical findings force the band to at least `high`,
 *     and one or more open high findings force at least `medium`.
 * The score is a triage aid. It is not a legal opinion and does not replace human review.
 */
export const METHODOLOGY_ID = "fortiv-risk-v1";
export const LEVEL_WEIGHT: Record<RiskLevel, number> = { critical: 40, high: 20, medium: 8, low: 3, info: 0 };
export const LEVEL_ORDER: RiskLevel[] = ["critical", "high", "medium", "low", "info"];
export const LEVEL_LABEL: Record<RiskLevel, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low", info: "Informational" };
const INACTIVE = new Set(["accepted", "resolved"]);

export type ScorableFinding = { level: RiskLevel; confidence: number; status?: string };

export function bandForScore(score: number): RiskLevel {
  if (score >= 70) return "critical";
  if (score >= 45) return "high";
  if (score >= 20) return "medium";
  if (score >= 1) return "low";
  return "info";
}

export function scoreFindings(findings: ScorableFinding[]): { score: number; level: RiskLevel; counts: Record<RiskLevel, number> } {
  const counts: Record<RiskLevel, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  let raw = 0;
  for (const f of findings) {
    if (f.status && INACTIVE.has(f.status)) continue;
    counts[f.level]++;
    const c = Math.min(1, Math.max(0, f.confidence));
    raw += LEVEL_WEIGHT[f.level] * (0.5 + 0.5 * c);
  }
  const score = Math.min(100, Math.round(raw));
  let level = bandForScore(score);
  const rank = (l: RiskLevel) => LEVEL_ORDER.indexOf(l);
  if (counts.critical > 0 && rank(level) > rank("high")) level = "high";
  if (counts.high > 0 && rank(level) > rank("medium")) level = "medium";
  return { score, level, counts };
}
