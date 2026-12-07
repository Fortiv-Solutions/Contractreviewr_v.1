"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Download } from "lucide-react";
import { api, ApiError, download, fmtNum, useGet } from "@/lib/client/api";
import { Badge, Button, cn, Disclaimer, EmptyState, ErrorState, Field, PageHeader, Panel, Select, Spinner, Tabs, useToast } from "@/components/ui";

type Seg = { op: "same" | "add" | "del"; text: string };
type Change = { type: "added" | "removed" | "modified" | "formatting_only"; clauseType: string; label: string; pageA: number | null; pageB: number | null; textA: string | null; textB: string | null; diff: Seg[]; similarity: number; amountChanges: { from: string; to: string }[]; dateChanges: { from: string; to: string }[]; material: boolean };
type Text = { mode: "text"; a: { id: string; name: string }; b: { id: string; name: string }; result: { summary: Record<string, number>; changes: Change[]; newRisks: { title: string; level: string; page: number | null }[]; resolvedRisks: { title: string; level: string; page: number | null }[]; explanation: string }; aiExplanation: { text: string; provider: string } | null };
type Delta = { key: string; label: string; a: number | null; b: number | null; change: number | null; pct: number | null; direction: string };
type Fin = { mode: "financial"; a: { name: string }; b: { name: string }; financial: { kind: string; periodA: string | null; periodB: string | null; totals?: Delta[]; categories?: Delta[]; figures?: Delta[]; ratios?: { key: string; name: string; a: number | null; b: number | null; pct: number | null; statusA: string; statusB: string }[]; unit?: string } };
const TYPE_TONE = { added: "low", removed: "critical", modified: "medium", formatting_only: "neutral" } as const;
const TYPE_LABEL = { added: "Added", removed: "Removed", modified: "Modified", formatting_only: "Formatting only" } as const;

export default function ComparePage() {
  const sp = useSearchParams(); const toast = useToast();
  const docs = useGet<{ id: string; name: string; docType: string | null }[]>("/documents?status=processed&limit=200&sort=name&dir=asc"); const tpls = useGet<{ id: string; title: string; clauseType: string }[]>("/clause-library");
  const [a, setA] = useState(sp.get("a") ?? ""), [bKind, setBKind] = useState<"doc" | "template">("doc"), [b, setB] = useState(""), [t, setT] = useState(""), [explain, setExplain] = useState(true), [busy, setBusy] = useState(false), [res, setRes] = useState<Text | Fin | null>(null), [err, setErr] = useState<unknown>(null), [show, setShow] = useState<"all" | "material">("material");
  const body = { a, ...(bKind === "doc" ? { b } : { templateId: t }), explain };
  async function run() { setBusy(true); setErr(null); setRes(null); try { setRes((await api<Text | Fin>("/compare", { json: body })).data); } catch (e) { setErr(e); } finally { setBusy(false); } }
  async function exp(format: "pdf" | "xlsx") { try { const r = await fetch("/api/compare/export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, format }) }); if (!r.ok) throw new ApiError(r.status, "error", (await r.json()).error?.message ?? "Export failed"); download(await r.blob(), `comparison.${format}`); } catch (e) { toast.error(e); } }
  const ready = a && (bKind === "doc" ? b && b !== a : t);
  return (
    <>
      <PageHeader title="Compare documents" sub="Contract against contract, amendment, approved template or policy. Financial statements and bank statement periods compare numerically." />
      <Panel className="mb-5"><div className="grid gap-3 md:grid-cols-[1fr_auto_1fr_auto]">
        <Field label="First document (baseline)"><Select value={a} onChange={(e) => setA(e.target.value)}><option value="">Choose a document</option>{docs.data?.data.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
        <div className="hidden items-end pb-2 text-ink-faint md:flex">vs</div>
        <div><div className="mb-1 flex items-center justify-between"><span className="text-sm font-medium">Second {bKind === "doc" ? "document" : "template"}</span><button className="text-xs link" onClick={() => setBKind(bKind === "doc" ? "template" : "doc")}>{bKind === "doc" ? "Use an approved template" : "Use a document"}</button></div>
          {bKind === "doc" ? <Select aria-label="Second document" value={b} onChange={(e) => setB(e.target.value)}><option value="">Choose a document</option>{docs.data?.data.filter((d) => d.id !== a).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select> : <Select aria-label="Template" value={t} onChange={(e) => setT(e.target.value)}><option value="">Choose an approved template</option>{tpls.data?.data.map((x) => <option key={x.id} value={x.id}>{x.title} ({x.clauseType})</option>)}</Select>}</div>
        <div className="flex items-end"><Button variant="primary" loading={busy} disabled={!ready} onClick={run}>Compare</Button></div></div>
        <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={explain} onChange={(e) => setExplain(e.target.checked)} />Add an AI explanation of the differences (needs a configured AI provider)</label></Panel>
      {busy && <div className="flex items-center gap-2 p-6 text-sm text-ink-soft"><Spinner />Comparing...</div>}
      {!!err && <ErrorState error={err} retry={run} />}
      {!res && !busy && !err && <Panel><EmptyState title="Choose two documents to compare" body="You will see added, removed and modified clauses, changed amounts and dates, and any new or resolved risks, with page references." /></Panel>}
      {res?.mode === "financial" && <FinResult r={res} />}
      {res?.mode === "text" && (
        <div className="space-y-4">
          <Panel title="Summary" actions={<><Button size="sm" icon={<Download className="h-3.5 w-3.5" />} onClick={() => exp("pdf")}>PDF</Button><Button size="sm" icon={<Download className="h-3.5 w-3.5" />} onClick={() => exp("xlsx")}>Excel</Button></>}>
            <div className="mb-3 flex flex-wrap gap-2">{([["modified", res.result.summary.modified], ["added", res.result.summary.added], ["removed", res.result.summary.removed]] as const).map(([k, n]) => <Badge key={k} tone={TYPE_TONE[k]}>{n} {k}</Badge>)}<Badge>{res.result.summary.unchanged} unchanged</Badge>{res.result.summary.amountChanges > 0 && <Badge tone="high">{res.result.summary.amountChanges} amount change(s)</Badge>}{res.result.summary.dateChanges > 0 && <Badge tone="high">{res.result.summary.dateChanges} date change(s)</Badge>}{res.result.summary.formattingOnly > 0 && <Badge title="Differences in case, spacing or numbering only">{res.result.summary.formattingOnly} formatting only</Badge>}</div>
            <p className="text-sm leading-relaxed">{res.result.explanation}</p>
            {res.aiExplanation && <div className="mt-3 rounded-lg border border-line bg-brand-soft/30 p-3 text-sm"><div className="mb-1 text-xs font-medium text-ink-soft">AI explanation ({res.aiExplanation.provider}), based only on the changes below</div>{res.aiExplanation.text}</div>}
            {(res.result.newRisks.length > 0 || res.result.resolvedRisks.length > 0) && <div className="mt-3 grid gap-3 sm:grid-cols-2"><div><h3 className="mb-1 text-sm font-semibold text-risk-critical">New risks</h3>{res.result.newRisks.length ? <ul className="space-y-1 text-sm">{res.result.newRisks.map((r, i) => <li key={i}>{r.title} <Badge tone={r.level as "high"}>{r.level}</Badge></li>)}</ul> : <p className="text-sm text-ink-soft">None</p>}</div><div><h3 className="mb-1 text-sm font-semibold text-risk-low">Resolved risks</h3>{res.result.resolvedRisks.length ? <ul className="space-y-1 text-sm">{res.result.resolvedRisks.map((r, i) => <li key={i}>{r.title} <Badge tone="low">{r.level}</Badge></li>)}</ul> : <p className="text-sm text-ink-soft">None</p>}</div></div>}
          </Panel>
          <div className="flex items-center justify-between"><h2 className="text-sm font-semibold">Clause changes</h2><Tabs value={show} onChange={setShow} tabs={[{ id: "material", label: "Substantive" }, { id: "all", label: "Include formatting only" }]} /></div>
          {res.result.changes.filter((c) => show === "all" || c.material).map((c, i) => (
            <Panel key={i} title={<span className="flex items-center gap-2"><Badge tone={TYPE_TONE[c.type]}>{TYPE_LABEL[c.type]}</Badge>{c.label}</span>} actions={<span className="text-xs text-ink-soft">{c.pageA ? `A p.${c.pageA}` : ""} {c.pageB ? `B p.${c.pageB}` : ""}{c.type === "modified" ? ` | ${Math.round(c.similarity * 100)}% similar` : ""}</span>}>
              {(c.amountChanges.length > 0 || c.dateChanges.length > 0) && <div className="mb-3 flex flex-wrap gap-2 text-xs">{c.amountChanges.map((x, k) => <span key={k} className="rounded bg-risk-high-bg px-2 py-1 text-risk-high">Amount: {x.from} to {x.to}</span>)}{c.dateChanges.map((x, k) => <span key={k} className="rounded bg-risk-high-bg px-2 py-1 text-risk-high">Date: {x.from} to {x.to}</span>)}</div>}
              <div className="grid gap-3 md:grid-cols-2">
                <div><div className="mb-1 text-xs font-medium text-ink-soft">{res.a.name}</div><div className="rounded-lg border border-line bg-sunken/40 p-3 text-sm leading-relaxed">{c.textA ? c.diff.filter((s) => s.op !== "add").map((s, k) => <span key={k} className={s.op === "del" ? "rounded bg-risk-critical-bg" : ""}>{s.text}</span>) : <span className="text-ink-faint">Not present</span>}</div></div>
                <div><div className="mb-1 text-xs font-medium text-ink-soft">{res.b.name}</div><div className="rounded-lg border border-line bg-sunken/40 p-3 text-sm leading-relaxed">{c.textB ? c.diff.filter((s) => s.op !== "del").map((s, k) => <span key={k} className={s.op === "add" ? "rounded bg-risk-low-bg" : ""}>{s.text}</span>) : <span className="text-ink-faint">Not present</span>}</div></div>
              </div>
            </Panel>))}
          {!res.result.changes.length && <Panel><EmptyState title="No differences found" body="The two documents have the same clauses." /></Panel>}
          <p className="text-xs text-ink-faint">Open the originals: <Link className="link" href={`/documents/${res.a.id}`}>{res.a.name}</Link> and {res.b.id ? <Link className="link" href={`/documents/${res.b.id}`}>{res.b.name}</Link> : null}.</p>
          <Disclaimer />
        </div>)}
    </>
  );
}

function DeltaTable({ rows, unit }: { rows: Delta[]; unit?: string }) {
  return <div className="overflow-x-auto"><table className="w-full"><thead><tr><th className="th">Item</th><th className="th text-right">First{unit && unit !== "units" ? ` (${unit})` : ""}</th><th className="th text-right">Second</th><th className="th text-right">Change</th><th className="th text-right">%</th></tr></thead><tbody>{rows.map((r) => <tr key={r.key}><td className="td">{r.label}</td><td className="td text-right tabular">{fmtNum(r.a, 2)}</td><td className="td text-right tabular">{fmtNum(r.b, 2)}</td><td className={cn("td text-right tabular", r.direction === "up" && "text-risk-low", r.direction === "down" && "text-risk-critical")}>{r.change === null ? "-" : `${r.change > 0 ? "+" : ""}${fmtNum(r.change, 2)}`}</td><td className="td text-right tabular">{r.pct === null ? "n/a" : `${r.pct > 0 ? "+" : ""}${r.pct}%`}</td></tr>)}</tbody></table></div>;
}
function FinResult({ r }: { r: Fin }) {
  const f = r.financial;
  return <div className="space-y-4"><Panel title={`${r.a.name}  vs  ${r.b.name}`}><p className="text-sm text-ink-soft">Numeric comparison of extracted figures ({f.periodA ?? "period A"} against {f.periodB ?? "period B"}). Layout and formatting differences are ignored; only values are compared. All numbers are computed deterministically.</p></Panel>
    {f.totals && <Panel flush title="Cash flow totals"><DeltaTable rows={f.totals} /></Panel>}{f.categories && <Panel flush title="Spending by category (debits)"><DeltaTable rows={f.categories} /></Panel>}
    {f.figures && <Panel flush title="Statement figures"><DeltaTable rows={f.figures} unit={f.unit} /></Panel>}
    {f.ratios && <Panel flush title="Ratios"><table className="w-full"><thead><tr><th className="th">Ratio</th><th className="th text-right">First</th><th className="th text-right">Second</th><th className="th text-right">Change</th></tr></thead><tbody>{f.ratios.map((x) => <tr key={x.key}><td className="td">{x.name}</td><td className="td text-right tabular">{x.a ?? <span className="text-ink-faint">Insufficient data</span>}</td><td className="td text-right tabular">{x.b ?? <span className="text-ink-faint">Insufficient data</span>}</td><td className="td text-right tabular">{x.pct === null ? "n/a" : `${x.pct > 0 ? "+" : ""}${x.pct}%`}</td></tr>)}</tbody></table></Panel>}</div>;
}
