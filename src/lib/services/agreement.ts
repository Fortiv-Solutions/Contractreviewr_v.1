import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "../db";
import type { Ctx } from "../auth/session";
import { docVisible } from "../access";
import { docTypeLabel } from "../documents/classify";
import { today } from "../dates";
import { notFound } from "../http";

export type SubjectType = "property" | "matter" | "loan" | "party";
export type ChecklistDef = { key: string; label: string; anyOf: string[]; required: boolean; verify?: boolean };

/** Default checklists. Organizations can override them in Settings (stored in organizations.settings.checklists). */
export const DEFAULT_CHECKLISTS: Record<SubjectType, ChecklistDef[]> = {
  property: [
    { key: "agreement", label: "Sale / builder-buyer / lease agreement", anyOf: ["sale_purchase_agreement", "builder_buyer_agreement", "lease_agreement", "lease_deed"], required: true },
    { key: "title", label: "Title document or title report", anyOf: ["title_document"], required: true, verify: true },
    { key: "ownership", label: "Property ownership record", anyOf: ["ownership_document", "sale_deed"], required: true, verify: true },
    { key: "schedule", label: "Payment schedule", anyOf: ["payment_schedule"], required: true },
    { key: "tax", label: "Property tax receipt", anyOf: ["property_tax"], required: false },
    { key: "kyc", label: "KYC of parties", anyOf: ["kyc_document"], required: false },
  ],
  matter: [
    { key: "master", label: "Master / principal agreement", anyOf: ["msa", "service_contract", "commercial_agreement", "shareholder_agreement", "partnership_agreement", "employment_agreement", "vendor_agreement"], required: true },
    { key: "amendment", label: "Amendments / addenda", anyOf: ["amendment"], required: false },
    { key: "nda", label: "Confidentiality agreement", anyOf: ["nda"], required: false },
    { key: "poa", label: "Power of attorney / authority", anyOf: ["power_of_attorney"], required: false },
    { key: "evidence", label: "Supporting evidence / correspondence", anyOf: ["legal_notice", "litigation_document", "court_order", "memorandum"], required: false },
  ],
  loan: [
    { key: "loan", label: "Loan / credit agreement", anyOf: ["loan_agreement", "credit_agreement"], required: true },
    { key: "bs", label: "Balance sheet", anyOf: ["balance_sheet"], required: true },
    { key: "pl", label: "Profit & loss statement", anyOf: ["profit_loss", "income_statement"], required: true },
    { key: "bank", label: "Bank statements", anyOf: ["bank_statement"], required: true },
    { key: "tax", label: "Tax return", anyOf: ["tax_return"], required: false },
    { key: "kyc", label: "KYC documents", anyOf: ["kyc_document"], required: true },
  ],
  party: [{ key: "kyc", label: "KYC documents", anyOf: ["kyc_document"], required: false }],
};

type DocRow = typeof schema.documents.$inferSelect;
const col = { property: schema.documents.propertyId, matter: schema.documents.matterId, loan: schema.documents.loanId, party: schema.documents.partyId } as const;

async function orgChecklists(orgId: string) {
  const db = await getDb();
  const [o] = await db.select({ s: schema.organizations.settings }).from(schema.organizations).where(eq(schema.organizations.id, orgId)).limit(1);
  const over = (o?.s as { checklists?: Partial<Record<SubjectType, ChecklistDef[]>> } | undefined)?.checklists ?? {};
  return { ...DEFAULT_CHECKLISTS, ...over } as Record<SubjectType, ChecklistDef[]>;
}

export async function subjectDocs(ctx: Ctx, type: SubjectType, id: string): Promise<DocRow[]> {
  const db = await getDb();
  return db.select().from(schema.documents).where(and(docVisible(ctx), eq(col[type], id), eq(schema.documents.isKnowledge, false), sql`${schema.documents.archivedAt} IS NULL`));
}

export type ChecklistItem = ChecklistDef & { status: "present" | "missing" | "expired" | "pending" | "verify"; documents: { id: string; name: string; docType: string | null; expiryDate: string | null; status: string }[]; note?: string };
export async function checklistFor(ctx: Ctx, type: SubjectType, id: string) {
  const defs = (await orgChecklists(ctx.orgId))[type];
  const docs = await subjectDocs(ctx, type, id);
  const items: ChecklistItem[] = defs.map((d) => {
    const m = docs.filter((x) => x.docType && d.anyOf.includes(x.docType));
    const documents = m.map((x) => ({ id: x.id, name: x.name, docType: x.docType, expiryDate: x.expiryDate, status: x.status }));
    let status: ChecklistItem["status"] = "missing", note: string | undefined;
    if (m.length) {
      const valid = m.filter((x) => !x.expiryDate || x.expiryDate >= today());
      if (!valid.length) { status = "expired"; note = "All matching documents are past their expiry date"; }
      else if (!valid.some((x) => x.status === "processed")) { status = "pending"; note = "Uploaded, not yet fully processed"; }
      else if (d.verify || valid.every((x) => (x.docTypeConfidence ?? 1) < 0.5)) { status = "verify"; note = d.verify ? "Present. Ownership/authenticity cannot be established from document text and needs human verification." : "Low classification confidence"; }
      else status = "present";
    }
    return { ...d, status, documents, note };
  });
  const req = items.filter((i) => i.required);
  const ok = req.filter((i) => i.status === "present" || i.status === "verify").length;
  return { items, completeness: req.length ? Math.round((ok / req.length) * 100) : 100, missing: items.filter((i) => i.required && (i.status === "missing" || i.status === "expired")).length, requiresVerification: items.filter((i) => i.status === "verify").length, total: docs.length };
}

export async function checklistSummaryForWorkspace(ctx: Ctx, workspaceId: string | null) {
  const db = await getDb();
  const ws = (t: { orgId: typeof schema.properties.orgId; workspaceId: typeof schema.properties.workspaceId }) => workspaceId ? and(eq(t.orgId, ctx.orgId), eq(t.workspaceId, workspaceId)) : eq(t.orgId, ctx.orgId);
  const props = await db.select({ id: schema.properties.id }).from(schema.properties).where(ws(schema.properties));
  let missing = 0;
  for (const p of props) missing += (await checklistFor(ctx, "property", p.id)).missing;
  return { missing, subjects: props.length };
}

/* ------------------------------------------------------------------ cross-document analysis */
export type Evidence = { documentId: string; name: string; page: number | null; excerpt: string };
export type CrossIssue = { kind: string; severity: "critical" | "high" | "medium" | "low" | "info"; title: string; detail: string; evidence: Evidence[] };

const SUFFIX = /\b(pvt|private|ltd|limited|llp|inc|corp|co|company)\b\.?/g;
const normName = (s: string) => s.toLowerCase().replace(SUFFIX, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
const jaccard = (a: string, b: string) => { const A = new Set(a.split(" ")), B = new Set(b.split(" ")); const i = [...A].filter((x) => B.has(x)).length; return i / (A.size + B.size - i || 1); };

export async function crossDocumentAnalysis(ctx: Ctx, type: SubjectType, id: string): Promise<{ issues: CrossIssue[]; documents: number }> {
  const db = await getDb();
  const docs = await subjectDocs(ctx, type, id);
  const ids = docs.map((d) => d.id);
  if (!ids.length) return { issues: [], documents: 0 };
  const ents = await db.select().from(schema.extractedEntities).where(sql`${schema.extractedEntities.documentId} IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
  const pages = await db.select().from(schema.documentPages).where(sql`${schema.documentPages.documentId} IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
  const name = new Map(docs.map((d) => [d.id, d.name])); const dtype = new Map(docs.map((d) => [d.id, d.docType ?? "other"]));
  const issues: CrossIssue[] = [];
  const ev = (e: typeof ents[number]): Evidence => ({ documentId: e.documentId, name: name.get(e.documentId) ?? "", page: e.page, excerpt: (e.excerpt ?? e.value ?? "").slice(0, 200) });

  // inconsistent party names (similar but not identical across documents)
  const parties = ents.filter((e) => e.kind === "party" && e.value && e.verification !== "missing");
  const seenPair = new Set<string>();
  for (let i = 0; i < parties.length; i++) for (let j = i + 1; j < parties.length; j++) {
    const a = parties[i], b = parties[j]; if (a.documentId === b.documentId) continue;
    const na = normName(a.value!), nb = normName(b.value!);
    if (na === nb) continue;
    const sim = jaccard(na, nb);
    const key = [na, nb].sort().join("|");
    if (sim >= 0.5 && !seenPair.has(key)) { seenPair.add(key); issues.push({ kind: "party_name", severity: "medium", title: "Inconsistent party names", detail: `"${a.value}" and "${b.value}" look like the same party but are written differently.`, evidence: [ev(a), ev(b)] }); }
  }
  // conflicting contract values (same family of document types, > 0.5% apart)
  const vals = ents.filter((e) => e.kind === "contract_value" && e.normalized && e.verification !== "missing" && dtype.get(e.documentId) !== "amendment");
  for (let i = 0; i < vals.length; i++) for (let j = i + 1; j < vals.length; j++) {
    const a = Number(vals[i].normalized!.split(" ")[1]), b = Number(vals[j].normalized!.split(" ")[1]);
    if (a && b && Math.abs(a - b) / Math.max(a, b) > 0.005) issues.push({ kind: "amount", severity: "high", title: "Conflicting financial values", detail: `Contract value differs across documents: ${vals[i].value} vs ${vals[j].value}.`, evidence: [ev(vals[i]), ev(vals[j])] });
  }
  // amendments that change the value of the original
  const amend = docs.filter((d) => d.docType === "amendment");
  for (const am of amend) {
    const av = ents.find((e) => e.documentId === am.id && e.label === "Fees / contract value" || (e.documentId === am.id && e.kind === "contract_value" && e.verification !== "missing"));
    const orig = vals.find((v) => v.documentId !== am.id);
    if (av?.normalized && orig?.normalized) {
      const a = Number(av.normalized.split(" ").pop()), b = Number(orig.normalized.split(" ")[1]);
      if (a && b && a !== b) issues.push({ kind: "amendment_change", severity: "info", title: "Amendment changes the contract value", detail: `${am.name} sets value ${av.value} against ${orig.value} in the original. Confirm this is intended.`, evidence: [ev(av), ev(orig)] });
    }
  }
  // conflicting effective dates (excluding amendments)
  const eff = ents.filter((e) => e.kind === "effective_date" && e.normalized && e.verification !== "missing" && dtype.get(e.documentId) !== "amendment");
  for (let i = 0; i < eff.length; i++) for (let j = i + 1; j < eff.length; j++) if (eff[i].normalized !== eff[j].normalized) issues.push({ kind: "date", severity: "medium", title: "Conflicting dates", detail: `Effective dates differ: ${eff[i].value} vs ${eff[j].value}.`, evidence: [ev(eff[i]), ev(eff[j])] });
  // different payment obligations
  const pay = ents.filter((e) => e.kind === "payment_terms" && e.normalized && e.verification !== "missing");
  for (let i = 0; i < pay.length; i++) for (let j = i + 1; j < pay.length; j++) if (pay[i].normalized !== pay[j].normalized) issues.push({ kind: "payment", severity: "medium", title: "Different payment obligations", detail: `Payment terms differ: ${pay[i].value} vs ${pay[j].value}.`, evidence: [ev(pay[i]), ev(pay[j])] });
  // inconsistent property details (unit number / area)
  const unitRe = /unit\s*no\.?\s*([A-Za-z0-9-]+)/i, areaRe = /(\d{3,5})\s*sq\.?\s*ft/i;
  const units: Evidence[] = [], areas: { v: string; e: Evidence }[] = [];
  for (const pg of pages) {
    const u = unitRe.exec(pg.text), a = areaRe.exec(pg.text);
    if (u) units.push({ documentId: pg.documentId, name: name.get(pg.documentId) ?? "", page: pg.pageNumber, excerpt: u[0] });
    if (a) areas.push({ v: a[1], e: { documentId: pg.documentId, name: name.get(pg.documentId) ?? "", page: pg.pageNumber, excerpt: a[0] } });
  }
  const uniq = new Map<string, Evidence>(); units.forEach((u) => { const k = u.excerpt.toLowerCase().replace(/\s+/g, " "); if (!uniq.has(k)) uniq.set(k, u); });
  if (uniq.size > 1) issues.push({ kind: "property_unit", severity: "high", title: "Inconsistent property details", detail: `Different unit identifiers appear across documents: ${[...uniq.values()].map((u) => u.excerpt).join(" vs ")}.`, evidence: [...uniq.values()] });
  if (new Set(areas.map((a) => a.v)).size > 1) issues.push({ kind: "property_area", severity: "medium", title: "Inconsistent property area", detail: `Areas stated differ: ${[...new Set(areas.map((a) => a.v))].join(" vs ")} sq. ft.`, evidence: areas.slice(0, 4).map((a) => a.e) });
  // missing signatures (contract-type docs only)
  for (const d of docs) if (["msa", "nda", "sale_purchase_agreement", "builder_buyer_agreement", "lease_agreement", "loan_agreement", "amendment", "employment_agreement", "vendor_agreement", "service_contract"].includes(d.docType ?? "") && d.status === "processed") {
    if (!ents.some((e) => e.documentId === d.id && e.kind === "signature" && e.verification !== "missing")) issues.push({ kind: "signature", severity: "medium", title: "Missing signature", detail: `No signature block was detected in ${d.name}.`, evidence: [{ documentId: d.id, name: d.name, page: null, excerpt: "(no signature/execution language found)" }] });
  }
  // expired supporting documents
  for (const d of docs) if (d.expiryDate && d.expiryDate < today()) issues.push({ kind: "expired", severity: "high", title: "Expired document", detail: `${d.name} expired on ${d.expiryDate}.`, evidence: [{ documentId: d.id, name: d.name, page: null, excerpt: `Expiry ${d.expiryDate}` }] });
  // referenced annexures / schedules that are not present
  for (const d of docs) {
    const text = pages.filter((p) => p.documentId === d.id).map((p) => p.text).join("\n");
    const refs = new Set([...text.matchAll(/\b(Annexure|Schedule|Exhibit|Appendix)\s+([A-Z0-9]{1,3})\b/g)].map((m) => `${m[1]} ${m[2]}`));
    for (const r of refs) {
      const hasHeading = new RegExp(`^\\s*${r}\\b`, "mi").test(text) || docs.some((x) => x.id !== d.id && new RegExp(r, "i").test(x.name));
      if (!hasHeading) issues.push({ kind: "annexure", severity: "low", title: "Referenced annexure not found", detail: `${d.name} refers to ${r}, but no such annexure is in the document set.`, evidence: [{ documentId: d.id, name: d.name, page: null, excerpt: r }] });
    }
  }
  const order = { critical: 0, high: 1, medium: 2, low: 3, info: 4 } as const;
  return { issues: issues.sort((a, b) => order[a.severity] - order[b.severity]), documents: docs.length };
}

/* ------------------------------------------------------------------ relationship graph */
export async function relationshipGraph(ctx: Ctx, type: SubjectType, id: string) {
  const db = await getDb();
  const docs = await subjectDocs(ctx, type, id);
  let label = "Subject";
  if (type === "property") label = (await db.select({ n: schema.properties.name }).from(schema.properties).where(and(eq(schema.properties.id, id), eq(schema.properties.orgId, ctx.orgId))))[0]?.n ?? label;
  if (type === "matter") label = (await db.select({ n: schema.matters.title }).from(schema.matters).where(and(eq(schema.matters.id, id), eq(schema.matters.orgId, ctx.orgId))))[0]?.n ?? label;
  if (type === "loan") label = "Loan application";
  if (type === "party") label = (await db.select({ n: schema.parties.name }).from(schema.parties).where(and(eq(schema.parties.id, id), eq(schema.parties.orgId, ctx.orgId))))[0]?.n ?? label;
  if (!docs.length && label === "Subject") throw notFound("Subject");
  const nodes: { id: string; kind: "subject" | "document" | "party"; label: string; sub?: string; href?: string }[] = [{ id, kind: "subject", label, sub: type }];
  const edges: { from: string; to: string; label: string }[] = [];
  for (const d of docs) { nodes.push({ id: d.id, kind: "document", label: d.name, sub: docTypeLabel(d.docType), href: `/documents/${d.id}` }); edges.push({ from: id, to: d.id, label: "has document" }); }
  const ids = docs.map((d) => d.id);
  if (ids.length) {
    const links = await db.select().from(schema.documentLinks).where(sql`${schema.documentLinks.fromId} IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
    for (const l of links) if (ids.includes(l.toId)) edges.push({ from: l.fromId, to: l.toId, label: l.relation });
    const ents = await db.select().from(schema.extractedEntities).where(and(eq(schema.extractedEntities.kind, "party"), sql`${schema.extractedEntities.documentId} IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`));
    const pnode = new Map<string, string>();
    for (const e of ents) { if (!e.value || e.verification === "missing") continue; const k = normName(e.value); if (!pnode.has(k)) { const pid = `party:${k}`; pnode.set(k, pid); nodes.push({ id: pid, kind: "party", label: e.value }); } edges.push({ from: e.documentId, to: pnode.get(k)!, label: "party" }); }
    // suggest amendment -> base agreement links when none exist
    for (const a of docs.filter((d) => d.docType === "amendment")) {
      const base = docs.find((d) => d.id !== a.id && ["msa", "sale_purchase_agreement", "builder_buyer_agreement", "lease_agreement", "loan_agreement", "service_contract"].includes(d.docType ?? ""));
      if (base && !edges.some((e) => e.from === a.id && e.to === base.id)) edges.push({ from: a.id, to: base.id, label: "amends (inferred)" });
    }
  }
  return { nodes, edges };
}

export async function linkDocuments(ctx: Ctx, fromId: string, toId: string, relation: string) {
  const db = await getDb();
  const own = await db.select({ id: schema.documents.id }).from(schema.documents).where(and(docVisible(ctx), sql`${schema.documents.id} IN (${fromId}::uuid, ${toId}::uuid)`));
  if (own.length !== 2) throw notFound("Document");
  const [l] = await db.insert(schema.documentLinks).values({ orgId: ctx.orgId, fromId, toId, relation }).returning();
  return l;
}
