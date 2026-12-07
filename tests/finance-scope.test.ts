import { describe, it, expect } from "vitest";
import { makeOrg, getDb, schema } from "./helpers";
import { uploadDocument } from "../src/lib/services/documents";
import { drain } from "../src/lib/jobs/queue";
import { buildPdf, textToBlocks } from "../src/lib/pdfgen";
import { synthBalanceSheet, synthProfitLoss } from "../src/lib/demo/finance";
import { ratiosForScope } from "../src/lib/services/finance";

describe("financial figures are never mixed across entities", () => {
  it("without a scope, ratios use one entity's statements only", async () => {
    const F = await makeOrg("Mix Check", "finance");
    const db = await getDb();
    const [a, b] = await db.insert(schema.parties).values([{ orgId: F.org.id, kind: "borrower", name: "Alpha Ltd." }, { orgId: F.org.id, kind: "borrower", name: "Beta Ltd." }]).returning();
    await uploadDocument(F.ctx, { name: "alpha-bs.pdf", data: await buildPdf(textToBlocks(synthBalanceSheet(1))), partyId: a.id });
    await drain();
    await uploadDocument(F.ctx, { name: "beta-pl.pdf", data: await buildPdf(textToBlocks(synthProfitLoss(2))), partyId: b.id });
    await drain();
    const unscoped = await ratiosForScope(F.ctx, {});
    expect(unscoped.records).toBe(1);
    // Beta's P&L must not be combined with Alpha's balance sheet: ROA needs both, so it is insufficient for either entity alone.
    expect(unscoped.ratios.find((r) => r.key === "roa")!.status).toBe("insufficient_data");
    const alpha = await ratiosForScope(F.ctx, { partyId: a.id });
    expect(alpha.ratios.find((r) => r.key === "current_ratio")!.status).toBe("ok");
    expect(alpha.ratios.find((r) => r.key === "net_margin")!.status).toBe("insufficient_data");
    const beta = await ratiosForScope(F.ctx, { partyId: b.id });
    expect(beta.ratios.find((r) => r.key === "net_margin")!.status).toBe("ok");
    expect(beta.ratios.find((r) => r.key === "current_ratio")!.status).toBe("insufficient_data");
  });
});
