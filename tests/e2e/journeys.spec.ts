import { test, expect, type Page, type Browser } from "@playwright/test";
import { buildPdf, textToBlocks } from "../../src/lib/pdfgen";
import { msaText, saleAgreementText, SYNTH_FOOTER } from "../../src/lib/demo/texts";
import { synthBankStatement } from "../../src/lib/demo/finance";

const PW = "Passw0rdE2Etest";
const uid = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const pdf = async (t: string) => buildPdf(textToBlocks(t), { footer: SYNTH_FOOTER });

async function register(page: Page, name: string, email: string) {
  await page.goto("/register");
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(PW);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/onboarding/);
}
async function onboard(page: Page, industry: RegExp, org: string) {
  await page.getByRole("radio", { name: industry }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Organization name").fill(org);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Invite your team" })).toBeVisible();
}
async function newUser(browser: Browser) { const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }); return { ctx, page: await ctx.newPage() }; }

test("legal journey: register, onboard, upload, process, review with citations, findings, assignment, approval, report download", async ({ page, browser }) => {
  const id = uid(), email = `owner${id}@e2e.example`;
  await register(page, "Olivia Owner", email);
  await onboard(page, /Law firm/, `Olivia Legal ${id}`);
  // invite an approver from onboarding
  await page.getByLabel("Email").fill(`approver${id}@e2e.example`);
  await page.getByLabel("Role").selectOption("approver");
  await page.getByRole("button", { name: "Invite" }).click();
  const link = await page.locator("text=/accept-invite\\?token=/").first().innerText();
  await page.getByRole("button", { name: "Continue" }).click();
  // upload first document -> real processing
  await page.getByTestId("onboarding-file").setInputFiles({ name: "Acme MSA.pdf", mimeType: "application/pdf", buffer: await pdf(msaText(0, { unlimited: true, broadIndemnity: true, unilateralTermination: true, autoRenew: true })) });
  await expect(page.getByRole("heading", { name: "Your first analysis is ready" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Open the review" }).click();
  await expect(page).toHaveURL(/documents\/.+tab=findings/);
  const docUrl = page.url().split("?")[0];

  // extracted findings with traceable citations
  const finding = page.getByTestId("finding").filter({ hasText: "Potentially unlimited liability" });
  await expect(finding).toBeVisible();
  await finding.getByRole("button").first().click();
  await finding.getByRole("button", { name: "Show in document" }).click();
  await expect(page.locator("mark[data-hl]")).toContainText(/unlimited/i);
  await finding.getByRole("button", { name: "Legal review" }).click();
  await expect(page.getByText("Marked for legal review")).toBeVisible();

  // extracted data: verified vs missing are distinguished
  await page.getByRole("tab", { name: "Extracted data" }).click();
  const gov = page.getByRole("row").filter({ hasText: "Governing law" });
  await expect(gov).toContainText("India");
  await expect(gov).toContainText("Found in source");
  await gov.click();
  await expect(page.locator("mark[data-hl]")).toBeVisible();

  // the invited approver joins
  const B = await newUser(browser);
  await register(B.page, "Aman Approver", `approver${id}@e2e.example`);
  await B.page.goto(new URL(link).pathname + new URL(link).search);
  await B.page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(B.page).toHaveURL(/\/$/);

  // assign reviewer and request approval
  await page.goto(docUrl);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Assign reviewer" }).click();
  await page.getByRole("combobox", { name: "Reviewer", exact: true }).selectOption({ label: "Aman Approver" });
  await page.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(page.getByText("Reviewer assigned and notified")).toBeVisible();
  await page.getByRole("button", { name: "Request approval" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Request approval" }).click();
  await expect(page).toHaveURL(/tab=approvals/);

  // manual risk finding
  await page.goto("/risk");
  await page.getByRole("button", { name: "Add finding" }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Counterparty sanctions screening pending");
  await page.getByRole("textbox", { name: "Explanation", exact: true }).fill("Screening evidence not yet on file.");
  await page.getByRole("button", { name: "Add finding" }).last().click();
  await expect(page.getByText("Finding added")).toBeVisible();

  // approver decides; identity is recorded
  await B.page.goto("/tasks?tab=approvals");
  await B.page.getByRole("button", { name: "Approve" }).first().click();
  await B.page.getByRole("button", { name: "Record decision" }).click();
  await expect(B.page.getByText(/Decision recorded: approved/)).toBeVisible();
  await page.goto("/tasks?tab=approvals");
  await page.getByLabel("Status").selectOption("");
  await expect(page.getByText(/by Aman Approver/)).toBeVisible();
  await page.goto(docUrl);
  await expect(page.getByText("Review: approved")).toBeVisible();

  // generate and download a report
  await page.goto("/reports");
  await page.getByRole("button", { name: /Contract Risk/ }).click();
  await page.getByRole("button", { name: "Generate" }).click();
  await expect(page.getByText("Acme MSA").first()).toBeVisible();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Excel" }).first().click()]);
  expect(dl.suggestedFilename()).toMatch(/\.xlsx$/);
  const [dl2] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "PDF" }).first().click()]);
  expect(dl2.suggestedFilename()).toMatch(/\.pdf$/);
  await B.ctx.close();
});

test("real estate journey: property record, linked uploads, checklist completeness and conflicts", async ({ page }) => {
  const id = uid();
  await register(page, "Rhea Realty", `re${id}@e2e.example`);
  await onboard(page, /Real estate/, `Rhea Estates ${id}`);
  await page.goto("/entities/properties");
  await page.getByRole("button", { name: "Add" }).click();
  await page.getByLabel("Name").fill("Skyline Tower Unit 100");
  await page.getByLabel("Address").fill("Baner, Pune");
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("link", { name: "Skyline Tower Unit 100" }).click();
  await page.getByRole("button", { name: "Upload document" }).click();
  await page.getByTestId("file-input").setInputFiles([
    { name: "sale-agreement.pdf", mimeType: "application/pdf", buffer: await pdf(saleAgreementText(0, { forfeitPct: 20, noTitle: true, badSchedule: true })) },
    { name: "sale-agreement-revised.pdf", mimeType: "application/pdf", buffer: await pdf(saleAgreementText(0, { price: 9100000 })) },
  ]);
  await page.getByRole("button", { name: /Upload 2 files/ }).click();
  await expect(page.getByText("Queued for processing.").first()).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  // wait for real processing of both agreements before checking cross-document results
  await page.goto("/documents?type=agreements");
  await expect(page.locator("tr", { hasText: "sale-agreement" }).getByText("Processed")).toHaveCount(2, { timeout: 90_000 });
  await page.goto("/agreements");
  await expect(page.getByRole("listitem").filter({ hasText: "Title document or title report" })).toContainText("Missing");
  await page.getByRole("tab", { name: /Cross-document conflicts/ }).click();
  await expect(page.getByText("Conflicting financial values")).toBeVisible({ timeout: 30_000 });
  await page.goto("/documents?type=agreements");
  await page.getByRole("link", { name: "sale-agreement", exact: true }).click();
  await page.getByRole("tab", { name: /Findings/ }).click();
  await expect(page.getByText("High forfeiture of amounts paid")).toBeVisible();
});

test("finance journey: bank statement ingestion, flagged transactions, malformed upload rejected", async ({ page }) => {
  const id = uid();
  await register(page, "Farah Finance", `fin${id}@e2e.example`);
  await onboard(page, /Banking and finance/, `Farah Capital ${id}`);
  await page.goto("/documents");
  await page.getByRole("button", { name: "Upload" }).click();
  await page.getByTestId("file-input").setInputFiles([
    { name: "statement.csv", mimeType: "text/csv", buffer: Buffer.from(synthBankStatement(4, { anomaly: true, duplicate: true }).csv) },
    { name: "fake.pdf", mimeType: "application/pdf", buffer: Buffer.from("this is not really a pdf") },
  ]);
  await page.getByRole("button", { name: /Upload 2 files/ }).click();
  await expect(page.getByText(/does not match its ".pdf" extension/)).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("row").filter({ hasText: "statement" }).getByText("Processed")).toBeVisible({ timeout: 60_000 });
  await page.goto("/finance?tab=bank");
  await page.getByLabel("Flag").selectOption("anomaly");
  await expect(page.getByRole("cell", { name: /CASH WITHDRAWAL SELF CHEQUE/ })).toBeVisible();
  await expect(page.getByRole("cell", { name: /CASH WITHDRAWAL SELF CHEQUE/ }).locator("..")).toContainText("Unusual");
  await page.goto("/finance?tab=overview");
  await expect(page.getByText("Monthly cash flow across analysed statements")).toBeVisible();
});

test("RBAC and tenant isolation in the UI; command palette search", async ({ page, browser }) => {
  const id = uid();
  await register(page, "Iris Isolated", `iso${id}@e2e.example`);
  await onboard(page, /Law firm/, `Iris Co ${id}`);
  await page.getByLabel("Email").fill(`ro${id}@e2e.example`);
  await page.getByLabel("Role").selectOption("read_only");
  await page.getByRole("button", { name: "Invite" }).click();
  const link = await page.locator("text=/accept-invite\\?token=/").first().innerText();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByTestId("onboarding-file").setInputFiles({ name: "Private MSA.pdf", mimeType: "application/pdf", buffer: await pdf(msaText(3)) });
  await expect(page.getByRole("heading", { name: "Your first analysis is ready" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Open the review" }).click();
  const docUrl = page.url().split("?")[0];

  // command palette finds the document
  await page.keyboard.press("Control+k");
  await page.getByRole("textbox", { name: "Search", exact: true }).fill("Private");
  await expect(page.getByRole("option", { name: /Private MSA/ })).toBeVisible();
  await page.keyboard.press("Escape");

  // read-only member: can view, cannot upload
  const R = await newUser(browser);
  await register(R.page, "Ravi Readonly", `ro${id}@e2e.example`);
  await R.page.goto(new URL(link).pathname + new URL(link).search);
  await R.page.getByRole("button", { name: "Accept invitation" }).click();
  await R.page.waitForURL((u) => new URL(u).pathname === "/");
  await R.page.goto("/documents");
  await expect(R.page.getByRole("link", { name: "Private MSA" })).toBeVisible();
  await expect(R.page.getByRole("button", { name: "Upload", exact: true })).toHaveCount(0);
  await expect(R.page.getByRole("link", { name: "Settings" })).toHaveCount(0);

  // a different organization cannot open the document
  const O = await newUser(browser);
  await register(O.page, "Oscar Outsider", `out${id}@e2e.example`);
  await onboard(O.page, /Law firm/, `Outsider ${id}`);
  await O.page.goto(new URL(docUrl).pathname);
  await expect(O.page.getByText("This could not be loaded")).toBeVisible();
  await expect(O.page.getByText("Document not found")).toBeVisible();
  await R.ctx.close(); await O.ctx.close();
});
