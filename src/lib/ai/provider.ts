import { eq } from "drizzle-orm";
import type { ZodTypeAny, z } from "zod";
import { getDb, schema } from "../db";
import { decryptSecret } from "../env";

export type ProviderName = "anthropic" | "openai" | "gemini";
export class NoProviderError extends Error {
  constructor() { super("No AI provider is configured. Add an API key under Settings > AI (or set ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY) to enable generative features."); }
}

export const PROMPT_VERSIONS = {
  "answer.grounded": "2025-11-v1", "summary.executive": "2025-11-v1", "clause.explain": "2025-11-v1", "clause.redraft": "2025-11-v1", "extract.refine": "2025-11-v1", "draft.generic": "2025-11-v1",
} as const;
export type Task = keyof typeof PROMPT_VERSIONS;

const MODELS: Record<ProviderName, string> = {
  anthropic: process.env.AI_MODEL_ANTHROPIC || "claude-sonnet-5-5",
  openai: process.env.AI_MODEL_OPENAI || "gpt-4o",
  gemini: process.env.AI_MODEL_GEMINI || "gemini-1.5-pro",
};
/** Approximate USD per 1M tokens [input, output]. Estimates for cost tracking only; verify against provider pricing. */
const PRICE: Record<ProviderName, [number, number]> = { anthropic: [3, 15], openai: [2.5, 10], gemini: [1.25, 5] };
/** Task-specific provider preference order (first available wins; the rest are fallbacks). */
const ROUTES: Record<Task, ProviderName[]> = {
  "answer.grounded": ["anthropic", "openai", "gemini"], "summary.executive": ["anthropic", "openai", "gemini"], "clause.explain": ["anthropic", "openai", "gemini"],
  "clause.redraft": ["anthropic", "openai", "gemini"], "extract.refine": ["openai", "anthropic", "gemini"], "draft.generic": ["anthropic", "openai", "gemini"],
};

async function keyFor(p: ProviderName, orgId?: string | null): Promise<string | null> {
  if (orgId) {
    try {
      const db = await getDb();
      const [o] = await db.select({ settings: schema.organizations.settings }).from(schema.organizations).where(eq(schema.organizations.id, orgId)).limit(1);
      const cipher = (o?.settings as { aiKeys?: Record<string, string> } | undefined)?.aiKeys?.[p];
      if (cipher) return decryptSecret(cipher);
    } catch { /* fall through to env */ }
  }
  const env = p === "anthropic" ? process.env.ANTHROPIC_API_KEY : p === "openai" ? process.env.OPENAI_API_KEY : process.env.GEMINI_API_KEY;
  return env?.trim() || null;
}

export async function availableProviders(orgId?: string | null): Promise<ProviderName[]> {
  const out: ProviderName[] = [];
  for (const p of ["anthropic", "openai", "gemini"] as ProviderName[]) if (await keyFor(p, orgId)) out.push(p);
  return out;
}

export type Msg = { role: "user" | "assistant"; content: string };
export type CompleteOpts = { task: Task; system: string; messages: Msg[]; orgId?: string | null; userId?: string | null; maxTokens?: number; timeoutMs?: number; json?: boolean };
export type Completion = { text: string; provider: ProviderName; model: string; inputTokens: number; outputTokens: number; promptVersion: string };

async function callProvider(p: ProviderName, key: string, o: CompleteOpts): Promise<Omit<Completion, "promptVersion">> {
  const model = MODELS[p], signal = AbortSignal.timeout(o.timeoutMs ?? 45_000), max = o.maxTokens ?? 1500;
  if (p === "anthropic") {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", signal, headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model, max_tokens: max, system: o.system, messages: o.messages }) });
    if (!r.ok) throw new Error(`anthropic ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const j = await r.json() as { content: { text?: string }[]; usage?: { input_tokens: number; output_tokens: number } };
    return { text: j.content.map((c) => c.text ?? "").join(""), provider: p, model, inputTokens: j.usage?.input_tokens ?? 0, outputTokens: j.usage?.output_tokens ?? 0 };
  }
  if (p === "openai") {
    const r = await fetch("https://api.openai.com/v1/chat/completions", { method: "POST", signal, headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ model, max_tokens: max, messages: [{ role: "system", content: o.system }, ...o.messages], ...(o.json ? { response_format: { type: "json_object" } } : {}) }) });
    if (!r.ok) throw new Error(`openai ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const j = await r.json() as { choices: { message: { content: string } }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
    return { text: j.choices[0]?.message?.content ?? "", provider: p, model, inputTokens: j.usage?.prompt_tokens ?? 0, outputTokens: j.usage?.completion_tokens ?? 0 };
  }
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: "POST", signal, headers: { "content-type": "application/json", "x-goog-api-key": key }, body: JSON.stringify({ systemInstruction: { parts: [{ text: o.system }] }, contents: o.messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })), generationConfig: { maxOutputTokens: max, ...(o.json ? { responseMimeType: "application/json" } : {}) } }) });
  if (!r.ok) throw new Error(`gemini ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const j = await r.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[]; usageMetadata?: { promptTokenCount: number; candidatesTokenCount: number } };
  return { text: j.candidates?.[0]?.content?.parts?.map((x) => x.text ?? "").join("") ?? "", provider: p, model, inputTokens: j.usageMetadata?.promptTokenCount ?? 0, outputTokens: j.usageMetadata?.candidatesTokenCount ?? 0 };
}

async function logUsage(o: CompleteOpts, r: { provider: ProviderName; model: string; inputTokens: number; outputTokens: number } | null, ms: number, provider: ProviderName, err?: string) {
  if (!o.orgId) return;
  try {
    const db = await getDb();
    const [pi, po] = PRICE[provider];
    await db.insert(schema.aiUsage).values({ orgId: o.orgId, userId: o.userId ?? null, task: o.task, provider, model: MODELS[provider], promptVersion: PROMPT_VERSIONS[o.task], inputTokens: r?.inputTokens ?? 0, outputTokens: r?.outputTokens ?? 0, costUsd: String(((r?.inputTokens ?? 0) * pi + (r?.outputTokens ?? 0) * po) / 1e6), latencyMs: ms, ok: !err, error: err?.slice(0, 500) });
  } catch { /* logging must never break a request */ }
}

/** Route a task to the best configured provider; retry once, then fall back to the next provider. */
export async function complete(o: CompleteOpts): Promise<Completion> {
  const have = await availableProviders(o.orgId);
  const order = ROUTES[o.task].filter((p) => have.includes(p));
  if (!order.length) throw new NoProviderError();
  let lastErr: unknown;
  for (const p of order) {
    const key = (await keyFor(p, o.orgId))!;
    for (let attempt = 0; attempt < 2; attempt++) {
      const t0 = Date.now();
      try {
        const r = await callProvider(p, key, o);
        await logUsage(o, r, Date.now() - t0, p);
        return { ...r, promptVersion: PROMPT_VERSIONS[o.task] };
      } catch (e) {
        lastErr = e; await logUsage(o, null, Date.now() - t0, p, e instanceof Error ? e.message : String(e));
        if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
      }
    }
  }
  throw new Error(`All AI providers failed: ${lastErr instanceof Error ? lastErr.message : lastErr}`);
}

/** Structured output: parse the model's JSON and validate it against a zod schema; one corrective retry. */
export async function completeJson<S extends ZodTypeAny>(o: CompleteOpts, schemaDef: S): Promise<{ data: z.infer<S>; meta: Completion }> {
  const sys = `${o.system}\nRespond with a single JSON object only. No prose, no markdown fences.`;
  let msgs = o.messages, last = "";
  for (let i = 0; i < 2; i++) {
    const c = await complete({ ...o, system: sys, messages: msgs, json: true });
    last = c.text;
    const raw = c.text.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
    try { return { data: schemaDef.parse(JSON.parse(raw)), meta: c }; }
    catch (e) { msgs = [...o.messages, { role: "assistant", content: c.text }, { role: "user", content: `That was not valid for the required schema (${e instanceof Error ? e.message.slice(0, 200) : "parse error"}). Return only corrected JSON.` }]; }
  }
  throw new Error(`Model returned invalid structured output: ${last.slice(0, 120)}`);
}

/** Dense embeddings (optional). Returns null when no embedding-capable provider is configured. */
export async function embedTexts(texts: string[], o: { orgId?: string | null } = {}): Promise<{ vectors: number[][]; model: string } | null> {
  if (!texts.length) return null;
  const openai = await keyFor("openai", o.orgId);
  const gemini = await keyFor("gemini", o.orgId);
  try {
    if (openai) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += 64) {
        const r = await fetch("https://api.openai.com/v1/embeddings", { method: "POST", signal: AbortSignal.timeout(30_000), headers: { "content-type": "application/json", authorization: `Bearer ${openai}` }, body: JSON.stringify({ model: "text-embedding-3-small", input: texts.slice(i, i + 64) }) });
        if (!r.ok) return null;
        out.push(...((await r.json()) as { data: { embedding: number[] }[] }).data.map((d) => d.embedding));
      }
      return { vectors: out, model: "openai:text-embedding-3-small" };
    }
    if (gemini) {
      const out: number[][] = [];
      for (const t of texts) {
        const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent", { method: "POST", signal: AbortSignal.timeout(20_000), headers: { "content-type": "application/json", "x-goog-api-key": gemini }, body: JSON.stringify({ content: { parts: [{ text: t }] } }) });
        if (!r.ok) return null;
        out.push(((await r.json()) as { embedding: { values: number[] } }).embedding.values);
      }
      return { vectors: out, model: "gemini:text-embedding-004" };
    }
  } catch { return null; }
  return null;
}

export async function providerStatus(orgId?: string | null) {
  const have = await availableProviders(orgId);
  return (["anthropic", "openai", "gemini"] as ProviderName[]).map((p) => ({ provider: p, configured: have.includes(p), model: MODELS[p] }));
}
