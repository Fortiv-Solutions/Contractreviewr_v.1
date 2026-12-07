"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, CircleDashed, FileWarning, Upload } from "lucide-react";
import { api, fmtDate, useAct, useGet } from "@/lib/client/api";
import { Async, Badge, Button, EmptyState, PageHeader, Panel, Progress, RiskBadge, Select, StatusBadge, Tabs, useToast, cn, Disclaimer } from "@/components/ui";
import { UploadModal } from "@/components/upload";
import { useMe } from "@/lib/client/session";

type Subject = { id: string; name: string; type: "property" | "matter" | "loan" };
type Item = { key: string; label: string; required: boolean; status: "present" | "missing" | "expired" | "pending" | "verify"; note?: string; documents: { id: string; name: string; expiryDate: string | null; status: string }[] };
type Checklist = { items: Item[]; completeness: number; missing: number; requiresVerification: number; total: number };
type Issue = { kind: string; severity: string; title: string; detail: string; evidence: { documentId: string; name: string; page: number | null; excerpt: string }[] };
type Graph = { nodes: { id: string; kind: "subject" | "document" | "party"; label: string; sub?: string; href?: string }[]; edges: { from: string; to: string; label: string }[] };
const STATUS_LABEL: Record<string, string> = { present: "Present", missing: "Missing", expired: "Expired", pending: "Processing", verify: "Present, needs verification" };

export default function AgreementsPage() {
  const { can } = useMe(); const toast = useToast(); const subjects = useGet<Subject[]>("/agreement/subjects");
  const [sid, setSid] = useState(""); const [tab, setTab] = useState<"checklist" | "conflicts" | "graph">("checklist"); const [up, setUp] = useState(false);
  const list = subjects.data?.data ?? []; const subject = list.find((s) => `${s.type}:${s.id}` === sid) ?? list[0];
  const base = subject ? `type=${subject.type}&id=${subject.id}` : null;
  const check = useGet<Checklist>(base ? `/agreement/checklist?${base}` : null, { poll: (d) => (d?.data.items.some((i) => i.status === "pending") ? 3000 : false) });
  const an = useGet<{ issues: Issue[]; documents: number }>(base && tab !== "checklist" ? `/agreement/analysis?${base}` : null);
  const graph = useGet<Graph>(base && tab === "graph" ? `/agreement/graph?${base}` : null);
  const toFindings = useAct(async () => api<{ created: number }>("/agreement/issues-to-findings", { json: { type: subject!.type, id: subject!.id } }), ["/findings"]);
  const defaults = subject ? ({ property: { propertyId: subject.id }, matter: { matterId: subject.id }, loan: { loanId: subject.id } } as const)[subject.type] : undefined;
  return (
    <>
      <PageHeader title="Agreement intelligence" sub="Check a whole transaction, matter or loan at once: required documents, conflicts between documents, and how everything relates."
        actions={<>{can("documents:write") && subject && <Button icon={<Upload className="h-4 w-4" />} onClick={() => setUp(true)}>Upload to this record</Button>}</>} />
      {subjects.isLoading ? null : !list.length ? <Panel><EmptyState title="No properties, matters or loans yet" body="Create a record, then link documents to it when you upload. Agreement intelligence works on a set of related documents." action={<Link href="/entities/properties" className="btn btn-md btn-secondary">Open records</Link>} /></Panel> : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3"><label htmlFor="subject" className="text-sm font-medium">Record</label><Select id="subject" className="max-w-md" value={sid || `${subject?.type}:${subject?.id}`} onChange={(e) => setSid(e.target.value)}>{list.map((s) => <option key={s.type + s.id} value={`${s.type}:${s.id}`}>{s.name} ({s.type})</option>)}</Select></div>
          <Tabs value={tab} onChange={setTab} tabs={[{ id: "checklist", label: "Completeness", count: check.data?.data.missing ?? null }, { id: "conflicts", label: "Cross-document conflicts", count: an.data?.data.issues.length ?? null }, { id: "graph", label: "Relationships" }]} className="mb-4" />
          {tab === "checklist" && <Async q={check}>{({ data: c }) => (
            <div className="grid gap-5 lg:grid-cols-[260px_1fr]">
              <Panel title="Completeness"><div className="text-4xl font-semibold tabular">{c.completeness}%</div><Progress value={c.completeness} tone={c.completeness >= 80 ? "brand" : c.completeness >= 50 ? "warn" : "bad"} /><dl className="mt-4 space-y-1 text-sm"><div className="flex justify-between"><dt className="text-ink-soft">Documents linked</dt><dd className="tabular">{c.total}</dd></div><div className="flex justify-between"><dt className="text-ink-soft">Missing or expired</dt><dd className="tabular text-risk-critical">{c.missing}</dd></div><div className="flex justify-between"><dt className="text-ink-soft">Need verification</dt><dd className="tabular text-risk-medium">{c.requiresVerification}</dd></div></dl><p className="mt-3 text-xs text-ink-faint">Checklists are configurable in Settings. Presence of a document never establishes ownership, authenticity or legal validity.</p></Panel>
              <Panel flush title="Required and supporting documents"><ul className="divide-y divide-line">{c.items.map((i) => (
                <li key={i.key} className="flex items-start gap-3 px-4 py-3"><span className="mt-0.5">{i.status === "present" ? <CheckCircle2 className="h-4 w-4 text-risk-low" /> : i.status === "verify" ? <AlertTriangle className="h-4 w-4 text-risk-medium" /> : i.status === "pending" ? <CircleDashed className="h-4 w-4 text-ink-faint" /> : <FileWarning className={cn("h-4 w-4", i.required ? "text-risk-critical" : "text-ink-faint")} />}</span>
                  <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium">{i.label}</span>{!i.required && <Badge>Optional</Badge>}<StatusBadge status={i.status} label={STATUS_LABEL[i.status]} /></div>{i.note && <p className="mt-0.5 text-xs text-ink-soft">{i.note}</p>}{i.documents.map((d) => <Link key={d.id} href={`/documents/${d.id}`} className="mt-0.5 block text-xs link">{d.name}{d.expiryDate ? ` (expires ${fmtDate(d.expiryDate)})` : ""}</Link>)}</div></li>))}</ul></Panel>
            </div>)}</Async>}
          {tab === "conflicts" && <Async q={an}>{({ data }) => (
            <div className="space-y-3">
              <div className="flex items-center justify-between"><p className="text-sm text-ink-soft">{data.documents} document(s) compared. Each issue cites its sources; confirm against the originals.</p>{can("findings:manage") && data.issues.length > 0 && <Button loading={toFindings.isPending} onClick={async () => { try { const r = await toFindings.mutateAsync(); toast.success(`${(r as { data: { created: number } }).data.created} finding(s) added to the risk register`); } catch (e) { toast.error(e); } }}>Add all to risk register</Button>}</div>
              {!data.issues.length ? <Panel><EmptyState title="No conflicts detected" body={data.documents < 2 ? "Link at least two related documents to compare them." : "Parties, values, dates, payment terms, unit details, signatures and annexures are consistent across these documents."} /></Panel> : data.issues.map((i, n) => (
                <Panel key={n}><div className="flex items-start justify-between gap-3"><div><h3 className="text-sm font-semibold">{i.title}</h3><p className="mt-1 text-sm">{i.detail}</p></div><RiskBadge level={i.severity} /></div>
                  <ul className="mt-3 grid gap-2 sm:grid-cols-2">{i.evidence.map((e, k) => <li key={k}><Link href={`/documents/${e.documentId}${e.page ? `?page=${e.page}&q=${encodeURIComponent(e.excerpt.slice(0, 60))}` : ""}`} className="block rounded-lg border border-line p-2 text-xs hover:bg-sunken"><span className="font-medium">{e.name}{e.page ? `, p.${e.page}` : ""}</span><span className="mt-0.5 line-clamp-2 block text-ink-soft">{e.excerpt}</span></Link></li>)}</ul></Panel>))}
              <Disclaimer>Automated cross-checks find inconsistencies in text. They do not decide which document is correct.</Disclaimer>
            </div>)}</Async>}
          {tab === "graph" && <Async q={graph}>{({ data }) => <GraphView g={data} />}</Async>}
        </>)}
      <UploadModal open={up} onClose={() => setUp(false)} defaults={defaults} />
    </>
  );
}

function GraphView({ g }: { g: Graph }) {
  const docs = g.nodes.filter((n) => n.kind === "document"), parties = g.nodes.filter((n) => n.kind === "party"), subj = g.nodes.find((n) => n.kind === "subject")!;
  const W = 900, rowH = 62, H = Math.max(240, Math.max(docs.length, parties.length) * rowH + 40);
  const pos = useMemo(() => { const m = new Map<string, { x: number; y: number }>(); m.set(subj.id, { x: 90, y: H / 2 }); docs.forEach((d, i) => m.set(d.id, { x: 400, y: 30 + (i + 0.5) * ((H - 60) / docs.length) })); parties.forEach((p, i) => m.set(p.id, { x: 780, y: 30 + (i + 0.5) * ((H - 60) / Math.max(parties.length, 1)) })); return m; }, [g]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!docs.length) return <Panel><EmptyState title="No documents linked yet" body="Upload documents to this record to see how they relate." /></Panel>;
  return (
    <Panel title="Document relationship graph" flush><div className="overflow-x-auto scroll-thin p-3"><svg viewBox={`0 0 ${W} ${H}`} className="min-w-[760px]" role="img" aria-label="Documents, parties and the record they belong to">
      {g.edges.map((e, i) => { const a = pos.get(e.from), b = pos.get(e.to); if (!a || !b) return null; const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; return <g key={i}><path d={`M${a.x + 70},${a.y} C${mid.x},${a.y} ${mid.x},${b.y} ${b.x - 70},${b.y}`} fill="none" stroke={e.label.startsWith("amends") ? "#C2570C" : "#D3CCBF"} strokeWidth="1.5" strokeDasharray={e.label.includes("inferred") ? "4 3" : undefined} />{e.label !== "has document" && e.label !== "party" && <text x={mid.x} y={mid.y - 4} fontSize="10" textAnchor="middle" fill="#8C877B">{e.label}</text>}</g>; })}
      {g.nodes.map((n) => { const p = pos.get(n.id); if (!p) return null; const w = n.kind === "subject" ? 140 : 160; const body = <g transform={`translate(${p.x - w / 2},${p.y - 22})`}><rect width={w} height="44" rx="8" fill={n.kind === "subject" ? "#00696A" : n.kind === "party" ? "#E9EEF6" : "#FFFFFF"} stroke={n.kind === "subject" ? "#004F50" : "#D3CCBF"} /><text x={w / 2} y="19" fontSize="11" fontWeight="600" textAnchor="middle" fill={n.kind === "subject" ? "#fff" : "#27251E"}>{n.label.length > 24 ? n.label.slice(0, 23) + "..." : n.label}</text>{n.sub && <text x={w / 2} y="33" fontSize="9.5" textAnchor="middle" fill={n.kind === "subject" ? "#cfe7e6" : "#8C877B"}>{n.sub.slice(0, 28)}</text>}</g>; return n.href ? <a key={n.id} href={n.href}>{body}</a> : <g key={n.id}>{body}</g>; })}
    </svg></div><p className="border-t border-line px-4 py-2 text-xs text-ink-faint">Left: the record. Middle: documents (click to open). Right: parties found in them. Dashed orange lines are amendments inferred from document types.</p></Panel>
  );
}
