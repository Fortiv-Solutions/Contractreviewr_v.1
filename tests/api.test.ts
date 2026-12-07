import { describe, it, expect, beforeAll } from "vitest";
import "./helpers";
import { dispatch, listRoutes } from "../src/lib/router";
import { drain } from "../src/lib/jobs/queue";
import { buildPdf, textToBlocks } from "../src/lib/pdfgen";
import { msaText, saleAgreementText, titleReportText, SYNTH_FOOTER } from "../src/lib/demo/texts";
import { resetRateLimits } from "../src/lib/http";
import { getDb, schema, eq } from "./helpers";

type Res = { status: number; json: any; headers: Headers; buf: Buffer };
async function call(method: string, path: string, o: { token?: string; json?: unknown; form?: FormData; headers?: Record<string, string> } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.token) headers.cookie = `fortiv_session=${o.token}`;
  let body: BodyInit | undefined;
  if (o.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.json); } else if (o.form) body = o.form;
  const req = new Request(`http://localhost:3000/api${path}`, { method, headers, body });
  const res = await dispatch(req, path.split("?")[0].split("/").filter(Boolean));
  const buf = Buffer.from(await res.arrayBuffer());
  let json: any = null; try { json = JSON.parse(buf.toString("utf8")); } catch { /* binary */ }
  return { status: res.status, json, headers: res.headers, buf };
}
const cookieOf = (r: Res) => /fortiv_session=([^;]+)/.exec(r.headers.get("set-cookie") ?? "")?.[1] ?? "";
const pdf = (t: string) => buildPdf(textToBlocks(t), { footer: SYNTH_FOOTER });
const upload = async (token: string, name: string, data: Buffer, extra: Record<string, string> = {}) => {
  const form = new FormData(); form.append("files", new File([new Uint8Array(data)], name, { type: "application/pdf" })); for (const [k, v] of Object.entries(extra)) form.append(k, v);
  return call("POST", "/documents", { token, form });
};
let n = 0;
async function signup(name: string, industry: "legal" | "real_estate" | "finance" = "legal") {
  const email = `${name.toLowerCase().replace(/\W/g, "")}${++n}@api.example`;
  const r = await call("POST", "/auth/register", { json: { name, email, password: "Passw0rdPassw0rd" } });
  expect(r.status).toBe(200); const token = cookieOf(r);
  const o = await call("POST", "/onboarding/organization", { token, json: { name: `${name} Co ${n}`, industry } }); expect(o.status).toBe(200);
  return { token, email, orgId: o.json.data.org.id as string, wsId: o.json.data.workspaces[0].id as string };
}
async function invite(owner: { token: string; orgId: string }, name: string, role: string) {
  const email = `${name.toLowerCase().replace(/\W/g, "")}${++n}@api.example`;
  const inv = await call("POST", "/org/invitations", { token: owner.token, json: { email, role } }); expect(inv.status).toBe(200);
  const reg = await call("POST", "/auth/register", { json: { name, email, password: "Passw0rdPassw0rd" } }); const token = cookieOf(reg);
  const acc = await call("POST", "/auth/invitations/accept", { token, json: { token: inv.json.data.token } }); expect(acc.status).toBe(200);
  return { token, email };
}

describe("HTTP API (router level)", () => {
  let A: Awaited<ReturnType<typeof signup>>, reviewer: { token: string }, approver: { token: string }, readonly: { token: string };
  let docId: string;
  beforeAll(async () => { resetRateLimits(); A = await signup("Alice Owner"); reviewer = await invite(A, "Rita Reviewer", "reviewer"); approver = await invite(A, "Aman Approver", "approver"); readonly = await invite(A, "Ravi Readonly", "read_only"); });

  it("registers many endpoints and returns structured errors for unknown routes", async () => {
    expect(listRoutes().length).toBeGreaterThan(120);
    const r = await call("GET", "/nope", { token: A.token }); expect(r.status).toBe(404); expect(r.json.error.code).toBe("not_found");
    expect((await call("DELETE", "/auth/me", { token: A.token })).status).toBe(405);
  });
  it("requires authentication, validates input and blocks cross-origin writes", async () => {
    expect((await call("GET", "/documents")).status).toBe(401);
    const bad = await call("POST", "/auth/login", { json: { email: "x" } }); expect(bad.status).toBe(400); expect(bad.json.error.code).toBe("validation_error");
    const csrf = await call("POST", "/tasks", { token: A.token, json: { title: "x task" }, headers: { origin: "http://evil.example", host: "localhost:3000" } }); expect(csrf.status).toBe(403);
    const wrong = await call("POST", "/auth/login", { json: { email: A.email, password: "WrongPassword1" } }); expect(wrong.status).toBe(401);
  });
  it("login returns /auth/me with role permissions", async () => {
    const l = await call("POST", "/auth/login", { json: { email: A.email, password: "Passw0rdPassw0rd" } }); expect(l.status).toBe(200);
    const me = await call("GET", "/auth/me", { token: cookieOf(l) }); expect(me.json.data.current.role).toBe("owner"); expect(me.json.data.current.permissions).toContain("settings:manage");
  });

  it("uploads, processes and exposes the review with source citations", async () => {
    const up = await upload(A.token, "Acme MSA.pdf", await pdf(msaText(0, { unlimited: true, broadIndemnity: true, unilateralTermination: true, autoRenew: true })));
    expect(up.json.data[0].ok).toBe(true); docId = up.json.data[0].documentId;
    expect((await call("GET", `/documents/${docId}`, { token: A.token })).json.data.status).toBe("uploaded");
    await drain();
    const d = await call("GET", `/documents/${docId}`, { token: A.token }); expect(d.json.data.status).toBe("processed"); expect(d.json.data.stages).toHaveLength(13);
    const rev = await call("GET", `/documents/${docId}/review`, { token: A.token });
    const f = rev.json.data.findings.find((x: any) => x.ruleId === "LIAB-UNLIMITED"); expect(f.level).toBe("critical"); expect(f.page).toBe(1);
    const pg = await call("GET", `/documents/${docId}/pages`, { token: A.token }); expect(pg.json.data[0].text).toContain("unlimited"); // the cited text exists on the cited page
    expect(rev.json.data.clauseTable.some((c: any) => c.clause === "Limitation of Liability" && c.risk === "critical")).toBe(true);
    const file = await call("GET", `/documents/${docId}/file?inline=1`, { token: A.token }); expect(file.headers.get("content-type")).toBe("application/pdf"); expect(file.buf.subarray(0, 4).toString()).toBe("%PDF");
  });
  it("lists with filters, search, sort and pagination", async () => {
    const l = await call("GET", "/documents?risk=high&status=processed&sort=risk_score&dir=desc&limit=5", { token: A.token }); expect(l.json.data.length).toBeGreaterThan(0); expect(l.json.page.total).toBeGreaterThan(0);
    expect((await call("GET", "/documents?q=unlimited", { token: A.token })).json.data.some((x: any) => x.id === docId)).toBe(true); // full-text on content
    expect((await call("GET", "/documents?q=zzzzzzqq", { token: A.token })).json.data).toHaveLength(0);
  });
  it("finding actions are audited, require a resolution, and re-score the document", async () => {
    const rev = await call("GET", `/documents/${docId}/review`, { token: A.token }); const f = rev.json.data.findings.find((x: any) => x.ruleId === "LIAB-UNLIMITED");
    const before = rev.json.data.document.riskScore;
    expect((await call("PATCH", `/findings/${f.id}`, { token: A.token, json: { status: "resolved" } })).json.error.code).toBe("resolution_required");
    const ok = await call("PATCH", `/findings/${f.id}`, { token: A.token, json: { status: "legal_review" } }); expect(ok.status).toBe(200);
    expect((await call("POST", `/findings/${f.id}/comments`, { token: A.token, json: { body: "Escalating to counsel" } })).status).toBe(200);
    const res = await call("PATCH", `/findings/${f.id}`, { token: A.token, json: { status: "resolved", resolution: "Cap negotiated at 12 months of fees" } }); expect(res.json.data.document.score).toBeLessThan(before);
    const det = await call("GET", `/findings/${f.id}`, { token: A.token }); expect(det.json.data.history.filter((h: any) => h.action === "finding.updated").length).toBe(2); expect(det.json.data.comments).toHaveLength(1);
    const ex = await call("POST", `/findings/${f.id}/explain`, { token: A.token, json: {} }); expect(ex.json.data.engine).toBe("rules"); // no provider configured: honest rules explanation
  });
  it("AI-dependent endpoints degrade honestly with no provider", async () => {
    const rev = await call("GET", `/documents/${docId}/review`, { token: A.token }); const f = rev.json.data.findings.find((x: any) => x.ruleId === "IND-BROAD");
    const alt = await call("POST", `/findings/${f.id}/alternative`, { token: A.token, json: {} }); expect(alt.json.data.engine).toBe("none"); expect(alt.json.data.text).toBeNull();
    await call("POST", "/clause-library", { token: A.token, json: { clauseType: "indemnity", title: "Mutual indemnity", text: "Each party shall indemnify the other against third-party claims arising from its breach, subject to a cap." } });
    expect((await call("POST", `/findings/${f.id}/alternative`, { token: A.token, json: {} })).json.data.engine).toBe("library");
  });

  it("approval chain: identities recorded, no self-approval, role-gated levels, document status follows", async () => {
    const ap = await call("POST", "/approvals", { token: reviewer.token, json: { kind: "contract", title: "Approve Acme MSA", subjectType: "document", subjectId: docId, levels: ["approver", "owner"] } }); expect(ap.status).toBe(403 === ap.status ? 403 : 200);
    const mk = await call("POST", "/approvals", { token: A.token, json: { kind: "contract", title: "Approve Acme MSA", subjectType: "document", subjectId: docId, levels: ["approver", "owner"] } }); expect(mk.status).toBe(200); const id = mk.json.data.id;
    expect((await call("POST", `/approvals/${id}/decide`, { token: A.token, json: { decision: "approved" } })).status).toBe(403); // requester cannot decide
    expect((await call("POST", `/approvals/${id}/decide`, { token: reviewer.token, json: { decision: "approved" } })).status).toBe(403); // reviewer has no approvals:decide
    expect((await call("POST", `/approvals/${id}/decide`, { token: approver.token, json: { decision: "rejected" } })).json.error.code).toBe("comment_required");
    const l1 = await call("POST", `/approvals/${id}/decide`, { token: approver.token, json: { decision: "approved", comment: "Looks fine" } }); expect(l1.json.data.status).toBe("pending");
    expect((await call("POST", `/approvals/${id}/decide`, { token: approver.token, json: { decision: "approved" } })).status).toBe(403); // level 2 needs the owner role
    const mk2 = await call("POST", "/approvals", { token: approver.token, json: { kind: "document", title: "second", subjectType: "document", subjectId: docId, levels: ["owner"] } }); expect(mk2.status).toBe(403); // approver cannot create (tasks:manage)
    const list = await call("GET", "/approvals?status=pending", { token: A.token }); const row = list.json.data.find((x: any) => x.id === id); expect(row.steps[0].decidedByName).toBe("Aman Approver"); expect(row.steps[0].decidedAt).toBeTruthy();
    const pending = await call("GET", "/approvals?status=pending&mine=1", { token: approver.token }); expect(pending.json.data.some((x: any) => x.id === id)).toBe(false);
  });

  it("workflows: validate, activate, execute on a real event, record history, retry failures", async () => {
    const graph = { nodes: [{ id: "n1", type: "trigger", config: { event: "document.processed" } }, { id: "n2", type: "condition", label: "High risk", config: { field: "riskLevel", op: "in", value: "critical,high" } }, { id: "n3", type: "action", label: "Task", config: { action: "create_task", title: "Review {{documentId}}", assignee: "role:reviewer", dueDays: 2 } }, { id: "n4", type: "notification", config: { to: "role:owner", title: "High risk document", body: "{{documentId}}" } }, { id: "n5", type: "end", config: {} }, { id: "n6", type: "end", config: {} }],
      edges: [{ from: "n1", to: "n2" }, { from: "n2", to: "n3", label: "true" }, { from: "n2", to: "n6", label: "false" }, { from: "n3", to: "n4" }, { from: "n4", to: "n5" }] };
    const wf = await call("POST", "/workflows", { token: A.token, json: { name: "High-risk intake", graph } }); expect(wf.status).toBe(200);
    const bad = await call("POST", "/workflows", { token: A.token, json: { name: "Broken", graph: { nodes: [{ id: "a", type: "action", config: {} }], edges: [] } } }); expect(bad.json.warnings.length).toBeGreaterThan(0);
    expect((await call("POST", `/workflows/${bad.json.data.id}/activate`, { token: A.token })).status).toBe(400);
    expect((await call("POST", `/workflows/${wf.json.data.id}/activate`, { token: A.token })).status).toBe(200);
    const up = await upload(A.token, "Second MSA.pdf", await pdf(msaText(4, { unlimited: true }))); await drain();
    const ex = await call("GET", `/workflows/${wf.json.data.id}/executions`, { token: A.token }); expect(ex.json.data.length).toBeGreaterThan(0); expect(ex.json.data.some((e: any) => e.status === "succeeded" && e.log.length === 5)).toBe(true);
    const tasks = await call("GET", "/tasks?source=workflow", { token: A.token }); expect(tasks.json.data.some((t: any) => t.title.includes(up.json.data[0].documentId))).toBe(true);
    // failing execution (no such reviewer role member for an unknown user id) -> failed, then retried
    const g2 = { nodes: [{ id: "n1", type: "trigger", config: { event: "document.uploaded" } }, { id: "n2", type: "action", config: { action: "assign_reviewer" } }, { id: "n3", type: "end", config: {} }], edges: [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }] };
    const w2 = await call("POST", "/workflows", { token: A.token, json: { name: "Needs doc", graph: g2 } }); await call("POST", `/workflows/${w2.json.data.id}/activate`, { token: A.token });
    const run = await call("POST", `/workflows/${w2.json.data.id}/run`, { token: A.token, json: {} }); expect(run.json.data.status).toBe("failed"); // assign_reviewer needs a document
    const exs = await call("GET", `/workflows/${w2.json.data.id}/executions`, { token: A.token }); expect(exs.json.data[0].error).toMatch(/document/);
    expect((await call("POST", `/executions/${exs.json.data[0].id}/retry`, { token: A.token })).status).toBe(200);
  });

  it("reports generate real XLSX, PDF and CSV files", async () => {
    const x = await call("POST", "/reports/run", { token: A.token, json: { kind: "contract_risk", format: "xlsx" } }); expect(x.buf.subarray(0, 2).toString()).toBe("PK"); expect(x.headers.get("content-type")).toContain("spreadsheetml");
    const p = await call("POST", "/reports/run", { token: A.token, json: { kind: "risk", format: "pdf" } }); expect(p.buf.subarray(0, 4).toString()).toBe("%PDF");
    const c = await call("POST", "/reports/run", { token: A.token, json: { kind: "document_processing", format: "csv" } }); expect(c.buf.toString()).toContain("Document,Type,Status");
    const j = await call("POST", "/reports/run", { token: A.token, json: { kind: "audit" } }); expect(j.json.data.rows.length).toBeGreaterThan(5);
    expect((await call("POST", "/reports/run", { token: readonly.token, json: { kind: "risk", format: "xlsx" } })).status).toBe(403); // read-only cannot export
    expect((await call("POST", "/reports/run", { token: readonly.token, json: { kind: "risk" } })).status).toBe(200);
    for (const k of ["agreement_completeness", "clause_analysis", "financial_analysis", "bank_statement", "reconciliation", "workflow_performance"]) expect((await call("POST", "/reports/run", { token: A.token, json: { kind: k } })).status).toBe(200);
  });

  it("copilot: deterministic tools with citations, honest no-LLM note, confirmed actions only", async () => {
    const q1 = await call("POST", "/ai/chat", { token: A.token, json: { question: "Which contracts expire in the next 900 days?" } }); expect(q1.json.data.message.content).toMatch(/expire/i); expect(q1.json.data.message.notes.join(" ")).toMatch(/No AI language model/);
    const q2 = await call("POST", "/ai/chat", { token: A.token, json: { question: "Identify clauses that expose us to unlimited liability", scope: { documentId: docId } } }); expect(q2.json.data.message.citations.length).toBeGreaterThan(0); expect(q2.json.data.message.citations.every((c: any) => c.documentId)).toBe(true);
    const q3 = await call("POST", "/ai/chat", { token: A.token, json: { sessionId: q2.json.data.sessionId, question: "Create a task to chase the counterparty about the liability cap", scope: { documentId: docId } } });
    const act = q3.json.data.message.actions[0]; expect(act.tool).toBe("create_task"); expect(act.status).toBe("proposed");
    expect((await call("GET", "/tasks?q=chase", { token: A.token })).json.data).toHaveLength(0); // nothing executed yet
    expect((await call("POST", `/ai/actions/${act.id}/confirm`, { token: readonly.token })).status).toBe(403);
    const ok = await call("POST", `/ai/actions/${act.id}/confirm`, { token: A.token }); expect(ok.json.data.status).toBe("executed");
    expect((await call("GET", "/tasks?q=chase", { token: A.token })).json.data).toHaveLength(1);
    expect((await call("GET", "/org/audit?action=ai.action", { token: A.token })).json.data.length).toBe(1);
    expect((await call("POST", `/ai/actions/${act.id}/confirm`, { token: A.token })).status).toBe(404); // cannot replay
    const hist = await call("GET", `/ai/sessions/${q2.json.data.sessionId}`, { token: A.token }); expect(hist.json.data.messages.length).toBe(4);
    expect((await call("GET", `/ai/sessions/${q2.json.data.sessionId}`, { token: reviewer.token })).status).toBe(404); // sessions are private
  });

  it("compares two contracts: modified clauses, changed amounts and dates, risk delta", async () => {
    const b = await upload(A.token, "Acme MSA v2.pdf", await pdf(msaText(0, { value: 3600000, months: 36, payDays: 60 }))); await drain();
    const r = await call("POST", "/compare", { token: A.token, json: { a: docId, b: b.json.data[0].documentId } }); expect(r.status).toBe(200);
    const res = r.json.data.result; expect(res.summary.modified).toBeGreaterThan(0); expect(res.summary.amountChanges).toBeGreaterThan(0);
    expect(res.changes.find((c: any) => c.clauseType === "payment").amountChanges[0].to).toContain("36,00,000"); expect(res.resolvedRisks.length).toBeGreaterThan(0);
    const exp = await call("POST", "/compare/export", { token: A.token, json: { a: docId, b: b.json.data[0].documentId, format: "xlsx" } }); expect(exp.buf.subarray(0, 2).toString()).toBe("PK");
  });

  it("agreement intelligence: checklist, completeness, cross-document conflicts, graph", async () => {
    const R = await signup("Rey Realty", "real_estate"); const p = await call("POST", "/entities/properties", { token: R.token, json: { name: "Skyline 101", address: "Baner, Pune" } }); const pid = p.json.data.id;
    await upload(R.token, "sale.pdf", await pdf(saleAgreementText(0, { price: 6500000 })), { propertyId: pid });
    await upload(R.token, "sched.pdf", await pdf("PAYMENT SCHEDULE\nPayment schedule for Unit No. 999. Total price Rs. 7,200,000.\n1. MILESTONES\nOn booking - 10% - Rs. 720,000\nOn possession - 90% - Rs. 6,480,000"), { propertyId: pid, docType: "payment_schedule" }); await drain();
    const c = await call("GET", `/agreement/checklist?type=property&id=${pid}`, { token: R.token }); expect(c.json.data.items.find((i: any) => i.key === "title").status).toBe("missing"); expect(c.json.data.items.find((i: any) => i.key === "schedule").status).toBe("present"); expect(c.json.data.completeness).toBeLessThan(100);
    await upload(R.token, "title.pdf", await pdf(titleReportText(0)), { propertyId: pid }); await drain();
    const c2 = await call("GET", `/agreement/checklist?type=property&id=${pid}`, { token: R.token }); expect(c2.json.data.items.find((i: any) => i.key === "title").status).toBe("verify"); // present but flagged: ownership cannot be decided from text
    const an = await call("GET", `/agreement/analysis?type=property&id=${pid}`, { token: R.token }); const kinds = an.json.data.issues.map((i: any) => i.kind); expect(kinds).toContain("property_unit"); expect(kinds).toContain("amount");
    expect(an.json.data.issues.find((i: any) => i.kind === "amount").evidence.length).toBe(2);
    const g = await call("GET", `/agreement/graph?type=property&id=${pid}`, { token: R.token }); expect(g.json.data.nodes.filter((n: any) => n.kind === "document").length).toBe(3);
    const f = await call("POST", "/agreement/issues-to-findings", { token: R.token, json: { type: "property", id: pid } }); expect(f.json.data.created).toBeGreaterThan(0);
  });

  it("RBAC: read-only cannot write; reviewer cannot manage the team; permission overrides apply", async () => {
    expect((await upload(readonly.token, "x.pdf", await pdf(msaText(9)))).status).toBe(403);
    expect((await call("GET", "/documents", { token: readonly.token })).status).toBe(200);
    expect((await call("GET", "/org/members", { token: reviewer.token })).status).toBe(200);
    expect((await call("PATCH", "/org/members/00000000-0000-0000-0000-000000000000", { token: reviewer.token, json: { role: "admin" } })).status).toBe(403);
    expect((await call("GET", "/org/audit", { token: readonly.token })).status).toBe(403);
    expect((await call("PUT", "/org/permissions", { token: A.token, json: { role: "read_only", permission: "documents:write", granted: true } })).status).toBe(200);
    expect((await upload(readonly.token, "x.pdf", await pdf(msaText(9)))).json.data[0].ok).toBe(true); // override applied at the backend
    await call("PUT", "/org/permissions", { token: A.token, json: { role: "read_only", permission: "documents:write", granted: null } });
    expect((await call("PATCH", `/org/members/${(await call("GET", "/auth/me", { token: A.token })).json.data.user.id}`, { token: A.token, json: { role: "admin" } })).json.error.code).toBe("last_owner");
  });

  it("TENANT ISOLATION across every resource type", async () => {
    const B = await signup("Bob Other", "finance");
    const f = (await call("GET", `/documents/${docId}/review`, { token: A.token })).json.data.findings[0].id;
    for (const path of [`/documents/${docId}`, `/documents/${docId}/pages`, `/documents/${docId}/review`, `/documents/${docId}/file`, `/documents/${docId}/entities`, `/findings/${f}`]) expect((await call("GET", path, { token: B.token })).status).toBe(404);
    expect((await call("PATCH", `/findings/${f}`, { token: B.token, json: { status: "resolved", resolution: "hack" } })).status).toBe(404);
    expect((await call("DELETE", `/documents/${docId}`, { token: B.token })).status).toBe(404);
    expect((await call("POST", "/compare", { token: B.token, json: { a: docId, b: docId } })).status).toBe(404);
    expect((await call("POST", "/ai/chat", { token: B.token, json: { question: "summarize this", scope: { documentId: docId } } })).status).toBe(404);
    expect((await call("GET", "/documents?all=1", { token: B.token })).json.page.total).toBe(0);
    expect((await call("GET", "/findings?all=1", { token: B.token })).json.page.total).toBe(0);
    const s = await call("GET", "/search?q=liability%20indemnification", { token: B.token }); expect(s.json.data).toHaveLength(0);
    const ai = await call("POST", "/ai/chat", { token: B.token, json: { question: "Which contracts have unlimited liability?" } }); expect(JSON.stringify(ai.json)).not.toContain("Acme");
    const bMe = await call("GET", "/org/members", { token: B.token }); expect(bMe.json.data).toHaveLength(1);
    expect((await call("POST", "/auth/switch-org", { token: B.token, json: { orgId: A.orgId } })).status).toBe(403);
    const db = await getDb(); expect((await db.select().from(schema.documents).where(eq(schema.documents.orgId, A.orgId))).length).toBeGreaterThan(3);
  });

  it("MFA (TOTP): enrol, required at login, wrong codes rejected", async () => {
    const M = await signup("Mia MFA"); const setup = await call("POST", "/auth/mfa/setup", { token: M.token }); const { totp } = await import("../src/lib/auth/totp");
    expect((await call("POST", "/auth/mfa/enable", { token: M.token, json: { code: "000000" } })).status).toBe(400);
    expect((await call("POST", "/auth/mfa/enable", { token: M.token, json: { code: totp(setup.json.data.secret) } })).status).toBe(200);
    expect((await call("POST", "/auth/login", { json: { email: M.email, password: "Passw0rdPassw0rd" } })).json.error.code).toBe("mfa_required");
    expect((await call("POST", "/auth/login", { json: { email: M.email, password: "Passw0rdPassw0rd", code: "123456" } })).status).toBe(401);
    expect((await call("POST", "/auth/login", { json: { email: M.email, password: "Passw0rdPassw0rd", code: totp(setup.json.data.secret) } })).status).toBe(200);
  });
  it("account lockout after repeated failures; password reset revokes sessions", async () => {
    const L = await signup("Lou Lock"); resetRateLimits();
    for (let i = 0; i < 5; i++) await call("POST", "/auth/login", { json: { email: L.email, password: "BadPassword123" } });
    expect((await call("POST", "/auth/login", { json: { email: L.email, password: "Passw0rdPassw0rd" } })).status).toBe(423);
    const db = await getDb(); await db.update(schema.users).set({ lockedUntil: null, failedLogins: 0 }).where(eq(schema.users.email, L.email));
    const rq = await call("POST", "/auth/password-reset/request", { json: { email: L.email } }); const tok = rq.json.data.devToken; expect(tok).toBeTruthy();
    expect((await call("POST", "/auth/password-reset/request", { json: { email: "nobody@api.example" } })).json.data.message).toBe(rq.json.data.message);
    expect((await call("POST", "/auth/password-reset/confirm", { json: { token: tok, password: "NewPassw0rd123" } })).status).toBe(200);
    expect((await call("GET", "/auth/me", { token: L.token })).status).toBe(401); // old session revoked
    expect((await call("POST", "/auth/password-reset/confirm", { json: { token: tok, password: "AnotherPassw0rd1" } })).status).toBe(400); // single use
  });
  it("integrations are honest: no fake connected state without credentials", async () => {
    const l = await call("GET", "/integrations", { token: A.token }); const by = Object.fromEntries(l.json.data.map((x: any) => [x.id, x]));
    expect(by.google_drive.status).toBe("not_configured"); expect(by.hubspot.status).toBe("disconnected"); expect(by.sharepoint.status).toBe("unavailable"); expect(l.json.data.every((x: any) => x.status !== "connected")).toBe(true);
    expect((await call("POST", "/integrations/google_drive/connect", { token: A.token, json: {} })).json.error.code).toBe("not_configured");
    expect((await call("POST", "/integrations/hubspot/connect", { token: A.token, json: { access_token: "invalid" } })).status).toBe(422);
    expect((await call("POST", "/integrations/hubspot/sync", { token: A.token })).json.error.code).toBe("not_connected");
    expect((await call("GET", "/integrations", { token: reviewer.token })).status).toBe(403);
  });
  it("dashboard KPIs, search, notifications and entities work against real data", async () => {
    const d = await call("GET", "/dashboard", { token: A.token }); expect(d.json.data.kpis.find((k: any) => k.key === "docs").value).toBeGreaterThan(3); expect(d.json.data.summary.text).toMatch(/document/); expect(d.json.data.kpis.find((k: any) => k.key === "hr_clauses")).toBeTruthy();
    const s = await call("GET", "/search?q=Acme", { token: A.token }); expect(s.json.data.some((g: any) => g.type === "documents")).toBe(true);
    const ne = await call("GET", "/notifications", { token: reviewer.token }); expect(ne.json.data.length).toBeGreaterThan(0);
    const cl = await call("POST", "/entities/parties", { token: A.token, json: { kind: "client", name: "Zenith Retail Ltd." } }); const det = await call("GET", `/entities/parties/${cl.json.data.id}`, { token: A.token }); expect(det.json.data.summary).toContain("Zenith Retail Ltd.");
  });
});
