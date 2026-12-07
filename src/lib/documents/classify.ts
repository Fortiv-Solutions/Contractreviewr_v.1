export type Industry = "real_estate" | "legal" | "finance";
export type DocTypeDef = { id: string; label: string; industries: Industry[]; category: "contract" | "financial" | "property" | "legal" | "kyc" | "other"; keywords: [string, number][]; titleHints?: string[] };

const k = (...a: [string, number][]) => a;

export const DOC_TYPES: DocTypeDef[] = [
  // ---- real estate
  { id: "sale_purchase_agreement", label: "Sale and Purchase Agreement", industries: ["real_estate"], category: "contract", titleHints: ["agreement for sale", "sale and purchase", "sale agreement"], keywords: k(["agreement for sale", 6], ["sale consideration", 4], ["purchaser", 1], ["vendor", 1], ["the property", 1], ["possession", 1], ["sale price", 3]) },
  { id: "builder_buyer_agreement", label: "Builder-Buyer Agreement", industries: ["real_estate"], category: "contract", titleHints: ["builder buyer", "builder-buyer", "buyer's agreement"], keywords: k(["builder", 3], ["allottee", 4], ["promoter", 3], ["rera", 4], ["carpet area", 3], ["super built-up", 3], ["delay in possession", 4], ["payment plan", 3], ["flat", 1], ["unit no", 2]) },
  { id: "lease_agreement", label: "Lease / Rental Agreement", industries: ["real_estate", "legal"], category: "contract", titleHints: ["lease agreement", "rental agreement", "leave and license", "tenancy agreement"], keywords: k(["lessor", 3], ["lessee", 3], ["landlord", 3], ["tenant", 2], ["monthly rent", 4], ["security deposit", 3], ["lock-in", 3], ["demised premises", 4], ["rent escalation", 3]) },
  { id: "lease_deed", label: "Lease Deed", industries: ["real_estate"], category: "property", titleHints: ["lease deed"], keywords: k(["lease deed", 8], ["demise", 3], ["lessor", 2], ["lessee", 2], ["registered", 1], ["sub-registrar", 3]) },
  { id: "sale_deed", label: "Sale Deed", industries: ["real_estate"], category: "property", titleHints: ["sale deed", "deed of sale", "conveyance deed"], keywords: k(["sale deed", 8], ["conveyance", 3], ["hereby sells", 4], ["absolute owner", 3], ["free from all encumbrances", 4], ["sub-registrar", 3], ["title", 1]) },
  { id: "title_document", label: "Title Document", industries: ["real_estate"], category: "property", titleHints: ["title deed", "title report", "title certificate", "title search"], keywords: k(["chain of title", 6], ["title report", 6], ["title certificate", 6], ["encumbrance certificate", 5], ["mutation", 3], ["khata", 3], ["survey no", 3], ["title search", 5]) },
  { id: "ownership_document", label: "Property Ownership Document", industries: ["real_estate"], category: "property", titleHints: ["ownership", "7/12", "property card", "record of rights"], keywords: k(["record of rights", 5], ["property card", 5], ["ownership record", 5], ["owner of the property", 3], ["7/12", 4], ["khasra", 3]) },
  { id: "development_agreement", label: "Development Agreement", industries: ["real_estate"], category: "contract", titleHints: ["development agreement"], keywords: k(["development agreement", 8], ["developer", 2], ["landowner", 4], ["revenue share", 3], ["area sharing", 4], ["fsi", 3], ["development rights", 4]) },
  { id: "joint_venture_agreement", label: "Joint Venture Agreement", industries: ["real_estate", "legal"], category: "contract", titleHints: ["joint venture"], keywords: k(["joint venture", 8], ["jv", 2], ["profit sharing", 3], ["contribution", 1], ["jv company", 4], ["capital contribution", 3]) },
  { id: "land_acquisition", label: "Land Acquisition Document", industries: ["real_estate"], category: "property", titleHints: ["land acquisition"], keywords: k(["land acquisition", 8], ["acquiring body", 4], ["compensation award", 4], ["rehabilitation", 3], ["notification under section", 3]) },
  { id: "payment_schedule", label: "Payment Schedule", industries: ["real_estate"], category: "property", titleHints: ["payment schedule", "payment plan", "demand schedule"], keywords: k(["payment schedule", 8], ["milestone", 2], ["on completion of", 2], ["installment", 2], ["% of total", 3], ["demand letter", 2]) },
  { id: "property_financials", label: "Property Financial Statement", industries: ["real_estate"], category: "financial", titleHints: ["property financial", "rent roll", "operating statement"], keywords: k(["rent roll", 6], ["net operating income", 6], ["noi", 3], ["occupancy", 2], ["cam charges", 3], ["property operating", 4]) },
  { id: "property_tax", label: "Property Tax Document", industries: ["real_estate"], category: "property", titleHints: ["property tax"], keywords: k(["property tax", 8], ["assessment year", 2], ["municipal", 2], ["tax receipt", 3], ["ratable value", 4]) },
  { id: "vendor_contractor_agreement", label: "Vendor / Contractor Agreement", industries: ["real_estate", "legal"], category: "contract", titleHints: ["contractor agreement", "vendor agreement", "work order"], keywords: k(["contractor", 3], ["scope of work", 3], ["retention money", 4], ["defect liability", 4], ["works", 1], ["practical completion", 3], ["vendor", 2]) },
  { id: "brokerage_agreement", label: "Brokerage Agreement", industries: ["real_estate"], category: "contract", titleHints: ["brokerage", "broker agreement", "mandate"], keywords: k(["brokerage", 5], ["broker", 3], ["commission", 3], ["exclusive mandate", 4], ["introduce", 1]) },
  // ---- legal
  { id: "msa", label: "Master Service Agreement", industries: ["legal", "finance", "real_estate"], category: "contract", titleHints: ["master service", "master services", "master agreement"], keywords: k(["master services agreement", 8], ["master service agreement", 8], ["statement of work", 4], ["service levels", 3], ["services", 1], ["work order", 2]) },
  { id: "nda", label: "Non-Disclosure Agreement", industries: ["legal", "finance", "real_estate"], category: "contract", titleHints: ["non-disclosure", "nondisclosure", "confidentiality agreement", "nda"], keywords: k(["non-disclosure", 7], ["confidential information", 4], ["disclosing party", 4], ["receiving party", 4], ["residuals", 2]) },
  { id: "employment_agreement", label: "Employment Agreement", industries: ["legal"], category: "contract", titleHints: ["employment agreement", "offer of employment", "appointment letter"], keywords: k(["employee", 2], ["employer", 2], ["probation", 3], ["remuneration", 2], ["notice period", 2], ["non-solicitation", 2], ["employment", 2]) },
  { id: "vendor_agreement", label: "Vendor Agreement", industries: ["legal", "finance"], category: "contract", titleHints: ["vendor agreement", "supplier agreement", "supply agreement"], keywords: k(["supplier", 3], ["vendor", 2], ["purchase order", 2], ["deliverables", 2], ["goods", 1], ["warranty period", 2]) },
  { id: "partnership_agreement", label: "Partnership Agreement", industries: ["legal"], category: "contract", titleHints: ["partnership deed", "partnership agreement"], keywords: k(["partnership", 3], ["partners", 3], ["profit sharing ratio", 5], ["capital contribution", 2], ["retirement of a partner", 4], ["firm", 1]) },
  { id: "shareholder_agreement", label: "Shareholder Agreement", industries: ["legal", "finance"], category: "contract", titleHints: ["shareholder", "shareholders' agreement", "investment agreement"], keywords: k(["shareholders", 3], ["drag-along", 5], ["tag-along", 5], ["right of first refusal", 3], ["board of directors", 2], ["reserved matters", 4], ["anti-dilution", 4]) },
  { id: "service_contract", label: "Service Contract", industries: ["legal"], category: "contract", titleHints: ["service agreement", "services agreement", "consulting agreement"], keywords: k(["service provider", 3], ["services", 1], ["fees", 1], ["deliverables", 2], ["consultant", 2], ["scope of services", 3]) },
  { id: "commercial_agreement", label: "Commercial Agreement", industries: ["legal"], category: "contract", titleHints: ["commercial agreement", "distribution agreement", "reseller"], keywords: k(["distributor", 3], ["reseller", 3], ["territory", 2], ["exclusivity", 2], ["minimum purchase", 3]) },
  { id: "litigation_document", label: "Litigation Document", industries: ["legal"], category: "legal", titleHints: ["plaint", "written statement", "petition", "affidavit"], keywords: k(["plaintiff", 3], ["defendant", 3], ["petitioner", 3], ["respondent", 2], ["prayer", 3], ["cause of action", 4], ["affidavit", 3]) },
  { id: "legal_notice", label: "Legal Notice", industries: ["legal"], category: "legal", titleHints: ["legal notice", "notice under"], keywords: k(["legal notice", 8], ["under instructions from my client", 6], ["failing which", 3], ["without prejudice", 2], ["demand notice", 4]) },
  { id: "court_order", label: "Court Order", industries: ["legal"], category: "legal", titleHints: ["order", "judgment", "judgement"], keywords: k(["it is ordered", 4], ["hon'ble", 3], ["court", 1], ["judgment", 3], ["decree", 3], ["listed for hearing", 3], ["coram", 4]) },
  { id: "regulatory_document", label: "Regulatory Document", industries: ["legal", "finance"], category: "legal", titleHints: ["circular", "regulation", "guidelines", "notification"], keywords: k(["circular", 3], ["regulator", 2], ["compliance", 1], ["pursuant to section", 2], ["master direction", 5], ["notification", 2]) },
  { id: "deed", label: "Deed", industries: ["legal"], category: "legal", titleHints: ["deed of", "deed"], keywords: k(["this deed", 5], ["deed of", 3], ["executed", 1], ["witnesseth", 3]) },
  { id: "amendment", label: "Amendment", industries: ["legal", "finance", "real_estate"], category: "contract", titleHints: ["amendment", "addendum", "variation"], keywords: k(["amendment no", 6], ["hereby amended", 5], ["this amendment", 5], ["addendum", 4], ["supplemental agreement", 4], ["original agreement", 3]) },
  { id: "memorandum", label: "Memorandum", industries: ["legal"], category: "contract", titleHints: ["memorandum of understanding", "mou", "memorandum"], keywords: k(["memorandum of understanding", 8], ["mou", 3], ["non-binding", 3], ["intent", 1]) },
  { id: "power_of_attorney", label: "Power of Attorney", industries: ["legal", "real_estate"], category: "legal", titleHints: ["power of attorney"], keywords: k(["power of attorney", 8], ["attorney-in-fact", 4], ["constituent", 3], ["hereby appoint", 3], ["irrevocable", 1]) },
  // ---- finance
  { id: "bank_statement", label: "Bank Statement", industries: ["finance"], category: "financial", titleHints: ["bank statement", "statement of account"], keywords: k(["statement of account", 6], ["opening balance", 4], ["closing balance", 4], ["withdrawal", 2], ["deposit", 1], ["ifsc", 3], ["narration", 3], ["value date", 3], ["debit", 1], ["credit", 1]) },
  { id: "balance_sheet", label: "Balance Sheet", industries: ["finance", "real_estate"], category: "financial", titleHints: ["balance sheet"], keywords: k(["balance sheet", 7], ["total assets", 4], ["total liabilities", 4], ["current assets", 4], ["current liabilities", 4], ["shareholders' equity", 3], ["share capital", 2]) },
  { id: "profit_loss", label: "Profit & Loss Statement", industries: ["finance", "real_estate"], category: "financial", titleHints: ["profit and loss", "profit & loss", "income statement", "p&l"], keywords: k(["profit and loss", 6], ["profit & loss", 6], ["revenue from operations", 4], ["cost of goods sold", 3], ["gross profit", 3], ["net profit", 3], ["ebitda", 3], ["operating profit", 3]) },
  { id: "cash_flow", label: "Cash Flow Statement", industries: ["finance"], category: "financial", titleHints: ["cash flow"], keywords: k(["cash flow statement", 8], ["operating activities", 4], ["investing activities", 4], ["financing activities", 4], ["net increase in cash", 4]) },
  { id: "annual_report", label: "Annual Report", industries: ["finance"], category: "financial", titleHints: ["annual report"], keywords: k(["annual report", 6], ["directors' report", 5], ["management discussion", 5], ["corporate governance", 3], ["auditor's report", 3]) },
  { id: "tax_return", label: "Tax Return", industries: ["finance"], category: "financial", titleHints: ["income tax return", "itr", "tax return"], keywords: k(["income tax return", 7], ["itr-", 4], ["assessment year", 3], ["total income", 3], ["tax payable", 3], ["acknowledgement number", 3]) },
  { id: "gst_document", label: "GST Document", industries: ["finance"], category: "financial", titleHints: ["gstr", "gst"], keywords: k(["gstin", 5], ["gstr-", 5], ["igst", 3], ["cgst", 3], ["sgst", 3], ["input tax credit", 4], ["taxable value", 3]) },
  { id: "loan_agreement", label: "Loan Agreement", industries: ["finance", "real_estate"], category: "contract", titleHints: ["loan agreement", "term loan", "facility agreement"], keywords: k(["loan agreement", 7], ["borrower", 3], ["lender", 3], ["principal amount", 3], ["rate of interest", 3], ["repayment", 2], ["events of default", 3], ["emi", 2], ["sanction", 2]) },
  { id: "credit_agreement", label: "Credit Agreement", industries: ["finance"], category: "contract", titleHints: ["credit agreement", "credit facility"], keywords: k(["credit agreement", 8], ["credit facility", 4], ["revolving", 3], ["drawdown", 3], ["financial covenants", 4], ["facility agent", 4], ["commitment fee", 3]) },
  { id: "financial_covenants", label: "Financial Covenants Document", industries: ["finance"], category: "financial", titleHints: ["covenant compliance", "financial covenants"], keywords: k(["financial covenants", 8], ["covenant compliance", 6], ["debt service coverage", 4], ["leverage ratio", 3], ["tangible net worth", 4]) },
  { id: "invoice", label: "Invoice", industries: ["finance"], category: "financial", titleHints: ["tax invoice", "invoice"], keywords: k(["invoice no", 6], ["invoice number", 6], ["bill to", 3], ["amount due", 3], ["tax invoice", 5], ["hsn", 2], ["invoice date", 4]) },
  { id: "purchase_order", label: "Purchase Order", industries: ["finance"], category: "financial", titleHints: ["purchase order"], keywords: k(["purchase order", 7], ["po number", 5], ["ship to", 3], ["delivery date", 2], ["unit price", 2], ["quantity", 1]) },
  { id: "payment_record", label: "Payment Record", industries: ["finance"], category: "financial", titleHints: ["payment receipt", "payment advice", "remittance"], keywords: k(["payment advice", 6], ["remittance", 4], ["utr", 4], ["payment receipt", 6], ["transaction reference", 3]) },
  { id: "kyc_document", label: "KYC Document", industries: ["finance", "real_estate"], category: "kyc", titleHints: ["kyc", "know your customer"], keywords: k(["know your customer", 6], ["kyc", 4], ["pan", 2], ["aadhaar", 4], ["proof of address", 4], ["passport", 2], ["date of birth", 2]) },
  { id: "financial_projection", label: "Financial Projections", industries: ["finance"], category: "financial", titleHints: ["projection", "forecast", "business plan"], keywords: k(["projected", 3], ["projections", 4], ["forecast", 3], ["fy2", 1], ["budget", 2], ["assumptions", 2]) },
  { id: "audit_report", label: "Audit Report", industries: ["finance"], category: "financial", titleHints: ["audit report", "auditor's report"], keywords: k(["independent auditor", 6], ["audit report", 6], ["basis for opinion", 5], ["true and fair view", 5], ["key audit matters", 5]) },
  { id: "investment_document", label: "Investment Document", industries: ["finance"], category: "contract", titleHints: ["term sheet", "subscription agreement", "investment"], keywords: k(["term sheet", 6], ["subscription", 3], ["pre-money", 4], ["valuation", 2], ["liquidation preference", 5], ["investor", 2]) },
];

export const DOC_TYPE_BY_ID = new Map(DOC_TYPES.map((d) => [d.id, d]));
export const docTypeLabel = (id?: string | null) => (id && DOC_TYPE_BY_ID.get(id)?.label) || "Unclassified";
export const docTypesFor = (i: Industry) => DOC_TYPES.filter((d) => d.industries.includes(i));
export const isContractType = (id?: string | null) => DOC_TYPE_BY_ID.get(id ?? "")?.category === "contract" || ["deed", "lease_deed", "sale_deed", "power_of_attorney"].includes(id ?? "");
export const isFinancialStatementType = (id?: string | null) => ["bank_statement", "balance_sheet", "profit_loss", "cash_flow", "annual_report", "income_statement", "financial_projection", "financial_covenants"].includes(id ?? "");

export type Classification = { type: string; label: string; confidence: number; alternatives: { type: string; score: number }[]; method: "rules" };

function countOccurrences(hay: string, needle: string, cap = 3) {
  let n = 0, i = 0;
  while (n < cap && (i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length; }
  return n;
}

/** Keyword/title scoring classifier (deterministic). An LLM classifier can refine via ai/tasks. */
export function classifyDocument(fileName: string, text: string, industry?: Industry): Classification {
  const head = text.slice(0, 200).toLowerCase(); // title area only: transaction rows must not trigger title hints
  const body = text.slice(0, 40000).toLowerCase();
  const name = fileName.toLowerCase().replace(/[_\-.]+/g, " ");
  // ledger structure: many rows that start with a date and carry amounts, plus debit/credit/balance vocabulary
  const dateRows = (text.match(/^\W{0,3}(?:\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4}|\d{4}-\d{2}-\d{2})\b.*\d{3,}/gm) ?? []).length;
  const ledger = dateRows >= 8 && /debit|withdraw/.test(body) && /credit|deposit/.test(body) && /balance/.test(body);
  const scores: { type: string; score: number }[] = [];
  for (const d of DOC_TYPES) {
    let s = d.id === "bank_statement" && ledger ? 60 : 0;
    for (const [kw, w] of d.keywords) s += w * countOccurrences(body, kw);
    for (const h of d.titleHints ?? []) { if (head.includes(h)) s += 10; if (name.includes(h)) s += 6; }
    if (industry && d.industries.includes(industry)) s *= 1.15;
    if (s > 0) scores.push({ type: d.id, score: s });
  }
  scores.sort((a, b) => b.score - a.score);
  const top = scores[0];
  if (!top || top.score < 6) return { type: "other", label: "Unclassified", confidence: 0.2, alternatives: scores.slice(0, 3), method: "rules" };
  const second = scores[1]?.score ?? 0;
  const confidence = Math.min(0.97, Math.max(0.3, (top.score - second * 0.6) / (top.score + 8)));
  return { type: top.type, label: docTypeLabel(top.type), confidence: Number(confidence.toFixed(2)), alternatives: scores.slice(1, 4), method: "rules" };
}
