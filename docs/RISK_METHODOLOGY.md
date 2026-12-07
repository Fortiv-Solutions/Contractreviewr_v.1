# Risk methodology: fortiv-risk-v1

This document defines how risk is scored. It is a triage aid for reviewers. It is not a legal opinion, a credit decision, or a compliance certification.

## 1. Findings

Each finding comes from one of three sources:

- **Rules** (`src/lib/contracts/rules.ts`): 34 deterministic checks, each with an ID, a category, a default severity, a plain explanation, a business impact and a suggested action. Each matched finding stores the page number and an excerpt from the source text.
- **Missing required clauses** (`MISSING:<type>`): a policy expects a clause type and none was detected. Confidence is set at 0.65, because absence in extracted text is weaker evidence than presence.
- **Manual and cross-document** findings: entered by a person, or created from the agreement-intelligence checks. Manual findings carry confidence 1.0 and are attributed to their author in the audit log.

## 2. Score

For each open finding:

```
contribution = weight(level) × (0.5 + 0.5 × confidence)
weight: critical 40 · high 20 · medium 8 · low 3 · informational 0
```

Findings with status `accepted` or `resolved` contribute nothing. Document score is `min(100, round(sum))`.

## 3. Bands

| Score | Band |
|---|---|
| 70 to 100 | Critical |
| 45 to 69 | High |
| 20 to 44 | Medium |
| 1 to 19 | Low |
| 0 | Informational |

**Floor rule:** any open critical finding raises the band to at least High. Any open high finding raises it to at least Medium. The floor stops a single serious issue from being hidden by a low total.

## 4. Behaviour to know about

- A document with no findings is not thereby compliant. The rules only check what they test for.
- Scores change when reviewers resolve or accept findings. The history of each review is kept, so earlier scores remain visible.
- Policies can change thresholds (for example the maximum payment days) and disable or re-level individual rules. Changing a policy does not rescore existing documents until the review is run again.
- Confidence and the score are different things. Confidence describes how sure the rule is that the text matches. The score describes how much the matched issue matters if it is real.

## 5. Calibration status

The weights and bands are documented defaults chosen for this release. They have not been calibrated against labelled outcomes from real contracts. Before relying on the scores for portfolio decisions, a qualified team should review a labelled sample and adjust them. Record any change here with a new methodology version, for example `fortiv-risk-v2`.
