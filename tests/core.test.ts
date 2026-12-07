import { describe, it, expect } from "vitest";
import { scoreFindings, bandForScore } from "../src/lib/contracts/scoring";
import { can, ROLE_PERMISSIONS } from "../src/lib/auth/permissions";
import { hashPassword, verifyPassword, passwordProblems } from "../src/lib/auth/password";
import { findDates, termEnd, addMonths, daysBetween } from "../src/lib/dates";
import { buildPdf, textToBlocks } from "../src/lib/pdfgen";
import { msaText, ndaText, saleAgreementText, leaseText, loanAgreementText, SYNTH_FOOTER } from "../src/lib/demo/texts";
import { parseDocument, validateFile, securityScan } from "../src/lib/documents/parse";
import { classifyDocument } from "../src/lib/documents/classify";
import { segmentClauses, extractEntities } from "../src/lib/documents/extract";
import { runReview } from "../src/lib/contracts/review";

async function review(text: string, name: string, industry: "legal" | "real_estate" | "finance") {
  const pdf = await buildPdf(textToBlocks(text), { footer: SYNTH_FOOTER });
  const parsed = await parseDocument(name, pdf, validateFile(name, pdf, 1e7));
  const cls = classifyDocument(name, parsed.pages.map((p) => p.text).join("\n"), industry);
  const clauses = segmentClauses(parsed.pages), entities = extractEntities(parsed.pages, { docType: cls.type, clauses });
  return { cls, clauses, entities, rev: runReview({ pages: parsed.pages, clauses, entities, docType: cls.type, industry }) };
}
const ids = (r: { rev: { findings: { ruleId: string }[] } }) => r.rev.findings.map((f) => f.ruleId);

describe("risk scoring methodology fortiv-risk-v1", () => {
  it("weights by level and confidence", () => {
    expect(scoreFindings([{ level: "high", confidence: 1 }]).score).toBe(20);
    expect(scoreFindings([{ level: "high", confidence: 0 }]).score).toBe(10);
    expect(scoreFindings([{ level: "info", confidence: 1 }]).score).toBe(0);
  });
  it("caps at 100 and bands correctly", () => {
    expect(scoreFindings(Array(5).fill({ level: "critical", confidence: 1 })).score).toBe(100);
    expect([70, 45, 20, 1, 0].map(bandForScore)).toEqual(["critical", "high", "medium", "low", "info"]);
  });
  it("floor rule: a critical finding is never rated below high", () => {
    expect(scoreFindings([{ level: "critical", confidence: 0 }]).level).toBe("high");
    expect(scoreFindings([{ level: "high", confidence: 0 }]).level).toBe("medium");
  });
  it("accepted/resolved findings stop contributing", () => {
    expect(scoreFindings([{ level: "critical", confidence: 1, status: "resolved" }, { level: "low", confidence: 1, status: "accepted" }]).score).toBe(0);
  });
});

describe("permissions", () => {
  it("read-only cannot write, approver can decide", () => {
    expect(can("read_only", "documents:write")).toBe(false); expect(can("read_only", "documents:read")).toBe(true);
    expect(can("approver", "approvals:decide")).toBe(true); expect(can("standard", "approvals:decide")).toBe(false);
  });
  it("owner holds everything; overrides apply per role", () => {
    expect(can("owner", "settings:manage")).toBe(true);
    expect(can("standard", "reports:export", [{ role: "standard", permission: "reports:export", granted: true }])).toBe(true);
    expect(can("reviewer", "documents:write", [{ role: "reviewer", permission: "documents:write", granted: false }])).toBe(false);
  });
  it("every role has a defined set", () => expect(Object.keys(ROLE_PERMISSIONS)).toHaveLength(11));
});

describe("passwords", () => {
  it("hash/verify round trip, salted", () => {
    const h = hashPassword("Str0ngPassw0rd");
    expect(verifyPassword("Str0ngPassw0rd", h)).toBe(true); expect(verifyPassword("nope", h)).toBe(false); expect(h).not.toBe(hashPassword("Str0ngPassw0rd"));
  });
  it("policy", () => { expect(passwordProblems("short")).not.toHaveLength(0); expect(passwordProblems("LongEnough1")).toHaveLength(0); });
});

describe("date arithmetic", () => {
  it("parses common formats", () => {
    expect(findDates("made on 5 March 2025").map((d) => d.iso)).toEqual(["2025-03-05"]);
    expect(findDates("March 5th, 2025")[0].iso).toBe("2025-03-05"); expect(findDates("05/03/2025")[0].iso).toBe("2025-03-05"); expect(findDates("31 February 2025")).toHaveLength(0);
  });
  it("term end is the day before the anniversary; month-end safe", () => {
    expect(termEnd("2025-03-05", 24)).toBe("2027-03-04"); expect(addMonths("2025-01-31", 1)).toBe("2025-02-28"); expect(daysBetween("2025-01-01", "2025-03-01")).toBe(59);
  });
});

describe("file validation and security", () => {
  it("rejects wrong magic bytes, empty, oversized and unsupported types", () => {
    expect(() => validateFile("a.pdf", Buffer.from("not a pdf"), 1e6)).toThrow(/does not match/);
    expect(() => validateFile("a.pdf", Buffer.alloc(0), 1e6)).toThrow(/empty/);
    expect(() => validateFile("a.exe", Buffer.from("MZ"), 1e6)).toThrow(/Unsupported/);
    expect(() => validateFile("a.txt", Buffer.alloc(2000000, 65), 1e6)).toThrow(/limit/);
    expect(() => validateFile("a.txt", Buffer.from([65, 0, 66]), 1e6)).toThrow(/binary/);
  });
  it("flags active PDF content and the EICAR test signature", () => {
    expect(securityScan(Buffer.from("%PDF-1.4 /JavaScript (alert)"), "pdf").ok).toBe(false);
    expect(securityScan(Buffer.from("X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"), "txt").ok).toBe(false);
    expect(securityScan(Buffer.from("%PDF-1.4 hello"), "pdf").ok).toBe(true);
  });
});

describe("contract intelligence on real generated PDFs", () => {
  it("flags unlimited liability, broad indemnity, unilateral termination, auto-renewal with page citations", async () => {
    const r = await review(msaText(0, { unlimited: true, broadIndemnity: true, unilateralTermination: true, autoRenew: true, payDays: 90 }), "msa.pdf", "legal");
    expect(r.cls.type).toBe("msa");
    expect(ids(r)).toEqual(expect.arrayContaining(["LIAB-UNLIMITED", "IND-BROAD", "TERM-UNILATERAL", "AUTO-RENEW", "PAY-LONG"]));
    const f = r.rev.findings.find((x) => x.ruleId === "LIAB-UNLIMITED")!;
    expect(f.level).toBe("critical"); expect(f.page).toBeGreaterThan(0); expect(f.excerpt).toMatch(/unlimited/i);
    expect(r.rev.level).toBe("critical");
  });
  it("a balanced MSA produces no critical findings", async () => {
    const r = await review(msaText(1, { payDays: 30 }), "msa.pdf", "legal");
    expect(r.rev.counts.critical).toBe(0); expect(ids(r)).not.toContain("LIAB-UNLIMITED"); expect(ids(r)).not.toContain("TERM-UNILATERAL");
  });
  it("extracts parties, dates, value, law and computes expiry from the term", async () => {
    const r = await review(msaText(0, { months: 24 }), "msa.pdf", "legal"), e = (k: string) => r.entities.find((x) => x.kind === k)!;
    expect(e("parties").value).toMatch(/Aster Logistics Pvt\. Ltd\./); expect(e("effective_date").normalized).toBe("2025-03-05");
    expect(e("expiry_date").normalized).toBe("2027-03-04"); expect(e("expiry_date").method).toBe("computed"); expect(e("governing_law").value).toBe("India"); expect(e("contract_value").normalized).toBe("INR 2400000");
  });
  it("reports missing governing law as missing, not as a verified value", async () => {
    const r = await review(msaText(2, { govLaw: false }), "msa.pdf", "legal");
    expect(r.entities.find((x) => x.kind === "governing_law")!.verification).toBe("missing"); expect(ids(r)).toContain("GOVLAW-MISSING");
  });
  it("missing liability clause is flagged as absence of evidence", async () => {
    const r = await review(msaText(2, { noLiability: true }), "msa.pdf", "legal");
    const f = r.rev.findings.find((x) => x.ruleId === "MISSING:liability")!; expect(f.explanation).toMatch(/absence of evidence/); expect(f.confidence).toBeLessThan(0.8);
  });
  it("NDA with perpetual confidentiality", async () => { const r = await review(ndaText(0, { perpetual: true }), "nda.pdf", "legal"); expect(r.cls.type).toBe("nda"); expect(ids(r)).toContain("CONF-PERPETUAL"); });
  it("real estate: forfeiture, missing delay remedy, missing title evidence, bad schedule", async () => {
    const r = await review(saleAgreementText(0, { forfeitPct: 20, noDelayRemedy: true, noTitle: true, badSchedule: true }), "sale.pdf", "real_estate");
    expect(r.cls.type).toBe("sale_purchase_agreement");
    expect(ids(r)).toEqual(expect.arrayContaining(["RE-FORFEIT", "RE-POSSESSION-REMEDY", "RE-TITLE-EVIDENCE", "RE-PAYMENT-SUM", "RE-FORCE-EXTENSION"]));
    const clean = await review(saleAgreementText(1), "sale.pdf", "real_estate");
    expect(ids(clean)).not.toContain("RE-FORFEIT"); expect(ids(clean)).not.toContain("RE-PAYMENT-SUM"); expect(ids(clean)).not.toContain("RE-TITLE-EVIDENCE");
  });
  it("lease escalation and lock-in", async () => {
    const r = await review(leaseText(0, { escalation: 15, lockIn: 48 }), "lease.pdf", "real_estate");
    expect(r.cls.type).toBe("lease_agreement"); expect(ids(r)).toEqual(expect.arrayContaining(["RE-ESCALATION", "RE-LOCKIN"]));
  });
  it("loan agreement: personal guarantee, prepayment, cross-default, MAC", async () => {
    const r = await review(loanAgreementText(0, { personalGuarantee: true }), "loan.pdf", "finance");
    expect(r.cls.type).toBe("loan_agreement"); expect(ids(r)).toEqual(expect.arrayContaining(["FIN-PERSONAL-GUARANTEE", "FIN-PREPAY", "FIN-CROSS-DEFAULT", "FIN-MAC"]));
  });
});
