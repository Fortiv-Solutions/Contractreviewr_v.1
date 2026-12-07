import { and, eq } from "drizzle-orm";
import { getDb, schema } from "../db";
import { registerUser, createOrganization } from "../services/auth";
import { uploadDocument } from "../services/documents";
import { drain } from "../jobs/queue";
import { buildPdf, textToBlocks, type PdfBlock } from "../pdfgen";
import { amendmentText, cityName, companyName, leaseText, loanAgreementText, msaText, ndaText, paymentScheduleText, personName, saleAgreementText, SYNTH_FOOTER, titleReportText, vendorName } from "./texts";
import { synthBalanceSheet, synthBankStatement, synthInvoice, synthProfitLoss } from "./finance";
import { createSession, authFromToken } from "../auth/session";
import { evaluateCovenants, autoReconcile } from "../services/finance";
import { addDays, today } from "../dates";
import { hashPassword } from "../auth/password";
import type { Ctx } from "../auth/session";

export const DEMO = { email: "demo@fortiv.example", password: "DemoPassw0rd!", orgName: "Fortiv Demo Organization (synthetic data)" };
const TEAM = [
  { name: "Priya Nair", email: "reviewer@fortiv.example", role: "reviewer" }, { name: "Arjun Mehta", email: "approver@fortiv.example", role: "approver" },
  { name: "Sana Qureshi", email: "analyst@fortiv.example", role: "analyst" }, { name: "Vikram Rao", email: "readonly@fortiv.example", role: "read_only" },
  { name: "Meera Joshi", email: "legaladmin@fortiv.example", role: "legal_admin" }, { name: "Dev Kapoor", email: "financeadmin@fortiv.example", role: "finance_admin" },
] as const;

const pdf = (text: string, mono = false) => buildPdf(textToBlocks(text), { footer: SYNTH_FOOTER, mono });
const txtPdf = (title: string, paras: string[]) => buildPdf([{ type: "title", text: title } as PdfBlock, ...paras.flatMap((p) => [{ type: "p", text: p } as PdfBlock, { type: "gap" } as PdfBlock])], { footer: SYNTH_FOOTER });

export async function demoExists() { const db = await getDb(); const [o] = await db.select({ id: schema.organizations.id }).from(schema.organizations).where(eq(schema.organizations.isDemo, true)).limit(1); return !!o; }

export async function seedDemo(log: (m: string) => void = () => {}) {
  const db = await getDb();
  if (await demoExists()) { log("Demo organization already exists; skipping."); return null; }
  const t0 = Date.now();
  const owner = await registerUser({ name: "Demo Owner", email: DEMO.email, password: DEMO.password });
  const { org, workspaces } = await createOrganization(owner.id, { name: DEMO.orgName, industry: "legal", extraIndustries: ["real_estate", "finance"] }, { isDemo: true });
  const ws = Object.fromEntries(workspaces.map((w) => [w.industry, w.id])) as Record<"legal" | "real_estate" | "finance", string>;
  await db.update(schema.workspaces).set({ name: "Legal Demo" }).where(eq(schema.workspaces.id, ws.legal));
  await db.update(schema.workspaces).set({ name: "Real Estate Demo" }).where(eq(schema.workspaces.id, ws.real_estate));
  await db.update(schema.workspaces).set({ name: "Finance Demo" }).where(eq(schema.workspaces.id, ws.finance));
  const users: Record<string, string> = { owner: owner.id };
  for (const t of TEAM) { const u = await registerUser({ name: t.name, email: t.email, password: DEMO.password }); await db.insert(schema.memberships).values({ orgId: org.id, userId: u.id, role: t.role }); users[t.role] = u.id; }
  const mk = (workspaceId: string, ownerId = owner.id) => ({ orgId: org.id, userId: ownerId, name: "Demo Owner", workspaceId }) as Pick<Ctx, "orgId" | "userId" | "name" | "workspaceId">;
  const reviewers = [users.reviewer, users.legal_admin, users.analyst, users.finance_admin];
  const insertParties = async (workspaceId: string, kind: string, names: string[]) => (await db.insert(schema.parties).values(names.map((name, i) => ({ orgId: org.id, workspaceId, kind, name, email: `${name.toLowerCase().replace(/[^a-z]+/g, ".").replace(/\.+$/, "")}@example.test`, meta: { synthetic: true }, isDemo: true, notes: i === 0 ? "Synthetic demo record." : null })) ).returning());

  /* ---------- workflows first so they fire on the seeded uploads ---------- */
  const wfs = [
    { name: "High-risk contract intake", trig: "risk.high_found", nodes: [{ id: "n1", type: "trigger", label: "High-risk document identified", config: { event: "risk.high_found" } }, { id: "n2", type: "action", label: "Create review task", config: { action: "create_task", title: "Urgent review: {{documentId}}", priority: "high", assignee: "role:reviewer", dueDays: 2 } }, { id: "n3", type: "notification", label: "Notify owner", config: { to: "role:owner", title: "High-risk document needs review", body: "Document {{documentId}} scored {{riskLevel}}" } }, { id: "n4", type: "end", label: "End", config: {} }], edges: [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }, { from: "n3", to: "n4" }] },
    { name: "Contract expiry reminder", trig: "contract.expiring", nodes: [{ id: "n1", type: "trigger", label: "Contract approaching expiry", config: { event: "contract.expiring" } }, { id: "n2", type: "action", label: "Create renewal task", config: { action: "create_task", title: "Decide renewal or exit: {{name}} (expires {{expiryDate}})", assignee: "role:legal_admin", dueDays: 14 } }, { id: "n3", type: "end", label: "End", config: {} }], edges: [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }] },
    { name: "Critical documents need approval", trig: "review.completed", nodes: [{ id: "n1", type: "trigger", label: "Contract review completed", config: { event: "review.completed" } }, { id: "n2", type: "condition", label: "Risk is critical", config: { field: "riskLevel", op: "eq", value: "critical" } }, { id: "n3", type: "approval", label: "Partner approval", config: { title: "Approve critical-risk document {{documentId}}", kind: "contract", levels: ["approver"] } }, { id: "n4", type: "end", label: "End", config: {} }, { id: "n5", type: "end", label: "End (not critical)", config: {} }], edges: [{ from: "n1", to: "n2" }, { from: "n2", to: "n3", label: "true" }, { from: "n2", to: "n5", label: "false" }, { from: "n3", to: "n4" }] },
  ];
  for (const w of wfs) await db.insert(schema.workflows).values({ orgId: org.id, name: w.name, triggerType: w.trig, status: "active", graph: { nodes: w.nodes, edges: w.edges }, createdBy: owner.id, isDemo: true, description: "Demo workflow (synthetic)." });

  /* ---------- LEGAL ---------- */
  log("Seeding Legal workspace...");
  const clients = await insertParties(ws.legal, "client", ["Aster Logistics Pvt. Ltd.", "Brightwell Technologies Pvt. Ltd.", "Cobalt Retail Ltd.", "Deltaline Foods Pvt. Ltd.", "Evergreen Infra Ltd."]);
  const matterTypes = ["Vendor onboarding", "Master services renewal", "Confidentiality & partnerships", "Technology licensing", "Commercial dispute review", "Supply chain contracting", "Employment restructuring", "Data processing review", "Regulatory filing support", "Joint venture structuring"];
  const matters = await db.insert(schema.matters).values(matterTypes.map((t, i) => ({ orgId: org.id, workspaceId: ws.legal, clientId: clients[i % 5].id, title: `${clients[i % 5].name.split(" ")[0]} - ${t}`, matterType: t, status: i === 9 ? "closed" : "open", leadId: reviewers[i % 4], openedOn: addDays(today(), -30 - i * 11), isDemo: true }))).returning();
  const legalDocs: { name: string; text: string; matter: number; type?: string }[] = [];
  const soon = (m: number, d: number): [number, number, number] => { const e = new Date(addDays(today(), d) + "T00:00:00Z"); e.setUTCMonth(e.getUTCMonth() - m); const x = new Date(e); x.setUTCDate(x.getUTCDate() + 1); return [x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate()]; };
  const msaVariants: [string, Parameters<typeof msaText>[1]][] = [
    ["Master Services Agreement - Aster (uncapped)", { unlimited: true, broadIndemnity: true, unilateralTermination: true, autoRenew: true, payDays: 90, eff: soon(24, 21), months: 24 }],
    ["Master Services Agreement - Brightwell", { payDays: 30, eff: soon(24, 38), months: 24 }], ["Master Services Agreement - Cobalt (no liability clause)", { noLiability: true, payDays: 60, eff: soon(12, 52), months: 12 }],
    ["Master Services Agreement - Deltaline", { broadIndemnity: true, perpetualConfidentiality: true, eff: [2025, 6, 10], months: 36 }], ["Master Services Agreement - Evergreen (no governing law)", { govLaw: false, unilateralTermination: true, eff: [2025, 8, 1], months: 24 }],
    ["Vendor Services Agreement - Aster Facilities", { payDays: 45, autoRenew: true, eff: [2025, 2, 3], months: 24 }], ["Services Agreement - Brightwell Analytics", { unlimited: true, eff: [2025, 9, 15], months: 18 }], ["Master Services Agreement - Cobalt Retail v2", { payDays: 30, eff: [2025, 10, 5], months: 24 }],
  ];
  msaVariants.forEach(([name, o], i) => legalDocs.push({ name, text: msaText(i, o), matter: i % 9 }));
  for (let i = 0; i < 5; i++) legalDocs.push({ name: `Mutual NDA - ${companyName(i + 2).split(" ")[0]}`, text: ndaText(i, { perpetual: i % 2 === 0, noGovLaw: i === 3 }), matter: (i + 2) % 9 });
  legalDocs.push({ name: "Amendment No. 1 - Aster MSA", text: amendmentText(0, 3100000), matter: 0 }, { name: "Amendment No. 1 - Brightwell MSA", text: amendmentText(1, 4200000), matter: 1 });
  for (const [i, d] of legalDocs.entries()) await uploadDocument(mk(ws.legal, reviewers[i % 4]), { name: `${d.name}.pdf`, data: await pdf(d.text), workspaceId: ws.legal, matterId: matters[d.matter].id, partyId: matters[d.matter].clientId, tags: ["synthetic", "demo"], isDemo: true, ownerId: reviewers[i % 4] });
  await db.insert(schema.clauseLibrary).values([
    { orgId: org.id, industry: "legal", clauseType: "liability", title: "Mutual limitation of liability", text: "Each party's aggregate liability arising out of or in connection with this Agreement shall not exceed the fees paid or payable in the twelve (12) months preceding the claim. Neither party shall be liable for indirect or consequential damages." },
    { orgId: org.id, industry: "legal", clauseType: "indemnity", title: "Mutual third-party indemnity", text: "Each party shall indemnify the other against third-party claims arising from its breach of this Agreement or its negligence, subject to prompt notice, sole control of the defence and reasonable cooperation." },
    { orgId: org.id, industry: "legal", clauseType: "termination", title: "Mutual termination", text: "Either party may terminate this Agreement for material breach on thirty (30) days' written notice if the breach remains uncured, or for convenience on sixty (60) days' written notice." },
    { orgId: org.id, industry: "legal", clauseType: "confidentiality", title: "Confidentiality with fixed survival", text: "Each party shall not disclose the other's Confidential Information to any third party. These obligations survive for three (3) years after termination, save that trade secrets remain protected for as long as they qualify as such." },
    { orgId: org.id, industry: "legal", clauseType: "governing_law", title: "Governing law and courts", text: "This Agreement shall be governed by the laws of India. The courts at Mumbai shall have exclusive jurisdiction over any dispute arising out of this Agreement." },
    { orgId: org.id, industry: "legal", clauseType: "renewal", title: "Renewal by written agreement", text: "This Agreement shall renew only by written agreement of both parties signed at least thirty (30) days before the end of the then-current term." },
  ]);

  /* ---------- REAL ESTATE ---------- */
  log("Seeding Real Estate workspace...");
  const devs = await insertParties(ws.real_estate, "developer", ["Evergreen Infra Ltd.", "Granite Capital Advisors LLP", "Helios Energy Ltd.", "Meridian Hospitality Ltd.", "Orion Packaging Pvt. Ltd."]);
  const buyers = await insertParties(ws.real_estate, "buyer", Array.from({ length: 10 }, (_, i) => personName(i)));
  const props = await db.insert(schema.properties).values(Array.from({ length: 10 }, (_, i) => ({ orgId: org.id, workspaceId: ws.real_estate, name: `${devs[i % 5].name.split(" ")[0]} Heights - Unit ${100 + i}`, address: `Tower ${String.fromCharCode(65 + (i % 3))}, Sector ${10 + i}, ${cityName(i)}`, city: cityName(i), propertyType: i % 4 === 3 ? "Commercial" : "Residential", areaSqft: 900 + i * 40, developerId: devs[i % 5].id, status: "active", valueInr: String(6500000 + i * 450000), isDemo: true }))).returning();
  const reUp = async (i: number, name: string, text: string, p: number, docType?: string) => uploadDocument(mk(ws.real_estate, reviewers[i % 4]), { name: `${name}.pdf`, data: await pdf(text), workspaceId: ws.real_estate, propertyId: props[p].id, partyId: buyers[p].id, docType, tags: ["synthetic", "demo"], isDemo: true, ownerId: reviewers[i % 4] });
  let k = 0;
  const saleVariants: SaleVar[] = [{ forfeitPct: 20, noDelayRemedy: true, badSchedule: true }, { noTitle: true }, {}, { forfeitPct: 15 }, { noDelayRemedy: true }, {}, { badSchedule: true }, {}, { forfeitPct: 12, noTitle: true }, {}];
  type SaleVar = Parameters<typeof saleAgreementText>[1];
  for (let p = 0; p < 10; p++) await reUp(k++, `Agreement for Sale - ${props[p].name}`, saleAgreementText(p, saleVariants[p]), p);
  await reUp(k++, "Agreement for Sale - Unit 100 (revised draft)", saleAgreementText(0, { price: 7100000, forfeitPct: 10 }), 0); // conflicting value vs the first agreement
  await reUp(k++, "Agreement for Sale - Unit 101 (revised draft)", saleAgreementText(1, { price: 7000000 }), 1);
  for (const p of [3, 6, 9]) await reUp(k++, `Lease Agreement - ${props[p].name}`, leaseText(p, { escalation: p === 6 ? 15 : 5, lockIn: p === 9 ? 48 : 24 }), p);
  for (let p = 0; p < 6; p++) await reUp(k++, `Title Report - ${props[p].name}`, titleReportText(p), p, "title_document");
  for (let p = 0; p < 7; p++) await reUp(k++, `Payment Schedule - ${props[p].name}`, p === 2 ? paymentScheduleText(p, 7400000).replace(`Unit No. ${100 + p}`, "Unit No. 205") : paymentScheduleText(p, 6500000 + p * 450000), p, "payment_schedule");
  for (let p = 0; p < 4; p++) { const [pr] = await db.select().from(schema.properties).where(eq(schema.properties.id, props[p].id)); const price = Number(pr.valueInr); for (const [ml, pct, days] of [["Plinth completion instalment", 20, 12 + p * 9], ["Slab completion instalment", 20, 40 + p * 9]] as const) await db.insert(schema.tasks).values({ orgId: org.id, workspaceId: ws.real_estate, title: `Payment due: ${ml} for ${pr.name} (Rs. ${Math.round(price * pct / 100).toLocaleString("en-IN")})`, status: "todo", priority: "medium", assigneeId: users.finance_admin, createdBy: owner.id, dueDate: addDays(today(), days), source: "obligation", subjectType: "properties", subjectId: pr.id, isDemo: true }); }

  /* ---------- FINANCE ---------- */
  log("Seeding Finance workspace...");
  const borrowers = await insertParties(ws.finance, "borrower", Array.from({ length: 10 }, (_, i) => companyName(i + 5)));
  await insertParties(ws.finance, "lender", ["Northstar Finance Ltd."]);
  const loans = await db.insert(schema.loanApplications).values(borrowers.map((b, i) => ({ orgId: org.id, workspaceId: ws.finance, borrowerId: b.id, productType: ["Term loan", "Working capital", "Equipment finance"][i % 3], amountInr: String(25000000 + i * 5000000), tenorMonths: 36 + (i % 3) * 12, status: i === 9 ? "decided" : "under_review", decision: i === 9 ? "approved" : null, decidedBy: i === 9 ? users.approver : null, isDemo: true }))).returning();
  const fUp = async (i: number, name: string, data: Buffer, b: number, docType?: string) => uploadDocument(mk(ws.finance, reviewers[i % 4]), { name, data, workspaceId: ws.finance, partyId: borrowers[b].id, loanId: loans[b].id, docType, tags: ["synthetic", "demo"], isDemo: true, ownerId: reviewers[i % 4] });
  let f = 0;
  for (let b = 0; b < 5; b++) { const s = synthBankStatement(b + 11, { months: 6, anomaly: b === 1 || b === 3, duplicate: b === 3, mismatch: b === 2 }); if (b % 5 < 2) await fUp(f++, `Bank Statement - ${borrowers[b].name.split(" ")[0]}.csv`, Buffer.from(s.csv), b); else await fUp(f++, `Bank Statement - ${borrowers[b].name.split(" ")[0]}.pdf`, await pdf(s.lines.join("\n"), true), b); }
  for (let b = 0; b < 4; b++) { await fUp(f++, `Balance Sheet FY2024-25 - ${borrowers[b].name.split(" ")[0]}.pdf`, await pdf(synthBalanceSheet(b + 5, { distressed: b === 2 })), b); await fUp(f++, `Profit and Loss FY2024-25 - ${borrowers[b].name.split(" ")[0]}.pdf`, await pdf(synthProfitLoss(b + 5, { distressed: b === 2 })), b); }
  await fUp(f++, "Loan Agreement - Fenwick Pharma.pdf", await pdf(loanAgreementText(5, { personalGuarantee: true, prepayPct: 4 })), 0); await fUp(f++, "Loan Agreement - Granite Capital.pdf", await pdf(loanAgreementText(6, { dscr: 1.5 })), 2);
  const st0 = synthBankStatement(11, { months: 6 }), st1 = synthBankStatement(12, { months: 6, anomaly: true });
  const credit = (s: typeof st0, n: number) => s.rows.filter((r) => r.credit > 0)[n].credit;
  await fUp(f++, "Invoice INV-2025-0501.pdf", await pdf(synthInvoice(5, "INV-2025-0501", credit(st0, 2))), 0);
  await fUp(f++, "Invoice INV-2025-0502.pdf", await pdf(synthInvoice(6, "INV-2025-0502", credit(st1, 3))), 1);
  await fUp(f++, "Invoice INV-2025-0503.pdf", await pdf(synthInvoice(7, "INV-2025-0503", 777777)), 1); // no matching credit: an exception
  await db.insert(schema.reconciliationRecords).values([
    { orgId: org.id, workspaceId: ws.finance, kind: "invoice_vs_bank", reference: "INV-2025-0412 vs bank credit", leftLabel: "Invoice", rightLabel: "NEFT CR 12/05", leftAmount: "482000", rightAmount: "480000", status: "exception", note: "Short payment of 2,000 (possible bank charge)", isDemo: true },
    { orgId: org.id, workspaceId: ws.finance, kind: "invoice_vs_bank", reference: "INV-2025-0419 vs bank credit", leftLabel: "Invoice", rightLabel: "RTGS CR 14/05", leftAmount: "910000", rightAmount: "910000", status: "matched", isDemo: true },
    { orgId: org.id, workspaceId: ws.finance, kind: "invoice_vs_bank", reference: "INV-2025-0433", leftLabel: "Invoice", rightLabel: "No matching credit", leftAmount: "256500", rightAmount: null, status: "exception", note: "No credit found in imported statements", isDemo: true },
    { orgId: org.id, workspaceId: ws.finance, kind: "ledger_vs_statement", reference: "Operating account Apr-2025", leftLabel: "Ledger", rightLabel: "Bank statement", leftAmount: "1334000", rightAmount: "1333842", status: "exception", note: "Rounding difference of 158", isDemo: true },
    { orgId: org.id, workspaceId: ws.finance, kind: "ledger_vs_statement", reference: "Operating account May-2025", leftLabel: "Ledger", rightLabel: "Bank statement", leftAmount: "1405500", rightAmount: "1405500", status: "matched", isDemo: true },
    { orgId: org.id, workspaceId: ws.finance, kind: "payment_vs_po", reference: "PO-7741 vs payment", leftLabel: "PO", rightLabel: "Payment", leftAmount: "120000", rightAmount: "126000", status: "resolved", note: "Freight added; approved by finance", isDemo: true },
  ]);

  /* ---------- knowledge base ---------- */
  log("Seeding knowledge base...");
  const cols = await db.select().from(schema.knowledgeCollections).where(eq(schema.knowledgeCollections.orgId, org.id));
  const col = (n: string) => cols.find((c) => c.name.includes(n))?.id ?? cols[0].id;
  const kb: [string, string, string[]][] = [
    ["Contract Templates", "Contract Review Playbook", ["Liability: we accept a mutual cap of 12 months of fees. Uncapped liability must be escalated to the General Counsel.", "Indemnity: limited to third-party claims; no 'any and all' wording; mutual by default.", "Termination: mutual termination for convenience on 60 days' notice; no immediate termination without a 30-day cure period for remediable breach.", "Governing law: Indian law with courts at Mumbai or Bengaluru. Foreign governing law needs partner approval.", "Auto-renewal clauses require a calendar reminder 120 days before the notice deadline."]],
    ["Contract Templates", "Approved Master Services Agreement Template", ["Each party's aggregate liability shall not exceed the fees paid in the twelve (12) months preceding the claim.", "Payment is due within thirty (30) days of receipt of a valid invoice. Late payments carry interest at 1% per month.", "Either party may terminate for material breach on thirty (30) days' written notice if uncured."]],
    ["Credit Policies", "Credit Policy - Corporate Lending", ["Minimum current ratio 1.2 and maximum debt to equity 2.5 for term loans above Rs. 2 crore.", "Interest coverage must be at least 1.5. Any covenant breach is referred to the credit committee.", "Bank statements for the last six months are mandatory. Unexplained cash withdrawals above Rs. 1 lakh require a written explanation.", "KYC (PAN, address proof, board resolution) must be complete before sanction."]],
    ["Transaction Playbooks", "Real Estate Due Diligence SOP", ["Verify a 30-year chain of title and an encumbrance certificate for every acquisition.", "The payment schedule percentages must total 100% and match the agreement.", "Possession delay compensation must be stated. Forfeiture above 10% requires legal review.", "Ownership and authenticity are verified by counsel; system checks only confirm that evidence is present."]],
  ];
  for (const [c, title, paras] of kb) await uploadDocument(mk(ws.legal), { name: `${title}.pdf`, data: await txtPdf(title, paras), isKnowledge: true, collectionId: col(c), workspaceId: null, isDemo: true });

  /* ---------- process everything through the real pipeline ---------- */
  log("Processing documents through the pipeline...");
  const processed = await drain(2000);
  log(`Processed ${processed} job(s).`);

  /* ---------- review activity: some human decisions and tasks ---------- */
  const fnd = await db.select().from(schema.riskFindings).where(and(eq(schema.riskFindings.orgId, org.id), eq(schema.riskFindings.status, "open")));
  for (const [i, x] of fnd.filter((y) => y.level === "critical" || y.level === "high").slice(0, 9).entries()) await db.update(schema.riskFindings).set({ ownerId: reviewers[i % 4], dueDate: addDays(today(), 3 + i), ...(i % 3 === 1 ? { status: "legal_review" as const } : {}) }).where(eq(schema.riskFindings.id, x.id));
  for (const [i, x] of fnd.filter((y) => y.level === "low" || y.level === "info").slice(0, 6).entries()) await db.update(schema.riskFindings).set({ status: i % 2 ? "accepted" : "resolved", resolution: i % 2 ? null : "Reviewed with counsel; accepted for this engagement.", ownerId: users.reviewer }).where(eq(schema.riskFindings.id, x.id));
  const docs = await db.select().from(schema.documents).where(and(eq(schema.documents.orgId, org.id), eq(schema.documents.isKnowledge, false), eq(schema.documents.status, "processed")));
  const hi = docs.filter((d) => d.riskLevel === "critical" || d.riskLevel === "high");
  const T = (title: string, p: string, d: number, who: string, status = "todo", doc?: string, wsId?: string) => db.insert(schema.tasks).values({ orgId: org.id, workspaceId: wsId ?? ws.legal, title, priority: p, assigneeId: users[who], createdBy: owner.id, dueDate: addDays(today(), d), status: status as "todo", subjectType: doc ? "document" : null, subjectId: doc ?? null, source: "manual", isDemo: true });
  await T("Prepare redline for uncapped liability in Aster MSA", "urgent", 2, "reviewer", "in_progress", hi[0]?.id); await T("Confirm governing law with Evergreen's counsel", "high", 6, "legal_admin", "todo", hi[1]?.id); await T("Collect missing KYC for Fenwick Pharma loan", "high", 5, "finance_admin", "todo", undefined, ws.finance); await T("Request encumbrance certificate for Helios Heights Unit 102", "medium", 9, "analyst", "todo", undefined, ws.real_estate); await T("File signed Deltaline MSA", "low", -3, "reviewer", "todo"); await T("Quarterly covenant compliance review", "medium", 14, "finance_admin", "todo", undefined, ws.finance); await T("Send approved template to Cobalt", "low", 1, "reviewer", "done");
  for (const [title, kind, d, st] of [["Approve Aster MSA despite uncapped liability", "contract", hi[0], "pending"], ["Approve Fenwick Pharma loan agreement", "document", hi[1], "pending"], ["Approve Q3 financial analysis report", "financial_report", hi[2], "pending"], ["Approve Brightwell MSA", "contract", docs[1], "approved"]] as const) {
    const [a] = await db.insert(schema.approvals).values({ orgId: org.id, workspaceId: ws.legal, kind, title, subjectType: d ? "document" : null, subjectId: d?.id ?? null, status: st === "approved" ? "approved" : "pending", requestedBy: users.reviewer, isDemo: true }).returning();
    await db.insert(schema.approvalSteps).values({ orgId: org.id, approvalId: a.id, level: 1, approverRole: "approver", status: st === "approved" ? "approved" : "pending", decidedBy: st === "approved" ? users.approver : null, decidedAt: st === "approved" ? new Date() : null, comment: st === "approved" ? "Reviewed; acceptable." : null });
  }
  await db.insert(schema.savedReports).values([{ orgId: org.id, workspaceId: ws.legal, kind: "contract_risk", name: "Weekly contract risk summary", params: {}, schedule: "weekly", createdBy: owner.id }, { orgId: org.id, workspaceId: ws.finance, kind: "bank_statement", name: "Bank statement flags", params: {}, createdBy: owner.id }]);
  const ownerCtx = (await authFromToken(await createSession(owner.id, org.id, ws.finance)))!;
  const covs = await evaluateCovenants(ownerCtx, null);
  const matched = await autoReconcile(ownerCtx, ws.finance);
  log(`Evaluated ${covs.length} covenant(s); reconciled ${matched} invoice(s).`);
  await db.delete(schema.sessions).where(eq(schema.sessions.userId, owner.id));
  // the demo tenant intentionally has no connected integrations: nothing is faked
  await db.insert(schema.auditLogs).values({ orgId: org.id, action: "demo.seeded", actorLabel: "System", meta: { synthetic: true } });
  const seeded = Date.now() - t0;
  log(`Demo seeded in ${(seeded / 1000).toFixed(1)}s. Sign in with ${DEMO.email} / ${DEMO.password}`);
  void hashPassword;
  return { orgId: org.id, workspaces: ws, ms: seeded };
}
