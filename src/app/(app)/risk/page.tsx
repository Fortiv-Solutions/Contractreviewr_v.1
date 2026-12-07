"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download, Plus } from "lucide-react";
import { api, exportCsv, fmtDate, qs, useAct, useGet } from "@/lib/client/api";
import { Async, Badge, Button, Disclaimer, EmptyState, Field, Input, Modal, PageHeader, Pagination, Panel, RiskBadge, Select, StatusBadge, Table, Tabs, Textarea, useToast, LEVEL_LABEL } from "@/components/ui";
import { useMe } from "@/lib/client/session";

type Tab = "register" | "overview" | "deadlines" | "policies";
type F = { id: string; title: string; category: string; level: string; status: string; documentId: string | null; documentName: string | null; page: number | null; ownerId: string | null; ownerName: string | null; dueDate: string | null; source: string; createdAt: string; explanation: string };

export default function RiskPage() {
  const sp = useSearchParams(), router = useRouter(), path = usePathname(); const tab = (sp.get("tab") as Tab) || "register";
  return (
    <>
      <PageHeader title="Risk & compliance" sub="One register for contract, real estate, finance and compliance risks. Completing an AI review never means a document is compliant." />
      <Tabs value={tab} onChange={(t) => router.replace(`${path}?tab=${t}`)} className="mb-5" tabs={[{ id: "register", label: "Risk register" }, { id: "overview", label: "Overview" }, { id: "deadlines", label: "Deadlines" }, { id: "policies", label: "Review policies" }]} />
      {tab === "register" && <Register />}{tab === "overview" && <Overview />}{tab === "deadlines" && <Deadlines />}{tab === "policies" && <Policies />}
    </>
  );
}

function Register() {
  const sp = useSearchParams(); const { can } = useMe(); const toast = useToast();
  const [f, setF] = useState({ level: sp.get("level") ?? "", status: "active", category: "", owner: sp.get("owner") ?? "", q: "", overdue: "" }); const [offset, setOffset] = useState(0); const [add, setAdd] = useState(false);
  const q = useGet<F[]>(`/findings${qs({ ...f, limit: 30, offset })}`); const meta = useGet<{ members: { id: string; name: string }[] }>("/documents/meta");
  const cats = useGet<{ byCategory: { k: string }[] }>("/findings/overview");
  const upd = useAct(async (a: { id: string; body: Record<string, unknown> }) => api(`/findings/${a.id}`, { method: "PATCH", json: a.body }), ["/findings", "/documents", "/dashboard"]);
  const change = async (id: string, body: Record<string, unknown>) => { try { await upd.mutateAsync({ id, body }); toast.success("Updated"); } catch (e) { toast.error(e); } };
  const setFilter = (p: Partial<typeof f>) => { setF({ ...f, ...p }); setOffset(0); };
  return (
    <Panel flush title="Findings" actions={<><Button size="sm" variant="ghost" icon={<Download className="h-3.5 w-3.5" />} onClick={() => exportCsv((q.data?.data ?? []).map((x) => ({ finding: x.title, category: x.category, level: x.level, status: x.status, document: x.documentName, page: x.page, owner: x.ownerName, due: x.dueDate, source: x.source })), "risk-register.csv")}>Export</Button>{can("findings:manage") && <Button size="sm" variant="primary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setAdd(true)}>Add finding</Button>}</>}>
      <div className="flex flex-wrap gap-2 border-b border-line p-3">
        <Input aria-label="Search findings" placeholder="Search findings" value={f.q} onChange={(e) => setFilter({ q: e.target.value })} className="max-w-[220px]" />
        <Select aria-label="Severity" className="w-[150px]" value={f.level} onChange={(e) => setFilter({ level: e.target.value })}><option value="">Any severity</option><option value="high">Critical or high</option>{["critical", "high", "medium", "low", "info"].map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}</Select>
        <Select aria-label="Status" className="w-[150px]" value={f.status} onChange={(e) => setFilter({ status: e.target.value })}><option value="active">Not closed</option><option value="">Any status</option>{["open", "legal_review", "escalated", "rejected", "accepted", "resolved"].map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}</Select>
        <Select aria-label="Category" className="w-[200px]" value={f.category} onChange={(e) => setFilter({ category: e.target.value })}><option value="">Any category</option>{cats.data?.data.byCategory.map((c) => <option key={c.k}>{c.k}</option>)}</Select>
        <Select aria-label="Owner" className="w-[150px]" value={f.owner} onChange={(e) => setFilter({ owner: e.target.value })}><option value="">Any owner</option><option value="none">Unassigned</option>{meta.data?.data.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
        <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={f.overdue === "1"} onChange={(e) => setFilter({ overdue: e.target.checked ? "1" : "" })} />Overdue</label>
      </div>
      <Async q={q} rows={8}>{(r) => !r.data.length ? <EmptyState title="No findings match" body="Findings come from document reviews, cross-document checks, financial analysis, or are added manually." /> : <><Table><thead><tr><th className="th">Finding</th><th className="th">Severity</th><th className="th">Document</th><th className="th">Owner</th><th className="th">Due</th><th className="th">Status</th><th className="th">Source</th></tr></thead><tbody>{r.data.map((x) => <tr key={x.id} className="align-top hover:bg-sunken/40"><td className="td max-w-[340px]"><div className="font-medium">{x.title}</div><div className="text-xs text-ink-soft">{x.category}</div></td><td className="td"><RiskBadge level={x.level} /></td><td className="td max-w-[200px]">{x.documentId ? <Link className="link block truncate" href={`/documents/${x.documentId}?tab=findings${x.page ? `&page=${x.page}` : ""}`}>{x.documentName}</Link> : "-"}{x.page && <span className="text-xs text-ink-faint">p.{x.page}</span>}</td>
        <td className="td">{can("findings:manage") ? <Select aria-label={`Owner of ${x.title}`} className="h-7 w-[140px] text-xs" value={x.ownerId ?? ""} onChange={(e) => change(x.id, { ownerId: e.target.value || null })}><option value="">Unassigned</option>{meta.data?.data.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select> : x.ownerName ?? "-"}</td>
        <td className="td">{can("findings:manage") ? <Input aria-label={`Due date of ${x.title}`} type="date" className="h-7 w-[130px] text-xs" value={x.dueDate ?? ""} onChange={(e) => change(x.id, { dueDate: e.target.value || null })} /> : fmtDate(x.dueDate)}</td>
        <td className="td">{can("findings:manage") ? <Select aria-label={`Status of ${x.title}`} className="h-7 w-[130px] text-xs" value={x.status} onChange={(e) => { if (e.target.value === "resolved") { const n = window.prompt("How was this resolved? (required)"); if (!n?.trim()) return; change(x.id, { status: "resolved", resolution: n.trim() }); } else change(x.id, { status: e.target.value }); }}>{["open", "legal_review", "escalated", "rejected", "accepted", "resolved"].map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}</Select> : <StatusBadge status={x.status} />}</td><td className="td"><Badge>{x.source}</Badge></td></tr>)}</tbody></Table><Pagination page={r.page} onPage={setOffset} /></>}</Async>
      <AddFinding open={add} onClose={() => setAdd(false)} members={meta.data?.data.members ?? []} />
    </Panel>
  );
}

function AddFinding({ open, onClose, members }: { open: boolean; onClose: () => void; members: { id: string; name: string }[] }) {
  const toast = useToast(); const docs = useGet<{ id: string; name: string }[]>(open ? "/documents?limit=200&sort=name&dir=asc" : null);
  const [v, setV] = useState({ documentId: "", category: "Policy deviations", level: "medium", title: "", explanation: "", suggestedAction: "", ownerId: "", dueDate: "" });
  const mk = useAct(async () => api("/findings", { json: { ...v, documentId: v.documentId || null, ownerId: v.ownerId || null, dueDate: v.dueDate || null } }), ["/findings", "/documents"]);
  const ok = v.title.trim().length >= 3 && v.explanation.trim().length >= 3;
  return <Modal open={open} onClose={onClose} wide title="Add a risk finding" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!ok} loading={mk.isPending} onClick={async () => { try { await mk.mutateAsync(); toast.success("Finding added"); onClose(); } catch (e) { toast.error(e); } }}>Add finding</Button></>}><div className="grid gap-3 sm:grid-cols-2">
    <Field label="Title"><Input value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field><Field label="Severity"><Select value={v.level} onChange={(e) => setV({ ...v, level: e.target.value })}>{["critical", "high", "medium", "low", "info"].map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}</Select></Field>
    <Field label="Category"><Select value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>{["Unlimited liability", "Unfavorable termination", "Indemnification exposure", "Missing contractual protections", "Jurisdiction concerns", "Missing title evidence", "Inconsistent property information", "Payment schedule conflicts", "Expired documentation", "Agreement inconsistencies", "Liquidity risk indicators", "Financial covenant exceptions", "Unusual transactions", "Reconciliation discrepancies", "Missing supporting documents", "Missing documentation", "Policy deviations", "Expired records", "Incomplete approvals", "Audit evidence gaps"].map((c) => <option key={c}>{c}</option>)}</Select></Field>
    <Field label="Related document"><Select value={v.documentId} onChange={(e) => setV({ ...v, documentId: e.target.value })}><option value="">None</option>{docs.data?.data.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
    <Field label="Explanation" className="sm:col-span-2"><Textarea rows={3} value={v.explanation} onChange={(e) => setV({ ...v, explanation: e.target.value })} /></Field><Field label="Suggested action" className="sm:col-span-2"><Input value={v.suggestedAction} onChange={(e) => setV({ ...v, suggestedAction: e.target.value })} /></Field>
    <Field label="Owner"><Select value={v.ownerId} onChange={(e) => setV({ ...v, ownerId: e.target.value })}><option value="">Unassigned</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field><Field label="Due date"><Input type="date" value={v.dueDate} onChange={(e) => setV({ ...v, dueDate: e.target.value })} /></Field></div></Modal>;
}

function Overview() {
  const q = useGet<{ byLevel: { k: string; n: number }[]; byCategory: { k: string; n: number }[]; history: { wk: string; opened: number; closed: number }[]; overdue: number }>("/findings/overview");
  return <Async q={q}>{({ data: d }) => <div className="space-y-5">
    <div className="panel grid grid-cols-2 divide-x divide-line sm:grid-cols-6">{["critical", "high", "medium", "low", "info"].map((l) => <a key={l} href={`/risk?level=${l}`} className="block px-4 py-3 hover:bg-sunken"><div className="text-xs text-ink-soft">{LEVEL_LABEL[l]}</div><div className="text-2xl font-semibold tabular">{d.byLevel.find((x) => x.k === l)?.n ?? 0}</div></a>)}<a href="/risk?tab=register" className="block px-4 py-3 hover:bg-sunken"><div className="text-xs text-ink-soft">Overdue</div><div className="text-2xl font-semibold tabular text-risk-critical">{d.overdue}</div></a></div>
    <div className="grid gap-5 lg:grid-cols-2"><Panel title="Open findings by category"><div className="h-[300px]"><ResponsiveContainer><BarChart data={d.byCategory} layout="vertical" margin={{ left: 40 }}><XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} /><YAxis type="category" dataKey="k" width={190} tick={{ fontSize: 11 }} /><Tooltip /><Bar dataKey="n" name="Open findings" fill="#00696A" radius={[0, 3, 3, 0]} /></BarChart></ResponsiveContainer></div></Panel>
      <Panel title="Risk history (weekly)"><div className="h-[300px]">{d.history.length ? <ResponsiveContainer><LineChart data={d.history}><CartesianGrid strokeDasharray="3 3" stroke="#E6E1D8" /><XAxis dataKey="wk" tick={{ fontSize: 11 }} /><YAxis allowDecimals={false} tick={{ fontSize: 11 }} /><Tooltip /><Legend wrapperStyle={{ fontSize: 12 }} /><Line dataKey="opened" name="Raised" stroke="#C2570C" strokeWidth={2} /><Line dataKey="closed" name="Closed" stroke="#3B7A57" strokeWidth={2} /></LineChart></ResponsiveContainer> : <EmptyState title="No history yet" />}</div></Panel></div></div>}</Async>;
}

function Deadlines() {
  const [days, setDays] = useState(180); const q = useGet<{ kind: string; id: string; title: string; date: string; href: string; sub: string }[]>(`/risk/deadlines?days=${days}`);
  return <Panel flush title="Upcoming deadlines" actions={<><Select aria-label="Window" className="h-7 w-[120px] text-xs" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={30}>30 days</option><option value={90}>90 days</option><option value={180}>180 days</option><option value={365}>1 year</option></Select><Button size="sm" variant="ghost" icon={<Download className="h-3.5 w-3.5" />} onClick={() => exportCsv(q.data?.data ?? [], "deadlines.csv")}>Export</Button></>}>
    <Async q={q}>{({ data }) => !data.length ? <EmptyState title="Nothing due in this window" /> : <Table><thead><tr><th className="th">Date</th><th className="th">Item</th><th className="th">Type</th><th className="th">Days left</th></tr></thead><tbody>{data.map((x) => { const left = Math.round((new Date(x.date).getTime() - Date.now()) / 86400000); return <tr key={x.kind + x.id}><td className="td whitespace-nowrap tabular">{fmtDate(x.date)}</td><td className="td"><Link className="link" href={x.href}>{x.title}</Link><div className="text-xs text-ink-faint">{x.sub}</div></td><td className="td"><Badge tone={x.kind === "expiry" ? "high" : "neutral"}>{x.kind === "expiry" ? "Contract expiry" : "Task"}</Badge></td><td className="td tabular">{left}</td></tr>; })}</tbody></Table>}</Async></Panel>;
}

type Policy = { id: string; name: string; industry: string; rules: { thresholds: Record<string, number>; disabledRules: string[]; levelOverrides: Record<string, string> } };
const RULE_IDS = ["LIAB-UNLIMITED", "LIAB-NO-CAP", "IND-BROAD", "IND-ONE-SIDED", "TERM-UNILATERAL", "TERM-IMMEDIATE", "TERM-LONG-NOTICE", "AUTO-RENEW", "GOVLAW-MISSING", "DISPUTE-MISSING", "JURIS-EXCLUSIVE", "CONF-PERPETUAL", "IP-BROAD", "PENALTY-INTEREST", "PENALTY-LD", "PAY-LONG", "NONCOMPETE", "ASSIGN-FREE", "AMBIG-DISCRETION", "AMBIG-VAGUE", "SIG-MISSING", "DATE-CONFLICT", "RE-POSSESSION-REMEDY", "RE-FORFEIT", "RE-TITLE-EVIDENCE", "RE-FORCE-EXTENSION", "RE-ESCALATION", "RE-LOCKIN", "RE-PAYMENT-SUM", "FIN-CROSS-DEFAULT", "FIN-MAC", "FIN-PREPAY", "FIN-PERSONAL-GUARANTEE", "FIN-ON-DEMAND"];
function Policies() {
  const { can } = useMe(); const toast = useToast(); const q = useGet<Policy[]>("/org/review-policies"); const [sel, setSel] = useState<string>("");
  const save = useAct(async (a: { id: string; body: Record<string, unknown> }) => api(`/org/review-policies/${a.id}`, { method: "PUT", json: a.body }), ["/org/review-policies"]);
  return <div className="grid gap-5 lg:grid-cols-[1fr_380px]">
    <Async q={q}>{({ data }) => { const p = data.find((x) => x.id === sel) ?? data[0]; if (!p) return <EmptyState title="No policies" />; return <Panel title={<span className="flex items-center gap-2"><Select aria-label="Policy" className="h-8 w-[340px]" value={p.id} onChange={(e) => setSel(e.target.value)}>{data.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></span>}>
      <h3 className="mb-2 text-sm font-semibold">Thresholds</h3><div className="grid gap-3 sm:grid-cols-3">{Object.entries(p.rules.thresholds).map(([k, v]) => <Field key={k} label={k.replace(/([A-Z])/g, " $1").replace(/^max/, "Max").toLowerCase()}><Input type="number" defaultValue={v} disabled={!can("settings:manage")} onBlur={async (e) => { const n = Number(e.target.value); if (n !== v) { try { await save.mutateAsync({ id: p.id, body: { thresholds: { [k]: n } } }); toast.success("Policy updated. Re-run reviews to apply."); } catch (x) { toast.error(x); } } }} /></Field>)}</div>
      <h3 className="mb-2 mt-5 text-sm font-semibold">Rules</h3><div className="grid gap-1 sm:grid-cols-2">{RULE_IDS.map((r) => <label key={r} className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!can("settings:manage")} checked={!p.rules.disabledRules.includes(r)} onChange={async (e) => { const dis = e.target.checked ? p.rules.disabledRules.filter((x) => x !== r) : [...p.rules.disabledRules, r]; try { await save.mutateAsync({ id: p.id, body: { disabledRules: dis } }); } catch (x) { toast.error(x); } }} /><code className="text-xs">{r}</code></label>)}</div>
      {!can("settings:manage") && <p className="mt-3 text-xs text-ink-faint">Only admins can change policies.</p>}</Panel>; }}</Async>
    <Panel title="How risk scores work (fortiv-risk-v1)"><ol className="list-decimal space-y-1.5 pl-4 text-sm"><li>Each open finding contributes weight x (0.5 + 0.5 x confidence). Weights: critical 40, high 20, medium 8, low 3, informational 0.</li><li>Accepted or resolved findings stop counting.</li><li>Score = sum, capped at 100.</li><li>Bands: 70+ critical, 45+ high, 20+ medium, 1+ low, 0 informational.</li><li>Any open critical finding rates the document at least high; any open high finding at least medium.</li></ol><div className="mt-3"><Disclaimer>The score is a triage aid for reviewers. It is not a legal opinion or a compliance certification.</Disclaimer></div></Panel>
  </div>;
}
