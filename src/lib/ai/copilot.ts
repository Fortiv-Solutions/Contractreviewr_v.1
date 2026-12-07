import { and, asc, desc, eq } from "drizzle-orm";
import { getDb, schema } from "../db";
import type { Ctx } from "../auth/session";
import { TOOLS, executeTool, type ToolResult } from "./tools";
import { complete, availableProviders, NoProviderError } from "./provider";
import { searchChunks, queryTerms, highlight } from "../search";
import { HttpError } from "../http";
import { loadDoc } from "../access";

export type Scope = { documentId?: string; subjectType?: "property" | "matter" | "loan" | "party"; subjectId?: string; workspaceId?: string | null; page?: string };
export type Citation = { n: number; documentId: string; title: string; page: number | null; excerpt: string; kind: "document" | "knowledge" | "tool" };
export type ProposedAction = { id: string; tool: string; label: string; args: Record<string, unknown>; status: "proposed" };

const NUM_DAYS = /(\d{1,3})\s*(?:days?|d)\b/i;
const SYSTEM = `You are the Fortiv assistant for enterprise legal, real-estate and finance teams.
Rules you must follow:
- Answer ONLY from the numbered SOURCES and TOOL RESULTS provided. If they do not contain the answer, say exactly what is missing. Never invent facts, figures, clauses, citations, cases or statutes.
- Cite sources inline as [S1], [S2]. Only cite numbers that exist.
- Distinguish: (a) what the uploaded source says, (b) your interpretation, (c) what is not in the sources.
- Absence of a clause in the retrieved text is not proof it is absent from the document; say so.
- Numbers from TOOL RESULTS are authoritative and deterministic. Never recalculate or alter them.
- Assistive analysis only: not legal, tax or credit advice. Consequential decisions need a qualified human.
- Be concise: short paragraphs or bullets.`;

type Planned = { tool: keyof typeof TOOLS; args: Record<string, unknown> };

export function planTools(q: string, scope: Scope): { reads: Planned[]; writes: Planned[]; navigate?: { href: string; label: string } } {
  const s = q.toLowerCase(); const reads: Planned[] = [], writes: Planned[] = [];
  const days = Math.min(730, NUM_DAYS.exec(q)?.[1] ? Number(NUM_DAYS.exec(q)![1]) : 60);
  if (/\b(expir|renew|lapse|end date)/.test(s)) reads.push({ tool: "list_expiring", args: { days } });
  if (/unlimited liability/.test(s)) reads.push({ tool: "list_findings", args: { category: "Unlimited liability", ...(scope.documentId ? { documentId: scope.documentId } : {}) } });
  else if (/\b(high[- ]?risk|critical|risky|findings?|exposure|risks?)\b/.test(s)) reads.push({ tool: "list_findings", args: { ...(scope.documentId ? { documentId: scope.documentId } : {}), ...(/critical/.test(s) ? { level: "critical" } : /high/.test(s) ? { level: "high" } : {}) } });
  if (/ratio|margin|liquidity|working capital|\broe\b|\broa\b|profitab|leverage|debt.to.equity|interest coverage/.test(s)) {
    const ratio = /current ratio/.test(s) ? "current_ratio" : /quick ratio/.test(s) ? "quick_ratio" : /debt.to.equity/.test(s) ? "debt_to_equity" : /interest coverage/.test(s) ? "interest_coverage" : undefined;
    reads.push({ tool: "compute_ratios", args: { ...(scope.subjectType === "party" && scope.subjectId ? { partyId: scope.subjectId } : {}), ...(ratio ? { ratio } : {}) } });
  }
  if (/bank|transaction|cash ?flow|unusual|anomal|spend|expense pattern|reconcil/.test(s)) reads.push({ tool: "bank_analysis", args: { ...(scope.documentId ? { documentId: scope.documentId } : {}), months: /six months|6 months/.test(s) ? 6 : 12 } });
  if (/missing (documents?|docs)|completeness|checklist|what.*(documents?|docs).*(need|missing)/.test(s) && scope.subjectType && scope.subjectId) reads.push({ tool: "missing_documents", args: { subjectType: scope.subjectType, subjectId: scope.subjectId } });
  if (/summar(?:i[sz]e|y)/.test(s) && scope.documentId) reads.push({ tool: "document_summary", args: { documentId: scope.documentId } });
  if (/obligation|outstanding|what.*due|pending tasks?/.test(s)) reads.push({ tool: "list_obligations", args: { days } });
  const t = /(?:create|add|open)\s+(?:a\s+)?(?:review\s+)?task\s+(?:to|for|:)?\s*(.{4,160})/i.exec(q);
  if (t) writes.push({ tool: "create_task", args: { title: t[1].replace(/[.?!]$/, "").slice(0, 200), ...(scope.documentId ? { documentId: scope.documentId } : {}) } });
  const rem = /remind me (?:on|by)\s+(\d{4}-\d{2}-\d{2})\s*(?:to|:)?\s*(.{3,160})/i.exec(q);
  if (rem) writes.push({ tool: "create_reminder", args: { remindOn: rem[1], title: rem[2].replace(/[.?!]$/, "") } });
  if (/generate (?:a |the )?(?:risk|contract|financial|bank|audit|reconciliation)[\w ]*report/.test(s)) writes.push({ tool: "generate_report", args: { kind: /financial/.test(s) ? "financial_analysis" : /bank/.test(s) ? "bank_statement" : /audit/.test(s) ? "audit" : /reconcil/.test(s) ? "reconciliation" : /contract/.test(s) ? "contract_risk" : "risk" } });
  const navigate = /\bcompare\b/.test(s) ? { href: scope.documentId ? `/compare?a=${scope.documentId}` : "/compare", label: "Open the comparison workspace" } : undefined;
  return { reads: reads.slice(0, 3), writes, navigate };
}

export async function getOrCreateSession(ctx: Ctx, id: string | null | undefined, scope: Scope, firstQuestion: string) {
  const db = await getDb();
  if (id) {
    const [s] = await db.select().from(schema.aiSessions).where(and(eq(schema.aiSessions.id, id), eq(schema.aiSessions.orgId, ctx.orgId), eq(schema.aiSessions.userId, ctx.userId)));
    if (!s) throw new HttpError(404, "not_found", "Conversation not found");
    return s;
  }
  const [s] = await db.insert(schema.aiSessions).values({ orgId: ctx.orgId, userId: ctx.userId, workspaceId: scope.workspaceId ?? ctx.workspaceId, title: firstQuestion.slice(0, 80), context: scope as Record<string, unknown> }).returning();
  return s;
}

export async function ask(ctx: Ctx, input: { sessionId?: string | null; question: string; scope?: Scope }) {
  const db = await getDb(); const scope = input.scope ?? {};
  if (scope.documentId) await loadDoc(ctx, scope.documentId); // never accept a scope the user cannot read
  const session = await getOrCreateSession(ctx, input.sessionId, scope, input.question);
  await db.insert(schema.aiMessages).values({ orgId: ctx.orgId, sessionId: session.id, role: "user", content: input.question });
  const history = (await db.select().from(schema.aiMessages).where(eq(schema.aiMessages.sessionId, session.id)).orderBy(desc(schema.aiMessages.createdAt)).limit(7)).reverse().slice(0, -1);

  const plan = planTools(input.question, scope);
  const toolOut: { name: string; res: ToolResult }[] = [], notes: string[] = [];
  for (const r of plan.reads) {
    try { toolOut.push({ name: r.tool, res: await executeTool(ctx, r.tool, r.args, { sessionId: session.id }) }); }
    catch (e) { if (e instanceof HttpError && e.status === 403) notes.push(`You do not have permission to use "${r.tool}".`); else notes.push(`Tool ${r.tool} could not run: ${e instanceof Error ? e.message : e}`); }
  }
  // retrieval over authorised sources (documents + knowledge base)
  const hits = await searchChunks(ctx, input.question, { workspaceId: null, documentIds: scope.documentId ? [scope.documentId] : undefined, limit: 6 });
  const terms = queryTerms(input.question);
  const citations: Citation[] = hits.map((h, i) => ({ n: i + 1, documentId: h.sourceId, title: h.title ?? "Document", page: h.page, excerpt: highlight(h.text, terms), kind: h.sourceType === "knowledge" ? "knowledge" : "document" }));
  let n = citations.length;
  for (const t of toolOut) for (const c of t.res.citations ?? []) { if (!citations.some((x) => x.documentId === c.documentId && x.kind === "tool" && x.page === (c.page ?? null))) citations.push({ n: ++n, documentId: c.documentId, title: c.title, page: c.page ?? null, excerpt: c.excerpt ?? "", kind: "tool" }); }

  // proposed (not executed) write actions
  const actions: ProposedAction[] = [];
  for (const w of plan.writes) {
    const t = TOOLS[w.tool];
    if (!ctx.can(t.perm)) { notes.push(`You do not have permission to ${t.description.toLowerCase()}.`); continue; }
    const parsed = t.args.safeParse(w.args);
    if (!parsed.success) { notes.push(`I could not prepare "${t.description}": ${parsed.error.issues[0]?.message}.`); continue; }
    const [row] = await db.insert(schema.aiToolExecutions).values({ orgId: ctx.orgId, sessionId: session.id, userId: ctx.userId, tool: w.tool, args: parsed.data as Record<string, unknown>, status: "proposed" }).returning();
    actions.push({ id: row.id, tool: w.tool, label: (t.describe as (a: unknown) => string)(parsed.data), args: parsed.data as Record<string, unknown>, status: "proposed" });
  }

  const toolText = toolOut.map((t) => `### ${t.name}\n${t.res.text}`).join("\n\n");
  let content = "", engine: "llm" | "deterministic" = "deterministic", provider: string | null = null, model: string | null = null;
  const haveLlm = (await availableProviders(ctx.orgId)).length > 0;
  const srcBlock = citations.filter((c) => c.kind !== "tool").map((c) => `[S${c.n}] ${c.title}${c.page ? ` (page ${c.page})` : ""}${c.kind === "knowledge" ? " [knowledge base]" : ""}: ${c.excerpt}`).join("\n");
  if (haveLlm && (hits.length || toolOut.length)) {
    try {
      const c = await complete({ task: "answer.grounded", system: SYSTEM, orgId: ctx.orgId, userId: ctx.userId, maxTokens: 900,
        messages: [...history.filter((m) => m.role === "user" || m.role === "assistant").map((m) => ({ role: m.role as "user" | "assistant", content: m.content.slice(0, 1500) })), { role: "user", content: `QUESTION: ${input.question}\n\nTOOL RESULTS (deterministic, authoritative):\n${toolText || "(none)"}\n\nSOURCES:\n${srcBlock || "(none retrieved)"}` }] });
      content = c.text.replace(/\[S(\d+)\]/g, (m, d) => (Number(d) >= 1 && Number(d) <= citations.length ? m : "")); engine = "llm"; provider = c.provider; model = c.model;
    } catch (e) { notes.push(e instanceof NoProviderError ? e.message : `The language model request failed (${e instanceof Error ? e.message.slice(0, 120) : "error"}). Showing source-based results instead.`); }
  }
  if (!content) {
    const parts: string[] = [];
    if (toolText) parts.push(toolText.replace(/^### \w+\n/gm, ""));
    if (hits.length) parts.push(`Most relevant passages from your documents:\n` + citations.filter((c) => c.kind !== "tool").map((c) => `[S${c.n}] ${c.title}${c.page ? `, p.${c.page}` : ""}: ${c.excerpt}`).join("\n"));
    if (!parts.length && !actions.length) parts.push("I could not find anything in your authorised documents or knowledge base that answers this. Try rephrasing, selecting a document, or uploading the relevant material.");
    if (!haveLlm) notes.push("No AI language model is configured, so this answer is assembled from deterministic tools and retrieved source text without generative synthesis. Configure a provider in Settings > AI for narrative answers.");
    content = parts.join("\n\n");
  }
  if (actions.length) content += `${content ? "\n\n" : ""}I prepared ${actions.length} action(s). Nothing has been changed yet: review and confirm below.`;
  if (plan.navigate) content += `\n\n${plan.navigate.label}: ${plan.navigate.href}`;
  const [msg] = await db.insert(schema.aiMessages).values({ orgId: ctx.orgId, sessionId: session.id, role: "assistant", content, citations, meta: { engine, provider, model, tools: toolOut.map((t) => t.name), retrieval: hits.length, notes, actions, navigate: plan.navigate ?? null } }).returning();
  return { sessionId: session.id, message: { id: msg.id, content, citations, actions, notes, engine, provider, model, navigate: plan.navigate ?? null } };
}

export async function confirmAction(ctx: Ctx, executionId: string, approve: boolean) {
  const db = await getDb();
  const [ex] = await db.select().from(schema.aiToolExecutions).where(and(eq(schema.aiToolExecutions.id, executionId), eq(schema.aiToolExecutions.orgId, ctx.orgId), eq(schema.aiToolExecutions.userId, ctx.userId)));
  if (!ex || ex.status !== "proposed") throw new HttpError(404, "not_found", "No pending action");
  if (!approve) { await db.update(schema.aiToolExecutions).set({ status: "rejected" }).where(eq(schema.aiToolExecutions.id, ex.id)); return { status: "rejected" as const, text: "Action dismissed." }; }
  await db.delete(schema.aiToolExecutions).where(eq(schema.aiToolExecutions.id, ex.id)); // replaced by the executed record written by executeTool
  const r = await executeTool(ctx, ex.tool, ex.args, { sessionId: ex.sessionId, confirmed: true });
  return { status: "executed" as const, text: r.text, data: r.data };
}

export async function sessionMessages(ctx: Ctx, id: string) {
  const db = await getDb();
  const [s] = await db.select().from(schema.aiSessions).where(and(eq(schema.aiSessions.id, id), eq(schema.aiSessions.orgId, ctx.orgId), eq(schema.aiSessions.userId, ctx.userId)));
  if (!s) throw new HttpError(404, "not_found", "Conversation not found");
  return { session: s, messages: await db.select().from(schema.aiMessages).where(eq(schema.aiMessages.sessionId, id)).orderBy(asc(schema.aiMessages.createdAt)) };
}
