"use client";
import Link from "next/link";
import { useState } from "react";
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download, Save, Sparkles } from "lucide-react";
import { ago, api, ApiError, download, useAct, useGet } from "@/lib/client/api";
import { Async, Badge, Button, cn, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Panel, Select, Spinner, Table, useToast } from "@/components/ui";
import { useMe } from "@/lib/client/session";

type Kind = { kind: string; label: string; group: string; description: string };
type Report = { title: string; generatedAt: string; summary: string[]; columns: { key: string; label: string }[]; rows: Record<string, string | number | null>[]; sources: { documentId: string; name: string }[]; chart?: { label: string; value: number }[] };
type Saved = { id: string; kind: string; name: string; schedule: string | null; lastRunAt: string | null; createdAt: string };

export default function ReportsPage() {
  const { can } = useMe(); const toast = useToast(); const cat = useGet<Kind[]>("/reports/catalog"); const saved = useGet<Saved[]>("/reports/saved");
  const [kind, setKind] = useState("contract_risk"), [from, setFrom] = useState(""), [to, setTo] = useState(""), [level, setLevel] = useState(""), [rep, setRep] = useState<Report | null>(null), [busy, setBusy] = useState(false), [err, setErr] = useState<unknown>(null), [narr, setNarr] = useState<{ narrative: string; engine: string; note?: string } | null>(null), [saveOpen, setSaveOpen] = useState(false), [sname, setSname] = useState(""), [sched, setSched] = useState("");
  const params = { from: from || undefined, to: to || undefined, level: level || undefined };
  async function run() { setBusy(true); setErr(null); setNarr(null); try { setRep((await api<Report>("/reports/run", { json: { kind, params, format: "json" } })).data); } catch (e) { setErr(e); } finally { setBusy(false); } }
  async function exp(format: "xlsx" | "pdf" | "csv", savedId?: string) { try { const r = await fetch(savedId ? `/api/reports/saved/${savedId}/run?format=${format}` : "/api/reports/run", { method: "POST", headers: { "content-type": "application/json" }, body: savedId ? "{}" : JSON.stringify({ kind, params, format }) }); if (!r.ok) { const j = await r.json(); throw new ApiError(r.status, j.error?.code, j.error?.message); } download(await r.blob(), `${savedId ? "report" : kind}.${format}`); } catch (e) { toast.error(e); } }
  const narrative = useAct(async () => api<{ narrative: string; engine: string; note?: string }>("/reports/narrative", { json: { kind, params } }), []);
  const saveR = useAct(async () => api("/reports/saved", { json: { kind, name: sname, params, schedule: sched || null } }), ["/reports/saved"]);
  const rmSaved = useAct(async (id: string) => api(`/reports/saved/${id}`, { method: "DELETE" }), ["/reports/saved"]);
  const meta = cat.data?.data.find((k) => k.kind === kind);
  return (
    <>
      <PageHeader title="Reports & analytics" sub="Every report is generated from live records and lists the documents it draws on." />
      <div className="grid gap-5 lg:grid-cols-[300px_1fr]">
        <div className="space-y-5">
          <Panel flush title="Report types"><Async q={cat} rows={6}>{({ data }) => <ul>{data.map((k) => <li key={k.kind}><button onClick={() => { setKind(k.kind); setRep(null); setNarr(null); }} className={cn("w-full px-4 py-2 text-left hover:bg-sunken", kind === k.kind && "bg-brand-soft")}><span className="block text-sm font-medium">{k.label}</span><span className="text-xs text-ink-soft">{k.group}</span></button></li>)}</ul>}</Async></Panel>
          <Panel flush title="Saved and scheduled"><Async q={saved} rows={2}>{({ data }) => !data.length ? <EmptyState title="No saved reports" /> : <ul className="divide-y divide-line">{data.map((s) => <li key={s.id} className="px-4 py-2 text-sm"><div className="flex justify-between gap-2"><span className="truncate font-medium">{s.name}</span>{s.schedule && <Badge tone="brand">{s.schedule}</Badge>}</div><div className="text-xs text-ink-faint">{s.lastRunAt ? `Last run ${ago(s.lastRunAt)}` : "Not run yet"}</div><div className="mt-1 flex gap-2 text-xs">{can("reports:export") && <><button className="link" onClick={() => exp("xlsx", s.id)}>Excel</button><button className="link" onClick={() => exp("pdf", s.id)}>PDF</button><button className="link" onClick={async () => { await rmSaved.mutateAsync(s.id); toast.success("Removed"); }}>Delete</button></>}</div></li>)}</ul>}</Async></Panel>
        </div>
        <div className="space-y-5">
          <Panel title={meta?.label ?? "Report"}>
            <p className="mb-3 text-sm text-ink-soft">{meta?.description}</p>
            <div className="flex flex-wrap items-end gap-3"><Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>{kind === "risk" && <Field label="Severity"><Select value={level} onChange={(e) => setLevel(e.target.value)}><option value="">All</option>{["critical", "high", "medium", "low", "info"].map((l) => <option key={l}>{l}</option>)}</Select></Field>}<Button variant="primary" loading={busy} onClick={run}>Generate</Button>
              {can("reports:export") && <><Button icon={<Download className="h-4 w-4" />} onClick={() => exp("xlsx")}>Excel</Button><Button icon={<Download className="h-4 w-4" />} onClick={() => exp("pdf")}>PDF</Button><Button icon={<Download className="h-4 w-4" />} onClick={() => exp("csv")}>CSV</Button><Button icon={<Save className="h-4 w-4" />} onClick={() => { setSname(meta?.label ?? ""); setSaveOpen(true); }}>Save</Button></>}</div>
          </Panel>
          {busy && <div className="flex items-center gap-2 text-sm text-ink-soft"><Spinner />Generating...</div>}
          {!!err && <ErrorState error={err} retry={run} />}
          {!rep && !busy && !err && <Panel><EmptyState title="Choose a report and generate it" body="You can view it here, or export it directly to Excel, PDF or CSV." /></Panel>}
          {rep && <>
            <Panel title="Summary" actions={<Button size="sm" icon={<Sparkles className="h-3.5 w-3.5" />} loading={narrative.isPending} onClick={async () => { try { setNarr((await narrative.mutateAsync()).data); } catch (e) { toast.error(e); } }}>Write narrative</Button>}>{rep.summary.map((s) => <p key={s} className="text-sm">{s}</p>)}{narr && <div className="mt-3 rounded-lg border border-line bg-brand-soft/30 p-3 text-sm"><div className="mb-1 text-xs font-medium text-ink-soft">{narr.engine === "llm" ? "AI narrative from the report data" : "Narrative from the report data"}</div>{narr.narrative}{narr.note && <p className="mt-1 text-xs text-ink-faint">{narr.note}</p>}</div>}
              {!!rep.chart?.some((c) => c.value) && <div className="mt-4 h-[200px]"><ResponsiveContainer><BarChart data={rep.chart}><XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis allowDecimals={false} tick={{ fontSize: 11 }} /><Tooltip /><Bar dataKey="value" fill="#00696A" radius={[3, 3, 0, 0]} /></BarChart></ResponsiveContainer></div>}</Panel>
            <Panel flush title={`${rep.rows.length} row(s)`}>{!rep.rows.length ? <EmptyState title="No data for this period" /> : <Table className="max-h-[520px]"><thead><tr>{rep.columns.map((c) => <th key={c.key} className="th">{c.label}</th>)}</tr></thead><tbody>{rep.rows.slice(0, 300).map((r, i) => <tr key={i}>{rep.columns.map((c) => <td key={c.key} className="td max-w-[260px] truncate" title={String(r[c.key] ?? "")}>{String(r[c.key] ?? "-")}</td>)}</tr>)}</tbody></Table>}{rep.rows.length > 300 && <p className="px-4 py-2 text-xs text-ink-faint">Showing 300 rows. Export for the full report.</p>}</Panel>
            {!!rep.sources.length && <Panel title="Source documents"><ul className="grid gap-1 sm:grid-cols-2">{rep.sources.slice(0, 40).map((s) => <li key={s.documentId}><Link className="text-sm link" href={`/documents/${s.documentId}`}>{s.name}</Link></li>)}</ul></Panel>}
          </>}
        </div>
      </div>
      <Modal open={saveOpen} onClose={() => setSaveOpen(false)} title="Save report" footer={<><Button onClick={() => setSaveOpen(false)}>Cancel</Button><Button variant="primary" disabled={sname.trim().length < 2} loading={saveR.isPending} onClick={async () => { try { await saveR.mutateAsync(); toast.success("Report saved"); setSaveOpen(false); } catch (e) { toast.error(e); } }}>Save</Button></>}><Field label="Name"><Input value={sname} onChange={(e) => setSname(e.target.value)} /></Field><Field label="Schedule" className="mt-3" hint="Scheduled reports notify you when a fresh run is due; download it from this page."><Select value={sched} onChange={(e) => setSched(e.target.value)}><option value="">Not scheduled</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></Select></Field></Modal>
    </>
  );
}
