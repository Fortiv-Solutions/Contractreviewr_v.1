import { describe, it, expect, beforeAll } from "vitest";
import { makeOrg, addMember, docStatus, getDb, schema, eq } from "./helpers";
import { uploadDocument, addVersion } from "../src/lib/services/documents";
import { drain } from "../src/lib/jobs/queue";
import { buildPdf, textToBlocks } from "../src/lib/pdfgen";
import { msaText, saleAgreementText, SYNTH_FOOTER } from "../src/lib/demo/texts";
import { synthBankStatement, synthBalanceSheet } from "../src/lib/demo/finance";
import { searchChunks } from "../src/lib/search";
import { loadDoc } from "../src/lib/access";

const pdf = (t: string) => buildPdf(textToBlocks(t), { footer: SYNTH_FOOTER });

describe("document pipeline (embedded Postgres)", () => {
  let A: Awaited<ReturnType<typeof makeOrg>>;
  beforeAll(async () => { A = await makeOrg("Alice Legal", "legal"); });

  it("processes a PDF end to end with per-stage status, entities, clauses, findings and search", async () => {
    const { document } = await uploadDocument(A.ctx, { name: "Acme MSA.pdf", data: await pdf(msaText(0, { unlimited: true, autoRenew: true })) });
    expect((await docStatus(document.id)).doc.status).toBe("uploaded"); // not "processed" until the job really ran
    await drain();
    const { doc, stages } = await docStatus(document.id);
    expect(doc.status).toBe("processed"); expect(doc.docType).toBe("msa"); expect(doc.riskLevel).toBe("critical"); expect(doc.pageCount).toBeGreaterThan(0);
    expect(stages).toHaveLength(13); expect(stages.every((s) => ["succeeded", "skipped"].includes(s.status))).toBe(true);
    expect(doc.expiryDate).toBe("2027-03-04");
    const db = await getDb();
    const ents = await db.select().from(schema.extractedEntities).where(eq(schema.extractedEntities.documentId, document.id));
    expect(ents.find((e) => e.kind === "governing_law")?.verification).toBe("verified");
    const f = await db.select().from(schema.riskFindings).where(eq(schema.riskFindings.documentId, document.id));
    const unl = f.find((x) => x.ruleId === "LIAB-UNLIMITED")!; expect(unl.page).toBe(1); expect(unl.excerpt).toMatch(/unlimited/i); expect(unl.clauseId).toBeTruthy();
    const hits = await searchChunks(A.ctx, "unlimited liability cap");
    expect(hits[0]?.sourceId).toBe(document.id);
  });

  it("rejects duplicates, malformed files and legacy .doc at upload", async () => {
    const data = await pdf(msaText(3));
    await uploadDocument(A.ctx, { name: "dup.pdf", data });
    await expect(uploadDocument(A.ctx, { name: "dup2.pdf", data })).rejects.toMatchObject({ code: "duplicate" });
    await expect(uploadDocument(A.ctx, { name: "fake.pdf", data: Buffer.from("this is not a pdf") })).rejects.toMatchObject({ code: "invalid_file" });
    await expect(uploadDocument(A.ctx, { name: "old.doc", data: Buffer.from("d0cf11e0a1b11ae1", "hex") })).rejects.toMatchObject({ code: "unsupported_doc" });
  });

  it("blocks active-content PDFs in the security stage and never reports them processed", async () => {
    const bad = Buffer.concat([await pdf(msaText(4)), Buffer.from("\n1 0 obj << /JavaScript (app.alert(1)) >> endobj")]);
    const { document } = await uploadDocument(A.ctx, { name: "evil.pdf", data: bad });
    await drain();
    const { doc, stages } = await docStatus(document.id);
    expect(doc.status).toBe("failed"); expect(stages.find((s) => s.stage === "security")!.status).toBe("failed"); expect(stages.find((s) => s.stage === "security")!.error).toMatch(/active content/);
    expect(stages.find((s) => s.stage === "indexing")!.status).not.toBe("succeeded");
  });

  it("scanned PDFs without a text layer end in needs_review with an honest message", async () => {
    const { PDFDocument } = await import("pdf-lib");
    const d = await PDFDocument.create(); d.addPage([400, 400]);
    const { document } = await uploadDocument(A.ctx, { name: "scan.pdf", data: Buffer.from(await d.save()) });
    await drain();
    const { doc, stages } = await docStatus(document.id);
    expect(doc.status).toBe("needs_review"); expect(stages.find((s) => s.stage === "extraction")!.error).toMatch(/Scanned PDF/);
  });

  it("retries transient failures with backoff, then succeeds", async () => {
    const { document } = await uploadDocument(A.ctx, { name: "retry.pdf", data: await pdf(msaText(5)) });
    const db = await getDb();
    const [ver] = await db.select().from(schema.documentVersions).where(eq(schema.documentVersions.documentId, document.id));
    const { storage } = await import("../src/lib/storage");
    const real = await storage.get(ver.storageKey);
    await storage.delete(ver.storageKey); // transient fault: file temporarily missing
    await drain(1);
    let [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.type, "document.process")).orderBy(schema.jobs.createdAt).then((r) => r.filter((j) => (j.payload as { documentId: string }).documentId === document.id));
    expect(job.status).toBe("queued"); expect(job.attempts).toBe(1); expect(job.lastError).toBeTruthy();
    await storage.put(ver.storageKey, real);
    await new Promise((r) => setTimeout(r, 20)); await drain();
    [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, job.id));
    expect(job.status).toBe("succeeded"); expect((await docStatus(document.id)).doc.status).toBe("processed");
  });

  it("new versions reprocess the document", async () => {
    const { document } = await uploadDocument(A.ctx, { name: "v.pdf", data: await pdf(msaText(6)) }); await drain();
    await addVersion(A.ctx, document.id, { name: "v2.pdf", data: await pdf(msaText(6, { payDays: 90 })) }); await drain();
    const { doc } = await docStatus(document.id); expect(doc.currentVersion).toBe(2); expect(doc.status).toBe("processed");
  });

  it("ingests bank statements and balance sheets into queryable financial records", async () => {
    const F = await makeOrg("Fin Co", "finance");
    const bank = await uploadDocument(F.ctx, { name: "bank.csv", data: Buffer.from(synthBankStatement(1, { anomaly: true }).csv) });
    const bs = await uploadDocument(F.ctx, { name: "bs.pdf", data: await pdf(synthBalanceSheet(1)) });
    await drain();
    const db = await getDb();
    expect((await docStatus(bank.document.id)).doc.docType).toBe("bank_statement");
    const txns = await db.select().from(schema.bankTransactions).where(eq(schema.bankTransactions.orgId, F.org.id));
    expect(txns.length).toBeGreaterThan(50); expect(txns.some((t) => t.isAnomaly)).toBe(true);
    const recs = await db.select().from(schema.financialRecords).where(eq(schema.financialRecords.orgId, F.org.id));
    expect(recs.map((r) => r.kind).sort()).toEqual(["balance_sheet", "bank_statement"]);
    expect((await docStatus(bs.document.id)).doc.status).toBe("processed");
  });

  it("extracts loan covenants for monitoring", async () => {
    const F = await makeOrg("Lender Co", "finance");
    const { loanAgreementText } = await import("../src/lib/demo/texts");
    const { document } = await uploadDocument(F.ctx, { name: "loan.pdf", data: await pdf(loanAgreementText(1)) }); await drain();
    const db = await getDb();
    const cov = await db.select().from(schema.covenants).where(eq(schema.covenants.documentId, document.id));
    expect(cov.map((c) => c.metric).sort()).toEqual(["current_ratio", "debt_to_equity", "dscr"]);
    expect(cov.find((c) => c.metric === "dscr")).toMatchObject({ operator: ">=", threshold: "1.250000" });
  });

  it("TENANT ISOLATION: another organization cannot see, load or search these documents", async () => {
    const B = await makeOrg("Bob Realty", "real_estate");
    const mine = await uploadDocument(A.ctx, { name: "private.pdf", data: await pdf(msaText(7)) }); await drain();
    await expect(loadDoc(B.ctx, mine.document.id)).rejects.toMatchObject({ status: 404 });
    expect(await searchChunks(B.ctx, "liability indemnification confidentiality")).toHaveLength(0);
    const theirs = await uploadDocument(B.ctx, { name: "bob.pdf", data: await pdf(saleAgreementText(0)) }); await drain();
    expect((await searchChunks(A.ctx, "Developer Purchaser Sale Price")).every((h) => h.sourceId !== theirs.document.id)).toBe(true);
  });

  it("restricted documents are hidden from non-admin members unless shared", async () => {
    const reviewer = await addMember(A.org.id, "Rita Reviewer", "reviewer", A.workspaces[0].id);
    const { document } = await uploadDocument(A.ctx, { name: "secret.pdf", data: await pdf(msaText(8)), restricted: true }); await drain();
    await expect(loadDoc(reviewer.ctx, document.id)).rejects.toMatchObject({ status: 404 });
    expect((await searchChunks(reviewer.ctx, "liability")).every((h) => h.sourceId !== document.id)).toBe(true);
    const db = await getDb();
    await db.insert(schema.documentShares).values({ documentId: document.id, userId: reviewer.user.id, orgId: A.org.id, permission: "view" });
    expect((await loadDoc(reviewer.ctx, document.id)).id).toBe(document.id);
  });
});
