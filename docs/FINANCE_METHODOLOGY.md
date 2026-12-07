# Financial methodology

No language model calculates or changes any number in this product. Figures are extracted by deterministic parsing and calculated by tested code. A model may only explain results that the code has already produced.

## 1. Extraction

- **Statements** (balance sheet, profit & loss): line items are matched by label (`src/lib/finance/statements.ts`). The first numeric column is the current period and the second is the prior period. Brackets and a trailing `Dr` mark negatives. Units are read from headings such as "Rs. in lakhs".
- **Bank statements** (`src/lib/finance/bank.ts`): rows are read from PDF text or from CSV/Excel tables. A debit or credit is taken from explicit columns, from a `Dr`/`Cr` marker, or inferred by checking which direction makes the running balance agree.
- **Invoices**: total and invoice number are read from labelled text.
- Anything that cannot be read is counted as unparsed and reported. It is never guessed.

## 2. Ratios (`src/lib/finance/ratios.ts`)

| Ratio | Formula | Notes |
|---|---|---|
| Current ratio | Current assets / Current liabilities | |
| Quick ratio | (Current assets − Inventory) / Current liabilities | |
| Debt-to-equity | Total debt / Total equity | Falls back to total liabilities, stated as an assumption, when debt is not reported separately |
| Gross margin | (Revenue − COGS) / Revenue | |
| Net margin | Net income / Revenue | |
| Operating margin | Operating income / Revenue | |
| ROA | Net income / Total assets (period end) | Assumption stated: period-end, not average |
| ROE | Net income / Total equity (period end) | Assumption stated: period-end, not average |
| Interest coverage | Operating income / Interest expense | Operating income is used as a proxy for EBIT. Zero interest is "not applicable". |
| Working capital | Current assets − Current liabilities | |

**Insufficient data:** if any input is missing, the result is `insufficient_data` and the value is null. The UI shows "Insufficient data" and lists which input is missing.

**Healthy bands** are fixed, documented indicators, not credit criteria. Examples: current ratio 1.5 good / 1.0 watch; debt-to-equity 1.5 good / 2.5 watch (lower is better); interest coverage 3.0 good / 1.5 watch. They are shown with the formula and inputs so a reader can judge them.

## 3. Bank statement analysis (`analyzeBank`)

- **Reconciliation:** opening balance + total credits − total debits must equal the stated closing balance (within 1 paisa), and each running balance must agree with the previous row. Any mismatch is reported with the row number.
- **Duplicates:** same date, description and amounts. The later occurrence is flagged, not the first.
- **Recurring:** the same description and amount (within 2%) in at least three distinct months.
- **Unusual:** a debit more than 3× the median debit and with a robust z-score above 4; large round-number cash withdrawals; a negative balance. Each flag states its reason.
- **Categories:** keyword rules (salary, EMI, rent, taxes, and so on). Users can recategorise a transaction, and the change is audited.

## 4. Period comparison

Month-over-month, quarter-over-quarter and year-over-year changes are computed from monthly totals. Where the comparison period has no data, the change is shown as "n/a", not as zero. Percentage change is undefined when the base is zero, and the code returns null.

## 5. Covenants (`src/lib/finance/covenants.ts`, `evaluateCovenants`)

Covenant thresholds are extracted from loan and credit agreements ("not less than 1.25", "not more than 2.5"). Each covenant is evaluated against the latest computed ratio for the borrower:

- `pass` when the value satisfies the threshold
- `breach` when it does not
- `warning` when it passes but is within 10% of the threshold
- `unknown` when the required input is not in the statements

A covenant that needs a figure never reported in the statements, such as debt service coverage (DSCR), stays `unknown` and says what is missing.

## 6. Limits

- Parsing has been tested on synthetic statements produced by this codebase, and on the layouts those generators produce. Real bank exports vary by bank, and each new layout should be tested before it is trusted.
- Averages use period-end balances, not averages across the period.
- Credit decisions are recorded by an authorised person with a rationale. The system prepares the credit memorandum but never decides.
