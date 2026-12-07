"use client";
import Link from "next/link";
import { useState } from "react";
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download, Info, Sparkles } from "lucide-react";
import { ago, exportCsv, fmtDate, useGet, fmtNum } from "@/lib/client/api";
import { Async, Badge, Button, cn, PageHeader, Panel, RiskBadge, Select, StatusBadge, EmptyState, LEVEL_LABEL } from "@/components/ui";
import { useMe } from "@/lib/client/session";

type Kpi = { key: string; label: string; value: number; href: string; hint?: string; tone?: string };
type Dash = {
  industry: string; range: { from: string; to: string }; kpis: Kpi[]; summary: { text: string; asOf: string; engine: string };
  riskDistribution: { level: string; count: number }[]; recentDocuments: { id: string; name: string; doc_type: string | null; status: string; risk_level: string | null; risk_score: number | null; created_at: string }[];
  pendingApprovals: { id: string; title: string; kind: string; createdAt: string; level: number }[]; workflowActivity: { id: string; status: string; started_at: string; name: string }[];
  deadlines: { kind: string; id: string; title: string; date: string; href: string; sub: string }[]; recommendations: { text: string; href: string; tone: string }[];
  activity: { id: string; action: string; entity_type: string | null; entity_id: string | null; actor_label: string | null; created_at: string }[];
  performance: { total: number; processed: number; failed: number; needsReview: number; avgSeconds: number | null }; sources: Record<string, string>;
};
const RISK_COLOR: Record<string, string> = { critical: "#B42318", high: "#C2570C", medium: "#C79A00", low: "#3B7A57", info: "#4A5F80", unrated: "#B9B3A6" };

function WidgetSource({ text }: { text?: string }) { return text ? <span title={`Data source: ${text}`} className="text-ink-faint"><Info className="h-3.5 w-3.5" aria-label={`Data source: ${text}`} /></span> : null; }

export default function OverviewPage() {
  const { me, industry } = useMe();
  const [days, setDays] = useState(365), [docStatus, setDocStatus] = useState(""), [dl, setDl] = useState(90);
  const q = useGet<Dash>(`/dashboard?days=${days}&deadlineDays=${dl}`, { poll: 20_000 });
  const label = { real_estate: "Real Estate", legal: "Legal", finance: "Banking & Finance" }[industry];
  return (
    <>
      <PageHeader title="Overview" sub={`${label} workspace${me?.current?.isDemo ? " (synthetic demo data)" : ""}. Figures are live counts from your records.`}
        actions={<><label className="text-xs text-ink-soft" htmlFor="range">Date range</label><Select id="range" value={days} onChange={(e) => setDays(Number(e.target.value))} className="h-8 w-[150px] text-xs"><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option><option value={180}>Last 6 months</option><option value={365}>Last 12 months</option><option value={1825}>Last 5 years</option></Select></>} />
      <Async q={q} rows={8}>{({ data: d }) => (
        <div className="space-y-5">
          <section aria-label="Key metrics" className="panel overflow-hidden">
            <div className="flex items-center justify-between border-b border-line px-4 py-2"><h2 className="text-sm font-semibold">Key metrics</h2><div className="flex items-center gap-2"><WidgetSource text={d.sources.kpis} /><Button size="sm" variant="ghost" icon={<Download className="h-3.5 w-3.5" />} onClick={() => exportCsv(d.kpis.map((k) => ({ metric: k.label, value: k.value })), "key-metrics.csv")}>Export</Button></div></div>
            <div className="grid grid-cols-2 divide-x divide-y divide-line sm:grid-cols-3 lg:grid-cols-7 [&>*]:border-line">
              {d.kpis.map((k) => (
                <Link key={k.key} href={k.href} title={k.hint ?? `Open ${k.label}`} className="group block px-4 py-3 hover:bg-brand-soft/40">
                  <div className="text-xs text-ink-soft group-hover:text-ink">{k.label}</div>
                  <div className={cn("mt-1 text-2xl font-semibold tabular", k.tone === "bad" && k.value > 0 && "text-risk-critical", k.tone === "warn" && k.value > 0 && "text-risk-high")}>{fmtNum(k.value)}</div>
                </Link>))}
            </div>
          </section>

          <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
            <Panel title={<span className="flex items-center gap-1.5"><Sparkles className="h-4 w-4 text-brand" />Executive summary</span>} actions={<><Badge tone="neutral" title={d.sources.summary}>From your data, {fmtDate(new Date().toISOString().slice(0, 10))}</Badge><WidgetSource text={d.sources.summary} /></>}>
              <p className="text-sm leading-relaxed">{d.summary.text}</p>
              {d.recommendations.length > 0 && <div className="mt-4"><h3 className="mb-1.5 text-sm font-semibold">Recommended next steps</h3><ul className="space-y-1.5">{d.recommendations.map((r) => <li key={r.text}><Link href={r.href} className={cn("flex items-start gap-2 rounded-lg border px-3 py-2 text-sm hover:bg-sunken", r.tone === "bad" ? "border-risk-critical/25 bg-risk-critical-bg/50" : r.tone === "warn" ? "border-risk-medium/25 bg-risk-medium-bg/50" : "border-line")}>{r.text}</Link></li>)}</ul></div>}
            </Panel>
            <Panel title="Risk distribution" actions={<><Button size="sm" variant="ghost" icon={<Download className="h-3.5 w-3.5" />} onClick={() => exportCsv(d.riskDistribution.map((r) => ({ level: r.level, documents: r.count })), "risk-distribution.csv")}>Export</Button><WidgetSource text={d.sources.risk} /></>}>
              {d.riskDistribution.every((r) => !r.count) ? <EmptyState title="No documents yet" body="Upload a document to see how risk is distributed." /> : (
                <div className="h-[210px]" aria-label="Documents by risk level"><ResponsiveContainer><BarChart data={d.riskDistribution} layout="vertical" margin={{ left: 12, right: 24 }}>
                  <XAxis type="number" allowDecimals={false} hide /><YAxis type="category" dataKey="level" width={78} tickFormatter={(v) => LEVEL_LABEL[v] ?? v} tick={{ fontSize: 12 }} axisLine={false} tickLine={false} />
                  <Tooltip cursor={{ fill: "#F3F0EB" }} formatter={(v) => [`${v} document(s)`, ""]} labelFormatter={(l) => LEVEL_LABEL[l as string]} />
                  <Bar dataKey="count" radius={[0, 4, 4, 0]} cursor="pointer" label={{ position: "right", fontSize: 12 }} onClick={(e: { level?: string }) => { if (e?.level) location.assign(`/documents?risk=${e.level === "unrated" ? "unrated" : e.level}`); }}>{d.riskDistribution.map((r) => <Cell key={r.level} fill={RISK_COLOR[r.level]} />)}</Bar></BarChart></ResponsiveContainer></div>)}
              <p className="mt-1 text-xs text-ink-faint">Click a bar to open those documents. Scores use methodology fortiv-risk-v1.</p>
            </Panel>
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            <Panel flush title="Recent documents" actions={<><Select aria-label="Filter recent documents by status" value={docStatus} onChange={(e) => setDocStatus(e.target.value)} className="h-7 w-[130px] text-xs"><option value="">All statuses</option><option value="processed">Processed</option><option value="processing">Processing</option><option value="failed">Failed</option></Select><Link href="/documents" className="text-xs link">View all</Link></>}>
              {(() => { const rows = d.recentDocuments.filter((r) => !docStatus || r.status === docStatus || (docStatus === "processing" && ["uploaded", "processing"].includes(r.status))); return !rows.length ? <EmptyState title="No documents match" body="Upload documents from the Documents page." /> : <ul className="divide-y divide-line">{rows.map((r) => <li key={r.id}><Link href={`/documents/${r.id}`} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-sunken"><span className="min-w-0"><span className="block truncate text-sm font-medium">{r.name}</span><span className="text-xs text-ink-soft">{ago(r.created_at)}</span></span><span className="flex shrink-0 items-center gap-2"><StatusBadge status={r.status} /><RiskBadge level={r.risk_level} score={r.risk_score} /></span></Link></li>)}</ul>; })()}
            </Panel>
            <Panel flush title="Pending approvals" actions={<Link href="/tasks?tab=approvals" className="text-xs link">Open approvals</Link>}>
              {!d.pendingApprovals.length ? <EmptyState title="No approvals waiting" body="Requested approvals appear here until decided." /> : <ul className="divide-y divide-line">{d.pendingApprovals.map((a) => <li key={a.id}><Link href="/tasks?tab=approvals" className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-sunken"><span className="min-w-0"><span className="block truncate text-sm font-medium">{a.title}</span><span className="text-xs text-ink-soft">{a.kind.replace("_", " ")}, level {a.level}, requested {ago(a.createdAt)}</span></span><StatusBadge status="pending" /></Link></li>)}</ul>}
            </Panel>
            <Panel flush title="Upcoming deadlines" actions={<><Select aria-label="Deadline window" value={dl} onChange={(e) => setDl(Number(e.target.value))} className="h-7 w-[110px] text-xs"><option value={30}>30 days</option><option value={60}>60 days</option><option value={90}>90 days</option><option value={180}>180 days</option></Select><Button size="sm" variant="ghost" icon={<Download className="h-3.5 w-3.5" />} onClick={() => exportCsv(d.deadlines.map((x) => ({ date: x.date, kind: x.kind, title: x.title, detail: x.sub })), "deadlines.csv")}>Export</Button></>}>
              {!d.deadlines.length ? <EmptyState title="Nothing due" body={`No expiries or tasks fall in the next ${dl} days.`} /> : <ul className="divide-y divide-line">{d.deadlines.map((x) => <li key={x.kind + x.id}><Link href={x.href} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-sunken"><span className="min-w-0"><span className="block truncate text-sm font-medium">{x.title}</span><span className="text-xs text-ink-soft">{x.sub}</span></span><span className="shrink-0 text-sm tabular">{fmtDate(x.date)}</span></Link></li>)}</ul>}
            </Panel>
            <Panel flush title="Workflow activity" actions={<Link href="/workflows" className="text-xs link">Workflows</Link>}>
              {!d.workflowActivity.length ? <EmptyState title="No workflow runs yet" body="Activate a workflow and it will run when its trigger fires." action={<Link href="/workflows" className="btn btn-sm btn-secondary">Open workflows</Link>} /> : <ul className="divide-y divide-line">{d.workflowActivity.map((w) => <li key={w.id} className="flex items-center justify-between gap-3 px-4 py-2.5"><span className="min-w-0"><span className="block truncate text-sm">{w.name}</span><span className="text-xs text-ink-soft">{ago(w.started_at)}</span></span><StatusBadge status={w.status} /></li>)}</ul>}
            </Panel>
            <Panel flush title="Recent team activity" actions={<WidgetSource text="Audit log" />}>
              <ul className="divide-y divide-line">{d.activity.map((a) => <li key={a.id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm"><span className="min-w-0 truncate"><b className="font-medium">{a.actor_label ?? "System"}</b> <span className="text-ink-soft">{a.action.replace(/[._]/g, " ")}</span></span><span className="shrink-0 text-xs text-ink-faint">{ago(a.created_at)}</span></li>)}</ul>
            </Panel>
            <Panel title="Processing performance" actions={<WidgetSource text={d.sources.performance} />}>
              <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                {[["Documents", d.performance.total], ["Processed", d.performance.processed], ["Failed", d.performance.failed], ["Need attention", d.performance.needsReview]].map(([k, v]) => <div key={k as string}><dt className="text-xs text-ink-soft">{k}</dt><dd className="text-xl font-semibold tabular">{v}</dd></div>)}
              </dl>
              <p className="mt-3 text-sm text-ink-soft">Average processing time: <b className="tabular text-ink">{d.performance.avgSeconds === null ? "n/a" : `${d.performance.avgSeconds}s`}</b>{d.performance.total ? ` | success rate ${Math.round((d.performance.processed / d.performance.total) * 100)}%` : ""}</p>
              {(d.performance.failed > 0 || d.performance.needsReview > 0) && <Link href="/documents?status=failed,needs_review" className="mt-2 inline-block text-sm link">Review failed documents</Link>}
            </Panel>
          </div>
        </div>
      )}</Async>
    </>
  );
}
