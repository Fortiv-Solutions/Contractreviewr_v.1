import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { route } from "../router";
import { body, HttpError, notFound, query } from "../http";
import { schema } from "../db";
import { audit } from "../audit";
import { docVisible, docVisibleAs, loadDoc } from "../access";
import { checklistFor, crossDocumentAnalysis, linkDocuments, relationshipGraph, type SubjectType } from "../services/agreement";
import { compareDocuments, compareFigures } from "../compare";
import { addFinding } from "../services/findings";
import { autoReconcile, evaluateCovenants, ratiosForScope } from "../services/finance";
import { computeRatios, pctChange } from "../finance/ratios";
import { buildPdf, type PdfBlock } from "../pdfgen";
import { complete, NoProviderError } from "../ai/provider";
import { docTypeLabel } from "../documents/classify";
import ExcelJS from "exceljs";

const subj = z.object({ type: z.enum(["property", "matter", "loan", "party"]), id: z.string().uuid() });
const qs = (url: URL) => subj.parse({ type: url.searchParams.get("type"), id: url.searchParams.get("id") });

/* ======================= agreement intelligence ======================= */
route.get("/agreement/checklist", { perm: "documents:read" }, async ({ ctx, url }) => { const s = qs(url); return { data: await checklistFor(ctx, s.type as SubjectType, s.id) }; });
route.get("/agreement/analysis", { perm: "documents:read" }, async ({ ctx, url }) => { const s = qs(url); return { data: await crossDocumentAnalysis(ctx, s.type as SubjectType, s.id) }; });
route.get("/agreement/graph", { perm: "documents:read" }, async ({ ctx, url }) => { const s = qs(url); return { data: await relationshipGraph(ctx, s.type as SubjectType, s.id) }; });
route.get("/agreement/subjects", { perm: "documents:read" }, async ({ ctx, db, url }) => {
  const ws = url.searchParams.get("workspaceId") ?? ctx.workspaceId; const w = (t: { workspaceId: AnyPgColumn; orgId: AnyPgColumn }) => and(eq(t.orgId, ctx.orgId), ws ? eq(t.workspaceId, ws) : undefined);
  const [props, matters, loans] = await Promise.all([
    db.select({ id: schema.properties.id, name: schema.properties.name }).from(schema.properties).where(w(schema.properties)),
    db.select({ id: schema.matters.id, name: schema.matters.title }).from(schema.matters).where(w(schema.matters)),
    db.select({ id: schema.loanApplications.id, name: sql<string>`coalesce(${schema.parties.name},'Loan') || ' - ' || coalesce(${schema.loanApplications.productType},'')` }).from(schema.loanApplications).leftJoin(schema.parties, eq(schema.parties.id, schema.loanApplications.borrowerId)).where(w(schema.loanApplications)),
  ]);
  return { data: [...props.map((x) => ({ ...x, type: "property" })), ...matters.map((x) => ({ ...x, type: "matter" })), ...loans.map((x) => ({ ...x, type: "loan" }))] };
});
route.post("/agreement/link", { perm: "documents:write" }, async ({ req, ctx }) => { const b = await body(req, z.object({ fromId: z.string().uuid(), toId: z.string().uuid(), relation: z.string().min(2).max(60) })); const l = await linkDocuments(ctx, b.fromId, b.toId, b.relation); await audit(ctx, "document.linked", "document", b.fromId, b); return { data: l }; });
route.post("/agreement/issues-to-findings", { perm: "findings:manage" }, async ({ req, ctx }) => {
  const b = await body(req, z.object({ type: z.enum(["property", "matter", "loan", "party"]), id: z.string().uuid(), kinds: z.array(z.string()).optional() }));
  const { issues } = await crossDocumentAnalysis(ctx, b.type as SubjectType, b.id); let n = 0;
  for (const i of issues.filter((x) => !b.kinds || b.kinds.includes(x.kind))) { const ev = i.evidence[0]; await addFinding(ctx, { documentId: ev?.documentId ?? null, category: i.kind === "annexure" || i.kind === "signature" || i.kind === "expired" ? "Missing documentation" : "Agreement inconsistencies", level: i.severity, title: i.title, explanation: `${i.detail} Evidence: ${i.evidence.map((e) => `${e.name}${e.page ? ` p.${e.page}` : ""}`).join("; ")}`, excerpt: ev?.excerpt ?? null, page: ev?.page ?? null, suggestedAction: "Resolve the inconsistency against the source documents." }); n++; }
  return { data: { created: n } };
});

/* ============================= comparison ============================= */
const cmpBody = z.object({ a: z.string().uuid(), b: z.string().uuid().optional(), templateId: z.string().uuid().optional(), explain: z.boolean().optional() });
async function pagesOf(ctx: Parameters<typeof loadDoc>[0], id: string) {
  const d = await loadDoc(ctx, id); const db = await (await import("../db")).getDb();
  const pages = await db.select({ pageNumber: schema.documentPages.pageNumber, text: schema.documentPages.text }).from(schema.documentPages).where(and(eq(schema.documentPages.documentId, d.id), eq(schema.documentPages.version, d.currentVersion))).orderBy(schema.documentPages.pageNumber);
  if (!pages.length) throw new HttpError(409, "not_ready", `"${d.name}" has no extracted text yet`);
  return { d, pages };
}
async function financialCompare(ctx: Parameters<typeof loadDoc>[0], ida: string, idb: string) {
  const db = await (await import("../db")).getDb();
  const get = async (id: string) => { const [r] = await db.select().from(schema.financialRecords).where(and(eq(schema.financialRecords.documentId, id), eq(schema.financialRecords.orgId, ctx.orgId))); return r; };
  const [ra, rb] = [await get(ida), await get(idb)];
  if (!ra || !rb) return null;
  if (ra.kind === "bank_statement" && rb.kind === "bank_statement") {
    const ta = (ra.data as { totals: Record<string, number> }).totals, tb = (rb.data as { totals: Record<string, number> }).totals;
    const ca = (ra.data as { categories: { category: string; debit: number; credit: number }[] }).categories, cb = (rb.data as { categories: { category: string; debit: number; credit: number }[] }).categories;
    const catKeys = Array.from(new Set([...ca, ...cb].map((c) => c.category)));
    return { kind: "bank", periodA: ra.periodLabel, periodB: rb.periodLabel, totals: compareFigures(ta, tb, { inflow: "Total inflow", outflow: "Total outflow", net: "Net cash flow", count: "Transactions" }),
      categories: compareFigures(Object.fromEntries(catKeys.map((k) => [k, ca.find((c) => c.category === k)?.debit ?? 0])), Object.fromEntries(catKeys.map((k) => [k, cb.find((c) => c.category === k)?.debit ?? 0]))).map((x) => ({ ...x, label: `${x.key} (debits)` })) };
  }
  if (ra.kind === rb.kind) {
    const fa = (ra.data as { current: Record<string, number> }).current, fb = (rb.data as { current: Record<string, number> }).current;
    const rA = computeRatios(fa), rB = computeRatios(fb);
    return { kind: "statement", statementKind: ra.kind, periodA: ra.periodLabel, periodB: rb.periodLabel, unit: (ra.data as { unit?: string }).unit, figures: compareFigures(fa, fb), ratios: rA.map((x) => { const y = rB.find((z) => z.key === x.key)!; return { key: x.key, name: x.name, a: x.value, b: y.value, pct: pctChange(y.value, x.value), statusA: x.status, statusB: y.status }; }) };
  }
  throw new HttpError(400, "incompatible", "These documents are different kinds of financial records and cannot be compared line by line");
}

route.post("/compare", { perm: "documents:read", rate: [40, 60_000] }, async ({ req, ctx, db }) => {
  const b = await body(req, cmpBody);
  if (!b.b && !b.templateId) throw new HttpError(400, "bad_request", "Choose a second document or an approved template");
  const A = await pagesOf(ctx, b.a);
  let nameB: string, pagesB: { pageNumber: number; text: string }[], typeB: string | undefined;
  if (b.templateId) { const [t] = await db.select().from(schema.clauseLibrary).where(and(eq(schema.clauseLibrary.id, b.templateId), eq(schema.clauseLibrary.orgId, ctx.orgId))); if (!t) throw notFound("Template"); nameB = `Template: ${t.title}`; pagesB = [{ pageNumber: 1, text: `1. ${t.title.toUpperCase()}\n${t.text}` }]; }
  else { const B = await pagesOf(ctx, b.b!); nameB = B.d.name; pagesB = B.pages; typeB = B.d.docType ?? undefined; const fin = await financialCompare(ctx, A.d.id, B.d.id); if (fin) { await audit(ctx, "compare.run", "document", A.d.id, { b: B.d.id, kind: "financial" }); return { data: { mode: "financial", a: { id: A.d.id, name: A.d.name }, b: { id: B.d.id, name: B.d.name }, financial: fin } }; } }
  const [ws] = A.d.workspaceId ? await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, A.d.workspaceId)) : [];
  const result = compareDocuments({ name: A.d.name, pages: A.pages, docType: A.d.docType ?? undefined }, { name: nameB, pages: pagesB, docType: typeB }, (ws?.industry ?? ctx.orgIndustry) as "legal");
  let aiExplanation: { text: string; provider: string } | null = null;
  if (b.explain) {
    try { const c = await complete({ task: "summary.executive", orgId: ctx.orgId, userId: ctx.userId, maxTokens: 500, system: "Explain the meaningful differences between two document versions for a business reader in under 180 words. Use only the listed changes. Ignore formatting-only changes. No legal advice.", messages: [{ role: "user", content: JSON.stringify({ summary: result.summary, changes: result.changes.filter((c) => c.material).slice(0, 12).map((c) => ({ type: c.type, clause: c.label, amountChanges: c.amountChanges, dateChanges: c.dateChanges, before: c.textA?.slice(0, 300), after: c.textB?.slice(0, 300) })), newRisks: result.newRisks, resolvedRisks: result.resolvedRisks }) }] }); aiExplanation = { text: c.text, provider: c.provider }; }
    catch (e) { if (!(e instanceof NoProviderError)) throw new HttpError(502, "ai_failed", "The AI provider request failed"); }
  }
  await audit(ctx, "compare.run", "document", A.d.id, { b: b.b ?? b.templateId, kind: "text" });
  return { data: { mode: "text", a: { id: A.d.id, name: A.d.name }, b: { id: b.b ?? b.templateId, name: nameB }, result, aiExplanation } };
});
route.post("/compare/export", { perm: "reports:export", rate: [20, 60_000] }, async ({ req, ctx, db }) => {
  const b = await body(req, cmpBody.extend({ format: z.enum(["pdf", "xlsx"]).default("pdf") }));
  const A = await pagesOf(ctx, b.a); let nameB = "", pagesB: { pageNumber: number; text: string }[] = [];
  if (b.templateId) { const [t] = await db.select().from(schema.clauseLibrary).where(and(eq(schema.clauseLibrary.id, b.templateId), eq(schema.clauseLibrary.orgId, ctx.orgId))); if (!t) throw notFound("Template"); nameB = t.title; pagesB = [{ pageNumber: 1, text: `1. ${t.title}\n${t.text}` }]; } else if (b.b) { const B = await pagesOf(ctx, b.b); nameB = B.d.name; pagesB = B.pages; } else throw new HttpError(400, "bad_request", "Choose a second document");
  const r = compareDocuments({ name: A.d.name, pages: A.pages, docType: A.d.docType ?? undefined }, { name: nameB, pages: pagesB });
  await audit(ctx, "compare.export", "document", A.d.id, { format: b.format });
  const rows = r.changes.map((c) => ({ type: c.type, clause: c.label, pageA: c.pageA, pageB: c.pageB, amounts: c.amountChanges.map((x) => `${x.from} -> ${x.to}`).join("; "), dates: c.dateChanges.map((x) => `${x.from} -> ${x.to}`).join("; "), material: c.material ? "Yes" : "No (formatting)" }));
  if (b.format === "xlsx") {
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet("Comparison"); ws.addRow(["Comparison report"]).font = { bold: true, size: 14 }; ws.addRow([r.explanation]); ws.addRow([]);
    ws.addRow(["Type", "Clause", "Page A", "Page B", "Amount changes", "Date changes", "Substantive"]).font = { bold: true }; rows.forEach((x) => ws.addRow(Object.values(x))); [14, 28, 8, 8, 40, 32, 16].forEach((w, i) => (ws.getColumn(i + 1).width = w));
    return new Response(new Uint8Array(Buffer.from(await wb.xlsx.writeBuffer())), { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": 'attachment; filename="comparison.xlsx"' } });
  }
  const blocks: PdfBlock[] = [{ type: "title", text: "Comparison report" }, { type: "p", text: `A: ${A.d.name}` }, { type: "p", text: `B: ${nameB}` }, { type: "gap" }, { type: "p", text: r.explanation }, { type: "gap" }];
  for (const c of r.changes.slice(0, 60)) { blocks.push({ type: "h", text: `${c.type.toUpperCase()}: ${c.label}${c.pageA ? ` (A p.${c.pageA})` : ""}${c.pageB ? ` (B p.${c.pageB})` : ""}` }); if (c.amountChanges.length) blocks.push({ type: "p", text: `Amounts: ${c.amountChanges.map((x) => `${x.from} -> ${x.to}`).join("; ")}` }); if (c.dateChanges.length) blocks.push({ type: "p", text: `Dates: ${c.dateChanges.map((x) => `${x.from} -> ${x.to}`).join("; ")}` }); if (c.textA) blocks.push({ type: "p", text: `Before: ${c.textA.slice(0, 400)}` }); if (c.textB) blocks.push({ type: "p", text: `After: ${c.textB.slice(0, 400)}` }); }
  return new Response(new Uint8Array(await buildPdf(blocks, { footer: "Fortiv comparison. Assistive analysis; verify against the source documents." })), { headers: { "content-type": "application/pdf", "content-disposition": 'attachment; filename="comparison.pdf"' } });
});

/* ============================= finance ============================= */
const R = schema.financialRecords;
route.get("/finance/overview", { perm: "finance:read" }, async ({ ctx, db, url }) => {
  const ws = url.searchParams.get("workspaceId") ?? ctx.workspaceId; const w = ws ? sql`AND d.workspace_id = ${ws}` : sql``;
  const recs = await db.execute(sql`SELECT r.kind, count(*)::int n FROM financial_records r JOIN documents d ON d.id = r.document_id WHERE ${docVisibleAs(ctx, "d")} ${w} GROUP BY 1`);
  const flags = await db.execute(sql`SELECT count(*) FILTER (WHERE t.is_anomaly)::int anomalies, count(*) FILTER (WHERE t.is_duplicate)::int duplicates, count(*) FILTER (WHERE t.is_recurring)::int recurring, count(*)::int txns FROM bank_transactions t JOIN financial_records r ON r.id = t.record_id JOIN documents d ON d.id = r.document_id WHERE ${docVisibleAs(ctx, "d")} ${w}`);
  const monthly = await db.execute(sql`SELECT to_char(t.txn_date, 'YYYY-MM') AS month, sum(t.credit)::float AS inflow, sum(t.debit)::float AS outflow FROM bank_transactions t JOIN financial_records r ON r.id = t.record_id JOIN documents d ON d.id = r.document_id WHERE ${docVisibleAs(ctx, "d")} ${w} GROUP BY 1 ORDER BY 1`);
  const cats = await db.execute(sql`SELECT t.category, sum(t.debit)::float debit, sum(t.credit)::float credit FROM bank_transactions t JOIN financial_records r ON r.id = t.record_id JOIN documents d ON d.id = r.document_id WHERE ${docVisibleAs(ctx, "d")} ${w} GROUP BY 1 ORDER BY 2 DESC LIMIT 10`);
  return { data: { records: recs.rows, flags: flags.rows[0], monthly: monthly.rows, categories: cats.rows } };
});
route.get("/finance/records", { perm: "finance:read" }, async ({ ctx, db, url }) => {
  const { p, limit, offset, q } = query(url); const ws = p.get("workspaceId") ?? ctx.workspaceId;
  const conds: (SQL | undefined)[] = [docVisible(ctx), ws ? eq(schema.documents.workspaceId, ws) : undefined, p.get("kind") ? inArray(R.kind, p.get("kind")!.split(",")) : undefined, p.get("partyId") ? eq(R.partyId, p.get("partyId")!) : undefined, p.get("loanId") ? eq(R.loanId, p.get("loanId")!) : undefined, q ? ilike(schema.documents.name, `%${q}%`) : undefined];
  const rows = await db.select({ r: R, doc: schema.documents.name, party: schema.parties.name, risk: schema.documents.riskLevel }).from(R).innerJoin(schema.documents, eq(schema.documents.id, R.documentId)).leftJoin(schema.parties, eq(schema.parties.id, R.partyId)).where(and(...conds)).orderBy(desc(R.createdAt)).limit(limit).offset(offset);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(R).innerJoin(schema.documents, eq(schema.documents.id, R.documentId)).where(and(...conds));
  return { data: rows.map((x) => ({ ...x.r, documentName: x.doc, partyName: x.party, riskLevel: x.risk })), page: { total: n, limit, offset } };
});
route.get("/finance/records/:id", { perm: "finance:read" }, async ({ ctx, db, params }) => {
  const [r] = await db.select().from(R).where(and(eq(R.id, params.id), eq(R.orgId, ctx.orgId))); if (!r) throw notFound("Record"); const d = await loadDoc(ctx, r.documentId!);
  return { data: { ...r, documentName: d.name, documentId: d.id } };
});
route.get("/finance/transactions", { perm: "finance:read" }, async ({ ctx, db, url }) => {
  const { p, limit, offset, q, sort, dir } = query(url); const T = schema.bankTransactions;
  const conds: (SQL | undefined)[] = [eq(T.orgId, ctx.orgId), sql`${T.recordId} IN (SELECT r.id FROM financial_records r JOIN documents d ON d.id = r.document_id WHERE ${docVisibleAs(ctx, "d")})`, p.get("recordId") ? eq(T.recordId, p.get("recordId")!) : undefined, q ? ilike(T.description, `%${q}%`) : undefined, p.get("category") ? eq(T.category, p.get("category")!) : undefined,
    p.get("flag") === "anomaly" ? eq(T.isAnomaly, true) : p.get("flag") === "duplicate" ? eq(T.isDuplicate, true) : p.get("flag") === "recurring" ? eq(T.isRecurring, true) : undefined, p.get("from") ? sql`${T.txnDate} >= ${p.get("from")}` : undefined, p.get("to") ? sql`${T.txnDate} <= ${p.get("to")}` : undefined,
    p.get("min") ? sql`greatest(${T.debit}, ${T.credit}) >= ${Number(p.get("min"))}` : undefined, p.get("max") ? sql`greatest(${T.debit}, ${T.credit}) <= ${Number(p.get("max"))}` : undefined, p.get("type") === "debit" ? sql`${T.debit} > 0` : p.get("type") === "credit" ? sql`${T.credit} > 0` : undefined];
  const col = (({ date: T.txnDate, description: T.description, debit: T.debit, credit: T.credit, balance: T.balance, category: T.category }) as unknown as Record<string, typeof T.txnDate>)[sort] ?? T.txnDate;
  const rows = await db.select().from(T).where(and(...conds)).orderBy(dir === "asc" ? asc(col) : desc(col), asc(T.rowIndex)).limit(limit).offset(offset);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(T).where(and(...conds));
  return { data: rows, page: { total: n, limit, offset } };
});
route.patch("/finance/transactions/:id", { perm: "finance:write" }, async ({ req, ctx, db, params }) => { const b = await body(req, z.object({ category: z.string().min(2).max(60) })); const [t] = await db.update(schema.bankTransactions).set({ category: b.category }).where(and(eq(schema.bankTransactions.id, params.id), eq(schema.bankTransactions.orgId, ctx.orgId))).returning(); if (!t) throw notFound("Transaction"); await audit(ctx, "finance.txn_recategorised", "bank_transaction", t.id, b); return { data: t }; });
route.get("/finance/ratios", { perm: "finance:read" }, async ({ ctx, url }) => { const p = url.searchParams; return { data: await ratiosForScope(ctx, { partyId: p.get("partyId"), loanId: p.get("loanId"), documentIds: p.get("documentIds")?.split(",").filter(Boolean) }) }; });
route.get("/finance/trends", { perm: "finance:read" }, async ({ ctx, db, url }) => {
  const mode = z.enum(["mom", "qoq", "yoy"]).parse(url.searchParams.get("mode") ?? "mom"); const party = url.searchParams.get("partyId");
  const rows = (await db.execute(sql`SELECT to_char(t.txn_date, 'YYYY-MM') m, sum(t.credit)::float inflow, sum(t.debit)::float outflow FROM bank_transactions t JOIN financial_records r ON r.id = t.record_id JOIN documents d ON d.id = r.document_id WHERE ${docVisibleAs(ctx, "d")} ${party ? sql`AND r.party_id = ${party}` : sql``} GROUP BY 1 ORDER BY 1`)).rows as { m: string; inflow: number; outflow: number }[];
  const key = (m: string) => mode === "qoq" ? `${m.slice(0, 4)}-Q${Math.ceil(Number(m.slice(5)) / 3)}` : m;
  const agg = new Map<string, { inflow: number; outflow: number }>(); for (const r of rows) { const k = key(r.m); const a = agg.get(k) ?? { inflow: 0, outflow: 0 }; a.inflow += r.inflow; a.outflow += r.outflow; agg.set(k, a); }
  const keys = [...agg.keys()].sort(); const prevOf = (k: string) => mode === "yoy" ? `${Number(k.slice(0, 4)) - 1}${k.slice(4)}` : keys[keys.indexOf(k) - 1];
  return { data: { mode, series: keys.map((k) => { const cur = agg.get(k)!, prev = prevOf(k) ? agg.get(prevOf(k)!) : undefined; return { period: k, inflow: Math.round(cur.inflow), outflow: Math.round(cur.outflow), net: Math.round(cur.inflow - cur.outflow), comparedTo: prev ? prevOf(k) : null, inflowChangePct: prev ? pctChange(cur.inflow, prev.inflow) : null, outflowChangePct: prev ? pctChange(cur.outflow, prev.outflow) : null }; }), note: mode === "yoy" ? "Year-over-year needs the same month in the prior year; periods without one show no change." : undefined } };
});

route.get("/finance/covenants", { perm: "finance:read" }, async ({ ctx, db }) => ({ data: await db.select({ c: schema.covenants, loan: schema.loanApplications.productType, borrower: schema.parties.name }).from(schema.covenants).leftJoin(schema.loanApplications, eq(schema.loanApplications.id, schema.covenants.loanId)).leftJoin(schema.parties, eq(schema.parties.id, schema.loanApplications.borrowerId)).where(eq(schema.covenants.orgId, ctx.orgId)).then((r) => r.map((x) => ({ ...x.c, loanProduct: x.loan, borrowerName: x.borrower }))) }));
route.post("/finance/covenants/evaluate", { perm: "finance:read" }, async ({ req, ctx }) => { const b = await body(req, z.object({ loanId: z.string().uuid().nullable().optional() }).default({})); const r = await evaluateCovenants(ctx, b.loanId); await audit(ctx, "finance.covenants_evaluated", "covenant", null, { count: r.length, breaches: r.filter((x) => x.status === "breach").length }); return { data: r }; });
route.post("/finance/covenants", { perm: "finance:write" }, async ({ req, ctx, db }) => { const b = await body(req, z.object({ loanId: z.string().uuid().nullable().optional(), name: z.string().min(2).max(120), metric: z.enum(["dscr", "debt_to_equity", "current_ratio", "interest_coverage", "quick_ratio"]), operator: z.enum([">=", "<=", ">", "<"]), threshold: z.number() })); const [c] = await db.insert(schema.covenants).values({ orgId: ctx.orgId, loanId: b.loanId ?? null, name: b.name, metric: b.metric, operator: b.operator, threshold: String(b.threshold) }).returning(); await audit(ctx, "covenant.created", "covenant", c.id); return { data: c }; });

route.get("/finance/loans", { perm: "finance:read" }, async ({ ctx, db, url }) => {
  const ws = url.searchParams.get("workspaceId") ?? ctx.workspaceId; const L = schema.loanApplications;
  const rows = await db.select({ l: L, borrower: schema.parties.name, decider: schema.users.name, docs: sql<number>`(SELECT count(*)::int FROM documents d WHERE d.loan_id = ${L.id} AND d.archived_at IS NULL)` }).from(L).leftJoin(schema.parties, eq(schema.parties.id, L.borrowerId)).leftJoin(schema.users, eq(schema.users.id, L.decidedBy)).where(and(eq(L.orgId, ctx.orgId), ws ? eq(L.workspaceId, ws) : undefined)).orderBy(desc(L.createdAt));
  return { data: rows.map((r) => ({ ...r.l, borrowerName: r.borrower, deciderName: r.decider, documents: r.docs })) };
});
route.post("/finance/loans", { perm: "finance:write" }, async ({ req, ctx, db }) => {
  const b = await body(req, z.object({ borrowerId: z.string().uuid(), productType: z.string().max(80), amountInr: z.number().positive(), tenorMonths: z.number().int().positive().max(600), workspaceId: z.string().uuid().nullable().optional() }));
  const [p] = await db.select().from(schema.parties).where(and(eq(schema.parties.id, b.borrowerId), eq(schema.parties.orgId, ctx.orgId))); if (!p) throw notFound("Borrower");
  const [l] = await db.insert(schema.loanApplications).values({ orgId: ctx.orgId, workspaceId: b.workspaceId ?? ctx.workspaceId, borrowerId: b.borrowerId, productType: b.productType, amountInr: String(b.amountInr), tenorMonths: b.tenorMonths }).returning(); await audit(ctx, "loan.created", "loan", l.id); return { data: l };
});
route.post("/finance/loans/:id/decision", { perm: "approvals:decide" }, async ({ req, ctx, db, params }) => {
  const b = await body(req, z.object({ decision: z.enum(["approved", "rejected", "referred"]), note: z.string().min(5).max(2000) }));
  const [l] = await db.select().from(schema.loanApplications).where(and(eq(schema.loanApplications.id, params.id), eq(schema.loanApplications.orgId, ctx.orgId))); if (!l) throw notFound("Loan application");
  await db.update(schema.loanApplications).set({ decision: b.decision, status: b.decision === "referred" ? "referred" : "decided", decidedBy: ctx.userId }).where(eq(schema.loanApplications.id, l.id));
  await audit(ctx, "loan.decision", "loan", l.id, { decision: b.decision, note: b.note, decidedBy: ctx.userId, method: "human" }); return { data: { ok: true, decidedBy: ctx.name } };
});
route.get("/finance/loans/:id/credit-memo", { perm: "finance:read" }, async ({ ctx, db, params, url }) => {
  const [l] = await db.select({ l: schema.loanApplications, borrower: schema.parties.name }).from(schema.loanApplications).leftJoin(schema.parties, eq(schema.parties.id, schema.loanApplications.borrowerId)).where(and(eq(schema.loanApplications.id, params.id), eq(schema.loanApplications.orgId, ctx.orgId))); if (!l) throw notFound("Loan application");
  const ratios = await ratiosForScope(ctx, l.l.borrowerId ? { partyId: l.l.borrowerId } : { loanId: l.l.id }); const cov = await evaluateCovenants(ctx, l.l.id); const cl = await checklistFor(ctx, "loan", l.l.id);
  const fnd = await db.select().from(schema.riskFindings).where(and(eq(schema.riskFindings.orgId, ctx.orgId), sql`${schema.riskFindings.documentId} IN (SELECT id FROM documents WHERE loan_id = ${l.l.id})`, sql`${schema.riskFindings.status} NOT IN ('accepted','resolved')`)).limit(20);
  const memo = { borrower: l.borrower, product: l.l.productType, amountInr: l.l.amountInr, tenorMonths: l.l.tenorMonths, status: l.l.status, decision: l.l.decision, ratios: ratios.ratios, unit: ratios.unit, covenants: cov.map((c) => ({ name: c.name, op: c.operator, threshold: c.threshold, value: c.value, status: c.status, note: c.note })), completeness: cl.completeness, missingDocs: cl.items.filter((i) => i.required && ["missing", "expired"].includes(i.status)).map((i) => i.label), findings: fnd.map((f) => ({ level: f.level, title: f.title, status: f.status })) };
  if (url.searchParams.get("format") !== "pdf") return { data: memo };
  const fmt = (v: number | null) => (v === null ? "Insufficient data" : String(v));
  const blocks: PdfBlock[] = [{ type: "title", text: `Credit memorandum: ${l.borrower ?? "Borrower"}` }, { type: "p", text: `Facility: ${l.l.productType ?? "-"}  |  Amount: INR ${l.l.amountInr}  |  Tenor: ${l.l.tenorMonths} months` }, { type: "p", text: "PREPARED BY SYSTEM FROM UPLOADED DOCUMENTS. It is an input to, not a substitute for, an authorised credit decision. All figures below are calculated deterministically." }, { type: "h", text: "Ratios" },
    ...memo.ratios.map((r) => ({ type: "p", text: `${r.name}: ${r.status === "ok" ? fmt(r.value) : r.status === "insufficient_data" ? "Insufficient data" : "Not applicable"}  (${r.formula})${r.assumption ? ` Assumption: ${r.assumption}` : ""}` }) as PdfBlock), { type: "h", text: "Covenants" },
    ...memo.covenants.map((c) => ({ type: "p", text: `${c.name} ${c.op} ${c.threshold}: ${c.status.toUpperCase()}${c.value !== null ? ` (value ${c.value})` : ""}${c.note ? ` - ${c.note}` : ""}` }) as PdfBlock), { type: "h", text: "Document completeness" }, { type: "p", text: `${memo.completeness}% complete.${memo.missingDocs.length ? ` Missing: ${memo.missingDocs.join(", ")}.` : ""}` }, { type: "h", text: "Open findings" },
    ...(memo.findings.length ? memo.findings.map((f) => ({ type: "p", text: `[${f.level}] ${f.title} (${f.status})` }) as PdfBlock) : [{ type: "p", text: "None." } as PdfBlock]), { type: "gap" }, { type: "p", text: `Decision: ${memo.decision ?? "Pending human decision"}` }];
  return new Response(new Uint8Array(await buildPdf(blocks, { footer: "Fortiv credit memorandum. Subject to authorised human decision." })), { headers: { "content-type": "application/pdf", "content-disposition": 'attachment; filename="credit-memo.pdf"' } });
});

route.get("/finance/reconciliation", { perm: "finance:read" }, async ({ ctx, db, url }) => { const ws = url.searchParams.get("workspaceId") ?? ctx.workspaceId; return { data: await db.select().from(schema.reconciliationRecords).where(and(eq(schema.reconciliationRecords.orgId, ctx.orgId), ws ? eq(schema.reconciliationRecords.workspaceId, ws) : undefined, url.searchParams.get("status") ? eq(schema.reconciliationRecords.status, url.searchParams.get("status")!) : undefined)).orderBy(desc(schema.reconciliationRecords.createdAt)) }; });
route.post("/finance/reconciliation", { perm: "finance:write" }, async ({ req, ctx, db }) => {
  const b = await body(req, z.object({ kind: z.string().max(40).default("manual"), reference: z.string().max(200), leftLabel: z.string().max(100), rightLabel: z.string().max(100), leftAmount: z.number(), rightAmount: z.number(), note: z.string().max(1000).optional() }));
  const diff = Math.abs(b.leftAmount - b.rightAmount) > 0.01; const [r] = await db.insert(schema.reconciliationRecords).values({ orgId: ctx.orgId, workspaceId: ctx.workspaceId, ...b, leftAmount: String(b.leftAmount), rightAmount: String(b.rightAmount), status: diff ? "exception" : "matched" }).returning(); await audit(ctx, "reconciliation.created", "reconciliation", r.id); return { data: r };
});
route.patch("/finance/reconciliation/:id", { perm: "finance:write" }, async ({ req, ctx, db, params }) => { const b = await body(req, z.object({ status: z.enum(["matched", "exception", "resolved", "written_off"]), note: z.string().max(1000).optional() })); await db.update(schema.reconciliationRecords).set({ status: b.status, note: b.note, resolvedBy: ["resolved", "written_off"].includes(b.status) ? ctx.userId : null }).where(and(eq(schema.reconciliationRecords.id, params.id), eq(schema.reconciliationRecords.orgId, ctx.orgId))); await audit(ctx, "reconciliation.updated", "reconciliation", params.id, b); return { data: { ok: true } }; });
route.post("/finance/reconciliation/auto", { perm: "finance:write" }, async ({ ctx }) => ({ data: { created: await autoReconcile(ctx, ctx.workspaceId) } }));
export { docTypeLabel, or };
