import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "../db";
import { audit, notify } from "../audit";
import { enqueue } from "../jobs/queue";
import { addDays, today } from "../dates";

export type NodeType = "trigger" | "condition" | "ai" | "approval" | "action" | "notification" | "end";
export type WfNode = { id: string; type: NodeType; label?: string; config: Record<string, unknown> };
export type WfEdge = { from: string; to: string; label?: "true" | "false" };
export type Graph = { nodes: WfNode[]; edges: WfEdge[] };
export type LogEntry = { nodeId: string; type: string; label?: string; status: "ok" | "failed" | "waiting" | "skipped"; at: string; output?: unknown; error?: string };

export const TRIGGERS = [
  { value: "document.uploaded", label: "Document uploaded" }, { value: "document.processed", label: "Document processed" }, { value: "review.completed", label: "Contract review completed" },
  { value: "risk.high_found", label: "High-risk document identified" }, { value: "contract.expiring", label: "Contract approaching expiry" }, { value: "document.missing_docs", label: "Missing document detected" },
  { value: "approval.requested", label: "Approval requested" }, { value: "finance.exception", label: "Financial exception identified" },
];
export const ACTIONS = ["assign_reviewer", "create_task", "update_status", "generate_report", "escalate", "trigger_workflow"] as const;

export function validateGraph(g: Graph): string[] {
  const errs: string[] = [];
  const ids = new Set(g.nodes.map((n) => n.id));
  if (ids.size !== g.nodes.length) errs.push("Node ids must be unique");
  const triggers = g.nodes.filter((n) => n.type === "trigger");
  if (triggers.length !== 1) errs.push("A workflow needs exactly one trigger node");
  if (!g.nodes.some((n) => n.type === "end")) errs.push("A workflow needs at least one end node");
  for (const e of g.edges) if (!ids.has(e.from) || !ids.has(e.to)) errs.push(`Edge ${e.from} -> ${e.to} points to a missing node`);
  for (const n of g.nodes) {
    if (n.type === "condition" && !(n.config.field && n.config.op)) errs.push(`Condition "${n.label ?? n.id}" needs a field and operator`);
    if (n.type === "action" && !(ACTIONS as readonly string[]).includes(String(n.config.action))) errs.push(`Action "${n.label ?? n.id}" needs a valid action`);
    if (n.type === "notification" && !n.config.title) errs.push(`Notification "${n.label ?? n.id}" needs a title`);
    if (n.type === "approval" && !n.config.title) errs.push(`Approval "${n.label ?? n.id}" needs a title`);
  }
  if (triggers[0]) { const reach = new Set<string>([triggers[0].id]); let grew = true; while (grew) { grew = false; for (const e of g.edges) if (reach.has(e.from) && !reach.has(e.to)) { reach.add(e.to); grew = true; } } for (const n of g.nodes) if (!reach.has(n.id)) errs.push(`"${n.label ?? n.id}" is not reachable from the trigger`); }
  return errs;
}

const tpl = (s: unknown, ctx: Record<string, unknown>) => String(s ?? "").replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => String(ctx[k] ?? ""));

export function evalCondition(cfg: Record<string, unknown>, ctx: Record<string, unknown>): boolean {
  const left = ctx[String(cfg.field)], right = cfg.value, op = String(cfg.op);
  const num = (v: unknown) => (typeof v === "number" ? v : Number(v));
  switch (op) {
    case "eq": return String(left) === String(right);
    case "neq": return String(left) !== String(right);
    case "gt": return num(left) > num(right);
    case "gte": return num(left) >= num(right);
    case "lt": return num(left) < num(right);
    case "lte": return num(left) <= num(right);
    case "contains": return String(left ?? "").toLowerCase().includes(String(right).toLowerCase());
    case "in": return String(right).split(",").map((s) => s.trim()).includes(String(left));
    default: return false;
  }
}

async function userForRole(orgId: string, who: unknown, fallback?: string | null): Promise<string | null> {
  const db = await getDb();
  const s = String(who ?? "");
  if (/^[0-9a-f-]{36}$/i.test(s)) { const [m] = await db.select({ u: schema.memberships.userId }).from(schema.memberships).where(and(eq(schema.memberships.orgId, orgId), eq(schema.memberships.userId, s))).limit(1); return m?.u ?? null; }
  const role = s.startsWith("role:") ? s.slice(5) : s;
  if (role && role !== "owner_of_document") { const [m] = await db.select({ u: schema.memberships.userId }).from(schema.memberships).where(and(eq(schema.memberships.orgId, orgId), sql`${schema.memberships.role} = ${role}`)).limit(1); if (m) return m.u; }
  return fallback ?? (await db.select({ u: schema.memberships.userId }).from(schema.memberships).where(and(eq(schema.memberships.orgId, orgId), eq(schema.memberships.role, "owner"))).limit(1))[0]?.u ?? null;
}

async function runNode(n: WfNode, ctx: Record<string, unknown>, orgId: string, wfId: string): Promise<{ output?: unknown; branch?: "true" | "false"; wait?: { approvalId: string } }> {
  const db = await getDb(); const c = n.config;
  const docId = ctx.documentId ? String(ctx.documentId) : null;
  switch (n.type) {
    case "trigger": case "end": return {};
    case "condition": { const r = evalCondition(c, ctx); return { branch: r ? "true" : "false", output: { result: r } }; }
    case "ai": {
      if (!docId) throw new Error("AI node needs a document in the trigger context");
      const [rev] = await db.select().from(schema.contractReviews).where(and(eq(schema.contractReviews.documentId, docId), eq(schema.contractReviews.orgId, orgId))).orderBy(sql`${schema.contractReviews.createdAt} desc`).limit(1);
      if (!rev) throw new Error("No review exists for this document yet");
      ctx.summary = rev.summary; ctx.riskScore = rev.riskScore; ctx.riskLevel = rev.riskLevel;
      return { output: { summary: rev.summary, engine: rev.engine, riskLevel: rev.riskLevel } };
    }
    case "notification": {
      const to = await userForRole(orgId, c.to, null);
      if (!to) throw new Error("No recipient found for notification");
      await notify(orgId, to, tpl(c.title, ctx), tpl(c.body, ctx), docId ? `/documents/${docId}` : undefined);
      return { output: { to } };
    }
    case "approval": {
      const [ap] = await db.insert(schema.approvals).values({ orgId, kind: String(c.kind ?? "workflow"), title: tpl(c.title, ctx), subjectType: docId ? "document" : null, subjectId: docId, requestedBy: null }).returning();
      const levels = Array.isArray(c.levels) && c.levels.length ? (c.levels as string[]) : [String(c.role ?? "approver")];
      await db.insert(schema.approvalSteps).values(levels.map((r, i) => ({ orgId, approvalId: ap.id, level: i + 1, approverRole: r as "approver" })));
      return { wait: { approvalId: ap.id }, output: { approvalId: ap.id } };
    }
    case "action": {
      const a = String(c.action);
      if (a === "create_task" || a === "escalate") {
        const assignee = await userForRole(orgId, c.assignee ?? c.to, null);
        const [t] = await db.insert(schema.tasks).values({ orgId, title: tpl(c.title ?? (a === "escalate" ? "Escalation: {{documentId}}" : "Workflow task"), ctx), description: tpl(c.description, ctx) || null, priority: a === "escalate" ? "high" : String(c.priority ?? "medium"), assigneeId: assignee, dueDate: addDays(today(), Number(c.dueDays ?? 3)), subjectType: docId ? "document" : null, subjectId: docId, source: "workflow", escalatedAt: a === "escalate" ? new Date() : null }).returning();
        if (assignee) await notify(orgId, assignee, `Task assigned: ${t.title}`, undefined, "/tasks");
        return { output: { taskId: t.id } };
      }
      if (a === "assign_reviewer") {
        if (!docId) throw new Error("assign_reviewer needs a document");
        const u = await userForRole(orgId, c.assignee ?? "reviewer", null); if (!u) throw new Error("No reviewer available");
        await db.update(schema.documents).set({ ownerId: u, reviewStatus: "in_review" }).where(and(eq(schema.documents.id, docId), eq(schema.documents.orgId, orgId)));
        await notify(orgId, u, "Document assigned for review", tpl("{{documentId}}", ctx), `/documents/${docId}`);
        return { output: { reviewerId: u } };
      }
      if (a === "update_status") {
        if (!docId) throw new Error("update_status needs a document");
        await db.update(schema.documents).set({ reviewStatus: String(c.status ?? "in_review") as "in_review" }).where(and(eq(schema.documents.id, docId), eq(schema.documents.orgId, orgId)));
        return { output: { status: c.status } };
      }
      if (a === "generate_report") {
        const [r] = await db.insert(schema.savedReports).values({ orgId, kind: String(c.kind ?? "contract_risk"), name: tpl(c.name ?? "Workflow report {{documentId}}", ctx), params: { documentId: docId } }).returning();
        return { output: { reportId: r.id } };
      }
      if (a === "trigger_workflow") {
        const depth = Number(ctx._depth ?? 0); if (depth >= 3) throw new Error("Workflow chain too deep");
        await enqueue("workflow.run", { workflowId: String(c.workflowId), trigger: { ...ctx, _depth: depth + 1, event: "workflow.chained" } }, { orgId });
        return { output: { chained: c.workflowId } };
      }
      throw new Error(`Unknown action ${a}`);
    }
  }
  void wfId;
}

async function walk(wf: { id: string; orgId: string; graph: Graph }, execId: string, startNode: string, ctx: Record<string, unknown>, log: LogEntry[]) {
  const db = await getDb();
  const g = wf.graph; let current: string | undefined = startNode, steps = 0;
  while (current) {
    if (++steps > 50) throw new Error("Workflow exceeded 50 steps (possible loop)");
    const n = g.nodes.find((x) => x.id === current)!;
    const entry: LogEntry = { nodeId: n.id, type: n.type, label: n.label, status: "ok", at: new Date().toISOString() };
    try {
      const r = await runNode(n, ctx, wf.orgId, wf.id);
      entry.output = r.output;
      if (r.wait) { entry.status = "waiting"; log.push(entry); await db.update(schema.workflowExecutions).set({ status: "waiting", log, trigger: { ...ctx, _resumeAt: n.id, _approvalId: r.wait.approvalId } }).where(eq(schema.workflowExecutions.id, execId)); return "waiting" as const; }
      log.push(entry);
      if (n.type === "end") return "completed" as const;
      const outs = g.edges.filter((e) => e.from === n.id);
      const next = r.branch ? outs.find((e) => e.label === r.branch) : outs[0];
      current = next?.to;
    } catch (e) { entry.status = "failed"; entry.error = e instanceof Error ? e.message : String(e); log.push(entry); throw e; }
  }
  return "completed" as const;
}

export async function runWorkflow(workflowId: string, trigger: Record<string, unknown>, opts: { retryOf?: string | null } = {}) {
  const db = await getDb();
  const [wf] = await db.select().from(schema.workflows).where(eq(schema.workflows.id, workflowId)).limit(1);
  if (!wf) throw new Error("Workflow not found");
  const [exec] = await db.insert(schema.workflowExecutions).values({ orgId: wf.orgId, workflowId, trigger, status: "running", retryOf: opts.retryOf ?? null }).returning();
  const graph = wf.graph as unknown as Graph, log: LogEntry[] = [], ctx = { ...trigger };
  try {
    const start = graph.nodes.find((n) => n.type === "trigger");
    if (!start) throw new Error("Workflow has no trigger node");
    const status = await walk({ id: wf.id, orgId: wf.orgId, graph }, exec.id, start.id, ctx, log);
    if (status === "completed") await db.update(schema.workflowExecutions).set({ status: "succeeded", log, finishedAt: new Date() }).where(eq(schema.workflowExecutions.id, exec.id));
    await audit({ orgId: wf.orgId, userId: null, name: "Workflow" }, "workflow.executed", "workflow", wf.id, { executionId: exec.id, status });
    return { id: exec.id, status };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.update(schema.workflowExecutions).set({ status: "failed", log, error: msg, finishedAt: new Date() }).where(eq(schema.workflowExecutions.id, exec.id));
    await audit({ orgId: wf.orgId, userId: null, name: "Workflow" }, "workflow.failed", "workflow", wf.id, { executionId: exec.id, error: msg });
    return { id: exec.id, status: "failed" };
  }
}

/** Resume executions that paused on an approval node once that approval is decided. */
export async function resumeAfterApproval(approvalId: string, approved: boolean) {
  const db = await getDb();
  const waiting = await db.select().from(schema.workflowExecutions).where(eq(schema.workflowExecutions.status, "waiting"));
  for (const ex of waiting) {
    const t = ex.trigger as Record<string, unknown>;
    if (t._approvalId !== approvalId) continue;
    const [wf] = await db.select().from(schema.workflows).where(eq(schema.workflows.id, ex.workflowId)).limit(1);
    if (!wf) continue;
    const graph = wf.graph as unknown as Graph, log = [...(ex.log as LogEntry[])];
    const outs = graph.edges.filter((e) => e.from === t._resumeAt);
    const next = outs.find((e) => e.label === (approved ? "true" : "false")) ?? (approved ? outs.find((e) => !e.label) : undefined) ?? (approved ? outs[0] : undefined);
    const ctx: Record<string, unknown> = { ...t, approvalResult: approved ? "approved" : "rejected" }; delete ctx._resumeAt; delete ctx._approvalId;
    try {
      if (!next) { await db.update(schema.workflowExecutions).set({ status: "succeeded", log, finishedAt: new Date() }).where(eq(schema.workflowExecutions.id, ex.id)); continue; }
      await db.update(schema.workflowExecutions).set({ status: "running" }).where(eq(schema.workflowExecutions.id, ex.id));
      const st = await walk({ id: wf.id, orgId: wf.orgId, graph }, ex.id, next.to, ctx, log);
      if (st === "completed") await db.update(schema.workflowExecutions).set({ status: "succeeded", log, finishedAt: new Date() }).where(eq(schema.workflowExecutions.id, ex.id));
    } catch (e) { await db.update(schema.workflowExecutions).set({ status: "failed", log, error: e instanceof Error ? e.message : String(e), finishedAt: new Date() }).where(eq(schema.workflowExecutions.id, ex.id)); }
  }
}
