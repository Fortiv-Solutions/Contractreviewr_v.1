import { test, expect } from "@playwright/test";

const PW = "Passw0rdE2Etest";
const ROUTES = ["/", "/ai", "/documents", "/contracts", "/agreements", "/compare", "/clauses", "/finance", "/finance?tab=bank", "/finance?tab=statements", "/finance?tab=loans", "/finance?tab=covenants", "/finance?tab=reconciliation", "/risk", "/risk?tab=overview", "/risk?tab=deadlines", "/risk?tab=policies", "/workflows", "/knowledge", "/reports", "/tasks", "/tasks?tab=approvals", "/integrations", "/team", "/team?tab=permissions", "/team?tab=audit", "/team?tab=invitations", "/settings", "/entities/matters", "/entities/parties?kind=client", "/entities/properties", "/entities/parties?kind=borrower"];
const ERROR_TEXT = ["This could not be loaded", "Something went wrong", "Application error", "Unhandled Runtime Error"];

test("every route renders without error states in every workspace", async ({ page }) => {
  const id = `${Date.now()}`;
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));

  await page.goto("/register");
  await page.getByLabel("Full name").fill("Sweep Owner");
  await page.getByLabel("Work email").fill(`sweep${id}@e2e.example`);
  await page.getByLabel("Password").fill(PW);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/onboarding/);
  await page.getByRole("radio", { name: /Law firm/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Organization name").fill(`Sweep Org ${id}`);
  for (const label of ["Real estate", "Banking and finance"]) await page.getByRole("checkbox", { name: label }).check();
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Invite your team" })).toBeVisible();

  const me = await page.evaluate(async () => (await (await fetch("/api/auth/me")).json()).data);
  const workspaces: { id: string; name: string }[] = me.workspaces;
  expect(workspaces.length).toBe(3);

  for (const ws of workspaces) {
    await page.evaluate(async (workspaceId) => { await fetch("/api/auth/switch-workspace", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspaceId }) }); }, ws.id);
    for (const route of ROUTES) {
      await page.goto(route);
      await page.waitForLoadState("networkidle").catch(() => {});
      const text = await page.locator("body").innerText();
      for (const e of ERROR_TEXT) if (text.includes(e)) problems.push(`[${ws.name}] ${route} shows "${e}"`);
    }
  }
  expect(problems, problems.join("\n")).toEqual([]);
});
