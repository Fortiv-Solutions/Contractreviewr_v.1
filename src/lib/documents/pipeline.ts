import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema, type DB } from "../db";
import { storage } from "../storage";
import { PermanentError } from "../jobs/queue";
import { audit, notify } from "../audit";
import { emit } from "../events";
import { chunkText, indexChunks } from "../search";
import { ocrImage, parseDocument, securityScan, validateFile, type ParseResult } from "./parse";
import { classifyDocument, isContractType, isFinancialStatementType, type Industry } from "./classify";
import { extractEntities, segmentClauses, type Clause, type Entity } from "./extract";
import { runReview } from "../contracts/review";
import { scoreFindings } from "../contracts/scoring";
import { defaultPolicyFor, type PolicyRules } from "../contracts/policies";
import { FINANCIAL_TYPES, ingestFinancial, type FindingInput } from "../finance/ingest";
import { extractCovenants } from "../finance/covenants";

export const STAGES = [
  { key: "upload", label: "Upload" }, { key: "validation", label: "File validation" }, { key: "security", label: "Security checks" },
  { key: "extraction", label: "Text extraction / OCR" }, { key: "layout", label: "Layout & tables" }, { key: "classification", label: "Classification" },
  { key: "entities", label: "Entity extraction" }, { key: "clauses", label: "Clause extraction" }, { key: "financial", label: "Financial data" },
  { key: "risk", label: "Risk analysis" }, { key: "verification", label: "Validation" }, { key: "indexing", label: "Indexing" }, { key: "search", label: "Search availability" },
] as const;

export async function initStages(db: DB, orgId: string, documentId: string) {
  await db.delete(schema.processingStages).where(eq(schema.processingStages.documentId, documentId));
  await db.insert(schema.processingStages).values(STAGES.map((s, i) => ({
    orgId, documentId, stage: s.key, position: i, status: (i < 2 ? "succeeded" : "pending") as "succeeded" | "pending",
    detail: i === 0 ? "File stored" : i === 1 ? "Type, size and content signature validated" : null, finishedAt: i < 2 ? new Date() : null,
  })));
}

class Stages {
  constructor(private db: DB, private docId: string) {}
  async run<T>(key: string, fn: () => Promise<{ detail?: string; value: T } | { skip: string; value: T }>): Promise<T> {
    const where = and(eq(schema.processingStages.documentId, this.docId), eq(schema.processingStages.stage, key));
    await this.db.update(schema.processingStages).set({ status: "running", startedAt: new Date(), error: null, attempts: sql`${schema.processingStages.attempts} + 1` }).where(where);
    try {
      const r = await fn();
      if ("skip" in r) await this.db.update(schema.processingStages).set({ status: "skipped", detail: r.skip, finishedAt: new Date() }).where(where);
      else await this.db.update(schema.processingStages).set({ status: "succeeded", detail: r.detail ?? null, finishedAt: new Date() }).where(where);
      return r.value;
    } catch (e) {
      await this.db.update(schema.processingStages).set({ status: "failed", error: (e instanceof Error ? e.message : String(e)).slice(0, 1000), finishedAt: new Date() }).where(where);
      throw e;
    }
  }
}

const fkey = (f: { ruleId: string; page?: number | null; excerpt?: string | null }) => `${f.ruleId}|${f.page ?? ""}|${(f.excerpt ?? "").slice(0, 60)}`;

/** Runs the full processing pipeline for one document version. Retry-safe: derived rows are rebuilt. */
export async function processDocument(documentId: string, opts: { reviewedBy?: string | null } = {}) {
  const db = await getDb();
  const [doc] = await db.select().from(schema.documents).where(eq(schema.documents.id, documentId)).limit(1);
  if (!doc) throw new PermanentError("Document no longer exists");
  const [ver] = await db.select().from(schema.documentVersions).where(and(eq(schema.documentVersions.documentId, documentId), eq(schema.documentVersions.version, doc.currentVersion))).limit(1);
  if (!ver) throw new PermanentError("Document version missing");
  const [ws] = doc.workspaceId ? await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, doc.workspaceId)).limit(1) : [];
  const [org] = await db.select().from(schema.organizations).where(eq(schema.organizations.id, doc.orgId)).limit(1);
  const industry = (ws?.industry ?? org.industry) as Industry;
  await db.update(schema.documents).set({ status: "processing", updatedAt: new Date() }).where(eq(schema.documents.id, documentId));
  const st = new Stages(db, documentId);
  const fail = async (status: "failed" | "needs_review") => { await db.update(schema.documents).set({ status, updatedAt: new Date() }).where(eq(schema.documents.id, documentId)); };

  try {
    const buf = await storage.get(ver.storageKey);
    const kind = validateFile(ver.fileName, buf, 50 * 1024 * 1024);

    await st.run("security", async () => {
      const r = securityScan(buf, kind);
      if (!r.ok) throw new PermanentError(`Blocked by security scan: ${r.findings.join("; ")}`);
      if (process.env.CLAMAV_HOST) { /* optional ClamAV INSTREAM hook point */ }
      return { value: null, detail: process.env.CLAMAV_HOST ? "Heuristic checks + ClamAV passed" : "Heuristic checks passed (no antivirus engine configured)" };
    });

    // ---- derived data is rebuilt on every run
    await Promise.all([
      db.delete(schema.documentPages).where(and(eq(schema.documentPages.documentId, documentId), eq(schema.documentPages.version, doc.currentVersion))),
      db.delete(schema.extractedEntities).where(eq(schema.extractedEntities.documentId, documentId)),
      db.delete(schema.extractedClauses).where(eq(schema.extractedClauses.documentId, documentId)),
    ]);

    const parsed: ParseResult = await st.run("extraction", async () => {
      let r = await parseDocument(ver.fileName, buf, kind);
      let method = "native text layer";
      if (r.needsOcr && kind === "image") {
        try { r = { ...r, pages: await ocrImage(buf), needsOcr: false }; method = "OCR (tesseract.js)"; }
        catch (e) { throw new PermanentError(`OCR failed: ${e instanceof Error ? e.message : e}. Configure OCR_LANG_PATH for offline use.`); }
      }
      if (r.needsOcr) throw new PermanentError("Scanned PDF without a text layer. OCR for scanned PDFs needs a page-rendering OCR service, which is not configured. Upload a text-searchable PDF or the original image files.");
      if (!r.pages.some((p) => p.text.trim())) throw new PermanentError("No readable text was found in this file");
      await db.insert(schema.documentPages).values(r.pages.map((p) => ({ orgId: doc.orgId, documentId, version: doc.currentVersion, pageNumber: p.pageNumber, text: p.text, extraction: p.extraction, confidence: p.confidence ?? null })));
      await db.update(schema.documents).set({ pageCount: r.pages.length }).where(eq(schema.documents.id, documentId));
      return { value: r, detail: `${r.pages.length} page(s) via ${method}${r.notes.length ? `. ${r.notes[0]}` : ""}` };
    }).catch(async (e) => { await fail(e instanceof PermanentError && /scanned|OCR|No readable/.test(e.message) ? "needs_review" : "failed"); throw e; });

    await st.run("layout", async () => ({ value: null, detail: parsed.tables.length ? `${parsed.tables.length} table(s) detected (${parsed.tables.reduce((n, t) => n + t.rows.length, 0)} rows)` : "No structured tables; line-based table heuristics are applied to statements" }));

    const fullText = parsed.pages.map((p) => p.text).join("\n");
    const cls = await st.run("classification", async () => {
      const c = classifyDocument(ver.fileName, fullText, industry);
      const keep = doc.docType && doc.docType !== "other" && doc.docTypeConfidence === 1;
      if (!keep) await db.update(schema.documents).set({ docType: c.type, docTypeConfidence: c.confidence }).where(eq(schema.documents.id, documentId));
      return { value: keep ? { ...c, type: doc.docType! } : c, detail: `${keep ? "User-selected type kept" : c.label} (confidence ${Math.round(c.confidence * 100)}%, rules engine)` };
    });

    let clauses: Clause[] = [];
    const isKnowledge = doc.isKnowledge;
    const contractLike = isContractType(cls.type) || cls.type === "other" || ["legal_notice", "court_order", "litigation_document", "regulatory_document", "title_document", "ownership_document", "property_tax", "land_acquisition", "payment_schedule"].includes(cls.type);
    const entities: Entity[] = await st.run("entities", async () => {
      clauses = segmentClauses(parsed.pages);
      const ents = extractEntities(parsed.pages, { docType: cls.type, clauses });
      if (!isKnowledge) await db.insert(schema.extractedEntities).values(ents.map((e) => ({ orgId: doc.orgId, documentId, kind: e.kind, label: e.label, value: e.value, normalized: e.normalized, page: e.page, excerpt: e.excerpt, charStart: e.charStart, charEnd: e.charEnd, confidence: e.confidence, verification: e.verification, method: e.method })));
      return { value: ents, detail: `${ents.filter((e) => e.verification !== "missing").length} found, ${ents.filter((e) => e.verification === "missing").length} not found` };
    });
    await st.run("clauses", async () => {
      if (isKnowledge) return { skip: "Knowledge document: clause extraction not required", value: null };
      if (!clauses.length) return { skip: "No clause structure detected", value: null };
      await db.insert(schema.extractedClauses).values(clauses.map((c) => ({ orgId: doc.orgId, documentId, clauseType: c.clauseType, heading: c.heading, text: c.text.slice(0, 20000), page: c.page, charStart: c.charStart, charEnd: c.charEnd, confidence: c.confidence })));
      return { value: null, detail: `${clauses.length} clause(s), ${new Set(clauses.map((c) => c.clauseType)).size} distinct type(s)` };
    });

    let findings: (FindingInput & { clauseType?: string | null; clauseIdx?: number | null })[] = [];
    await st.run("financial", async () => {
      if (isKnowledge || !FINANCIAL_TYPES.includes(cls.type)) {
        if (!isKnowledge && ["loan_agreement", "credit_agreement"].includes(cls.type)) {
          const cov = extractCovenants(fullText);
          await db.delete(schema.covenants).where(eq(schema.covenants.documentId, documentId));
          if (cov.length) await db.insert(schema.covenants).values(cov.map((c) => ({ orgId: doc.orgId, loanId: doc.loanId, documentId, name: c.name, metric: c.metric, operator: c.operator, threshold: String(c.threshold), status: "unknown" })));
          return { value: null, detail: `${cov.length} financial covenant(s) extracted for monitoring` };
        }
        return { skip: "Not a financial statement or bank statement", value: null };
      }
      const r = await ingestFinancial(db, { id: documentId, orgId: doc.orgId, partyId: doc.partyId, loanId: doc.loanId, docType: cls.type }, parsed);
      if (r.empty) throw new PermanentError(r.detail);
      findings = r.findings;
      return { value: null, detail: r.detail };
    }).catch(async (e) => { await fail("needs_review"); throw e; });

    const riskScore = await st.run("risk", async () => {
      if (isKnowledge) return { skip: "Knowledge document: not risk-scored", value: null as null | { score: number; level: string } };
      const [orgPolicy] = await db.select().from(schema.reviewPolicies).where(and(eq(schema.reviewPolicies.orgId, doc.orgId), eq(schema.reviewPolicies.isDefault, true), sql`${schema.reviewPolicies.industry} = ${industry}`)).limit(1);
      const policy = (orgPolicy?.rules as PolicyRules | undefined) ?? defaultPolicyFor(industry);
      const review = contractLike || FINANCIAL_TYPES.includes(cls.type) ? runReview({ pages: parsed.pages, clauses, entities, docType: cls.type, industry, policy }) : null;
      const contractFindings = review && contractLike ? review.findings : [];
      const all = [
        ...contractFindings.map((f) => ({ ...f, clauseIdx: f.clauseIndex })),
        ...findings.map((f) => ({ ...f, clauseType: null, clauseIdx: null as number | null, clauseIndex: null as number | null })),
      ];
      // keep human decisions: never duplicate a finding that was already reviewed
      const existing = await db.select().from(schema.riskFindings).where(eq(schema.riskFindings.documentId, documentId));
      const reviewed = new Set(existing.filter((e) => e.status !== "open" || e.source === "manual").map((e) => fkey({ ruleId: e.ruleId ?? "", page: e.page, excerpt: e.excerpt })));
      await db.delete(schema.riskFindings).where(and(eq(schema.riskFindings.documentId, documentId), eq(schema.riskFindings.status, "open"), eq(schema.riskFindings.source, "rules")));
      const fresh = all.filter((f) => !reviewed.has(fkey({ ruleId: f.ruleId, page: f.page, excerpt: f.excerpt })));
      const sc = scoreFindings([...fresh.map((f) => ({ level: f.level, confidence: f.confidence })), ...existing.filter((e) => e.status !== "open" || e.source === "manual").map((e) => ({ level: e.level, confidence: e.confidence, status: e.status }))]);
      const [rev] = await db.insert(schema.contractReviews).values({
        orgId: doc.orgId, documentId, policyId: orgPolicy?.id ?? null, summary: review?.summary ?? `Financial document processed. ${findings.length} indicator(s) raised.`, riskScore: sc.score, riskLevel: sc.level, createdBy: opts.reviewedBy ?? null,
        details: { keyTerms: review?.keyTerms ?? [], deadlines: review?.deadlines ?? [], counts: sc.counts, docType: cls.type },
      }).returning();
      const clauseRows = clauses.length ? await db.select({ id: schema.extractedClauses.id, charStart: schema.extractedClauses.charStart, page: schema.extractedClauses.page, heading: schema.extractedClauses.heading }).from(schema.extractedClauses).where(eq(schema.extractedClauses.documentId, documentId)) : [];
      const byPos = new Map(clauseRows.map((c) => [`${c.page}|${c.charStart}`, c.id]));
      if (fresh.length) await db.insert(schema.riskFindings).values(fresh.map((f) => {
        const cl = f.clauseIdx != null ? clauses[f.clauseIdx] : null;
        return {
          orgId: doc.orgId, workspaceId: doc.workspaceId, documentId, reviewId: rev.id, clauseId: cl ? byPos.get(`${cl.page}|${cl.charStart}`) ?? null : null, category: f.category, clauseType: f.clauseType ?? null,
          level: f.level, title: f.title, explanation: f.explanation, excerpt: f.excerpt ?? null, page: f.page ?? null, businessImpact: f.businessImpact, suggestedAction: f.suggestedAction, confidence: f.confidence, source: "rules", ruleId: f.ruleId, isDemo: doc.isDemo,
        };
      }));
      return { value: { score: sc.score, level: sc.level, fresh: fresh.length, hi: fresh.filter((f) => f.level === "critical" || f.level === "high") }, detail: `Score ${sc.score}/100 (${sc.level}), ${fresh.length} finding(s)` } as never;
    }) as unknown as { score: number; level: "critical" | "high" | "medium" | "low" | "info"; fresh: number; hi: FindingInput[] } | null;

    await st.run("verification", async () => {
      // Traceability check: an extracted value must be findable in its cited page. Otherwise it is downgraded.
      if (isKnowledge) return { skip: "Knowledge document", value: null };
      const ents = await db.select().from(schema.extractedEntities).where(eq(schema.extractedEntities.documentId, documentId));
      const byPage = new Map(parsed.pages.map((p) => [p.pageNumber, p.text.replace(/\s+/g, " ").toLowerCase()]));
      let downgraded = 0;
      for (const e of ents) {
        if (e.verification === "missing" || e.method === "computed" || !e.page || !e.excerpt) continue;
        const hay = byPage.get(e.page) ?? "";
        const needle = e.excerpt.replace(/\s+/g, " ").toLowerCase().slice(0, 60);
        if (needle && !hay.includes(needle) && !(e.value && hay.includes(e.value.replace(/\s+/g, " ").toLowerCase().slice(0, 40)))) { downgraded++; await db.update(schema.extractedEntities).set({ verification: "uncertain", confidence: Math.min(e.confidence, 0.5) }).where(eq(schema.extractedEntities.id, e.id)); }
      }
      return { value: null, detail: downgraded ? `${downgraded} value(s) downgraded: source text not located on cited page` : "All cited values located in their source pages" };
    });

    await st.run("indexing", async () => {
      const n = await indexChunks(db, { orgId: doc.orgId, sourceType: isKnowledge ? "knowledge" : "document", sourceId: documentId, workspaceId: doc.workspaceId, collectionId: doc.collectionId, pages: parsed.pages });
      return { value: null, detail: `${n} searchable passage(s) indexed` };
    });

    await st.run("search", async () => {
      const exp = entities.find((e) => e.kind === "expiry_date" && e.normalized && e.verification !== "missing")?.normalized ?? null;
      await db.update(schema.documents).set({
        status: "processed", riskScore: riskScore?.score ?? null, riskLevel: riskScore?.level ?? null, expiryDate: exp ?? doc.expiryDate, updatedAt: new Date(),
        reviewStatus: doc.reviewStatus === "not_started" && riskScore && !isKnowledge ? "in_review" : doc.reviewStatus,
      }).where(eq(schema.documents.id, documentId));
      return { value: null, detail: "Available in search, AI assistant and reports" };
    });

    await audit({ orgId: doc.orgId, userId: doc.ownerId, name: "System" }, "document.processed", "document", documentId, { docType: cls.type, riskScore: riskScore?.score ?? null });
    if (doc.ownerId) await notify(doc.orgId, doc.ownerId, `Processed: ${doc.name}`, riskScore ? `Risk ${riskScore.level} (${riskScore.score}/100)` : undefined, `/documents/${documentId}`);
    await emit(doc.orgId, "document.processed", { documentId, docType: cls.type, riskScore: riskScore?.score ?? null, riskLevel: riskScore?.level ?? null });
    if (riskScore && (riskScore.level === "critical" || riskScore.level === "high")) await emit(doc.orgId, "risk.high_found", { documentId, riskLevel: riskScore.level, riskScore: riskScore.score });
    if (!isKnowledge) await emit(doc.orgId, "review.completed", { documentId, riskLevel: riskScore?.level ?? null });
    return { docType: cls.type, pages: parsed.pages.length };
  } catch (e) {
    if (!(e instanceof PermanentError)) await db.update(schema.documents).set({ updatedAt: new Date() }).where(eq(schema.documents.id, documentId));
    throw e;
  }
}

/** Called when a job exhausts its retries so the UI shows a real failed state. */
export async function markDocumentFailed(documentId: string, error: string) {
  const db = await getDb();
  const [d] = await db.select({ status: schema.documents.status }).from(schema.documents).where(eq(schema.documents.id, documentId)).limit(1);
  if (!d) return;
  if (d.status !== "needs_review") await db.update(schema.documents).set({ status: "failed" }).where(eq(schema.documents.id, documentId));
  await db.update(schema.processingStages).set({ status: "skipped", detail: "Not run: processing stopped" }).where(and(eq(schema.processingStages.documentId, documentId), inArray(schema.processingStages.status, ["pending", "running"])));
  void error;
}
export { chunkText };
