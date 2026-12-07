"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowUp, Check, FileText, Sparkles, X } from "lucide-react";
import { api, useGet } from "@/lib/client/api";
import { Badge, Button, cn, Disclaimer, Spinner, useToast } from "./ui";
import { useMe } from "@/lib/client/session";

export type Scope = { documentId?: string; subjectType?: "property" | "matter" | "loan" | "party"; subjectId?: string; page?: string };
type Citation = { n: number; documentId: string; title: string; page: number | null; excerpt: string; kind: "document" | "knowledge" | "tool" };
type Action = { id: string; tool: string; label: string; args: Record<string, unknown>; state?: "proposed" | "executing" | "done" | "dismissed" | "error"; result?: string };
type Msg = { id: string; role: "user" | "assistant"; content: string; citations?: Citation[]; actions?: Action[]; notes?: string[]; engine?: string; provider?: string | null };

const SUGGESTIONS = {
  legal: ["Summarize this agreement", "Identify clauses that expose us to unlimited liability", "Show all contracts expiring in the next 60 days", "Generate a summary of outstanding obligations"],
  real_estate: ["Find missing documents for this property", "Show all agreements with upcoming renewal dates", "Which agreements have high-risk findings?", "Show all contracts expiring in the next 90 days"],
  finance: ["Analyze the last six months of bank transactions", "Calculate the current ratio", "Identify unusual expense patterns", "Which covenants are at risk?"],
} as const;

export function citationHref(c: Citation) { return c.kind === "knowledge" ? `/knowledge?doc=${c.documentId}` : `/documents/${c.documentId}${c.page ? `?page=${c.page}` : ""}${c.excerpt ? `${c.page ? "&" : "?"}q=${encodeURIComponent(c.excerpt.replace(/^\.\.\./, "").slice(0, 60))}` : ""}`; }

function Body({ m }: { m: Msg }) {
  const parts = m.content.split(/(\[S\d+\])/g);
  return (
    <div className="whitespace-pre-wrap text-sm leading-relaxed">
      {parts.map((p, i) => { const n = /^\[S(\d+)\]$/.exec(p)?.[1]; const c = n ? m.citations?.find((x) => x.n === Number(n)) : null; return c ? <Link key={i} href={citationHref(c)} title={`${c.title}${c.page ? `, page ${c.page}` : ""}`} className="mx-0.5 rounded bg-brand-soft px-1 text-xs font-medium text-brand-dark hover:bg-brand-ring/40">{p}</Link> : <span key={i}>{p}</span>; })}
    </div>
  );
}

export function Copilot({ scope, compact, className, initialQuestion, onInitialSent }: { scope?: Scope; compact?: boolean; className?: string; initialQuestion?: string | null; onInitialSent?: () => void }) {
  const { industry, can } = useMe(); const toast = useToast();
  const [msgs, setMsgs] = useState<Msg[]>([]); const [input, setInput] = useState(""); const [busy, setBusy] = useState(false); const [sid, setSid] = useState<string | null>(null);
  const status = useGet<{ providers: { provider: string; configured: boolean }[] }>("/ai/status");
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [msgs, busy]);
  const hasLlm = status.data?.data.providers.some((p) => p.configured);
  const sent = useRef<string | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (initialQuestion && sent.current !== initialQuestion) { sent.current = initialQuestion; onInitialSent?.(); void send(initialQuestion); } }, [initialQuestion]);

  async function send(text: string) {
    const q = text.trim(); if (!q || busy) return; setInput(""); setBusy(true);
    setMsgs((m) => [...m, { id: `u${Date.now()}`, role: "user", content: q }]);
    try {
      const r = await api<{ sessionId: string; message: { id: string; content: string; citations: Citation[]; actions: Action[]; notes: string[]; engine: string; provider: string | null } }>("/ai/chat", { json: { sessionId: sid, question: q, scope } });
      setSid(r.data.sessionId); const a = r.data.message;
      setMsgs((m) => [...m, { id: a.id, role: "assistant", content: a.content, citations: a.citations, actions: a.actions.map((x) => ({ ...x, state: "proposed" })), notes: a.notes, engine: a.engine, provider: a.provider }]);
    } catch (e) { toast.error(e); setMsgs((m) => [...m, { id: `e${Date.now()}`, role: "assistant", content: e instanceof Error ? e.message : "The assistant could not answer." }]); } finally { setBusy(false); }
  }
  async function act(mid: string, a: Action, ok: boolean) {
    const set = (patch: Partial<Action>) => setMsgs((ms) => ms.map((m) => (m.id === mid ? { ...m, actions: m.actions?.map((x) => (x.id === a.id ? { ...x, ...patch } : x)) } : m)));
    set({ state: "executing" });
    try { const r = await api<{ text: string }>(`/ai/actions/${a.id}/${ok ? "confirm" : "reject"}`, { json: {} }); set({ state: ok ? "done" : "dismissed", result: r.data.text }); if (ok) toast.success(r.data.text); } catch (e) { set({ state: "error", result: e instanceof Error ? e.message : "Failed" }); toast.error(e); }
  }

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto scroll-thin px-4 py-4" aria-live="polite">
        {!msgs.length && (
          <div className="space-y-3">
            {!compact && <div className="flex items-center gap-2 text-sm font-medium"><Sparkles className="h-4 w-4 text-brand" />Ask about your documents, contracts and financials</div>}
            <p className="text-sm text-ink-soft">{scope?.documentId ? "Answers are scoped to the document you are viewing." : "Answers use only documents and knowledge you are authorised to see, with page citations."}</p>
            <div className="grid gap-2">{SUGGESTIONS[industry].map((s) => <button key={s} onClick={() => send(s)} className="rounded-lg border border-line bg-panel px-3 py-2 text-left text-sm hover:border-brand-ring hover:bg-brand-soft/40">{s}</button>)}</div>
            {status.data && !hasLlm && <p className="rounded-lg border border-line bg-sunken/60 p-2.5 text-xs text-ink-soft">No AI language model is configured. The assistant still runs deterministic tools (expiry, findings, ratios, bank analysis) and shows source passages. An admin can add a provider key in Settings.</p>}
          </div>
        )}
        {msgs.map((m) => m.role === "user" ? (
          <div key={m.id} className="ml-auto max-w-[88%] rounded-xl rounded-br-sm bg-brand px-3 py-2 text-sm text-white">{m.content}</div>
        ) : (
          <div key={m.id} className="max-w-full space-y-2">
            <Body m={m} />
            {!!m.notes?.length && <div className="space-y-1">{m.notes.map((n, i) => <p key={i} className="text-xs text-ink-faint">{n}</p>)}</div>}
            {m.citations?.filter((c) => c.kind !== "tool").length ? (
              <div className="space-y-1 border-t border-line pt-2"><div className="text-xs font-medium text-ink-soft">Sources</div>
                {m.citations.filter((c) => c.kind !== "tool").map((c) => <Link key={c.n} href={citationHref(c)} className="flex items-start gap-2 rounded-md px-2 py-1 text-xs hover:bg-sunken"><span className="mt-0.5 rounded bg-brand-soft px-1 font-medium text-brand-dark">S{c.n}</span><span className="min-w-0"><span className="flex items-center gap-1 font-medium"><FileText className="h-3 w-3 shrink-0" /><span className="truncate">{c.title}</span>{c.page && <span className="text-ink-faint">p.{c.page}</span>}{c.kind === "knowledge" && <Badge tone="info">Knowledge base</Badge>}</span><span className="line-clamp-2 text-ink-soft">{c.excerpt}</span></span></Link>)}
              </div>
            ) : null}
            {m.actions?.map((a) => (
              <div key={a.id} className="rounded-lg border border-line bg-panel p-2.5 text-sm">
                <div className="font-medium">{a.label}</div>
                {a.state === "proposed" || a.state === "executing" ? <div className="mt-2 flex gap-2"><Button size="sm" variant="primary" loading={a.state === "executing"} icon={<Check className="h-3.5 w-3.5" />} onClick={() => act(m.id, a, true)} disabled={!can("ai:execute")}>Confirm</Button><Button size="sm" icon={<X className="h-3.5 w-3.5" />} onClick={() => act(m.id, a, false)}>Dismiss</Button>{!can("ai:execute") && <span className="self-center text-xs text-ink-faint">Your role cannot run AI actions</span>}</div>
                  : <p className={cn("mt-1 text-xs", a.state === "error" ? "text-risk-critical" : "text-ink-soft")}>{a.state === "done" ? "Done. " : a.state === "dismissed" ? "Dismissed. " : ""}{a.result}</p>}
              </div>
            ))}
            {m.engine && <p className="text-[11px] text-ink-faint">{m.engine === "llm" ? `Generated by ${m.provider} from the cited sources` : "Deterministic tools and source retrieval (no generative model)"}</p>}
          </div>
        ))}
        {busy && <div className="flex items-center gap-2 text-sm text-ink-soft"><Spinner />Working on it...</div>}
        <div ref={bottom} />
      </div>
      <div className="border-t border-line p-3">
        <form onSubmit={(e) => { e.preventDefault(); send(input); }} className="flex items-end gap-2">
          <textarea aria-label="Ask a question" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); } }} rows={compact ? 2 : 3} placeholder="Ask a question or request an action" className="textarea resize-none" />
          <Button type="submit" variant="primary" aria-label="Send" disabled={!input.trim() || busy} icon={<ArrowUp className="h-4 w-4" />} className="h-9 w-9 px-0" />
        </form>
        <div className="mt-2"><Disclaimer>AI-assisted. Verify citations. Actions need your confirmation.</Disclaimer></div>
      </div>
    </div>
  );
}
