"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Fragment, useState } from "react";
import { Sparkles, Upload } from "lucide-react";
import { ago, api, fmtDate, fmtDateTime, useAct, useGet } from "@/lib/client/api";
import { Async, Badge, Button, ConfirmDialog, EmptyState, Panel, RiskBadge, StatusBadge, Table, Tabs, Textarea, useToast, PageHeader } from "@/components/ui";
import { UploadModal } from "@/components/upload";
import { useMe } from "@/lib/client/session";

type Detail = { entity: Record<string, unknown>; documents: { id: string; name: string; typeLabel: string; status: string; riskLevel: string | null; riskScore: number | null; expiryDate: string | null; createdAt: string }[]; notes: { id: string; body: string; userName: string | null; createdAt: string }[]; tasks: { id: string; title: string; status: string; dueDate: string | null; priority: string }[]; timeline: { id: string; action: string; actorLabel: string | null; createdAt: string; entityType: string | null }[]; summary: string; findings: { level: string; n: number }[]; access: string };

export default function EntityDetail() {
  const { type, id } = useParams<{ type: string; id: string }>(); const { can } = useMe(); const toast = useToast(); const router = useRouter();
  const q = useGet<Detail>(`/entities/${type}/${id}`); const [tab, setTab] = useState<"documents" | "tasks" | "notes" | "timeline">("documents"); const [note, setNote] = useState(""), [up, setUp] = useState(false), [del, setDel] = useState(false);
  const add = useAct(async () => api(`/entities/${type}/${id}/notes`, { json: { body: note } }), [`/entities/${type}/${id}`]); const rm = useAct(async () => api(`/entities/${type}/${id}`, { method: "DELETE" }), [`/entities/${type}`]);
  const subj: string = ({ properties: "property", matters: "matter", parties: "party" } as Record<string, string>)[type];
  const defaults = type === "properties" ? { propertyId: id } : type === "matters" ? { matterId: id } : { partyId: id };
  return <Async q={q} rows={8}>{({ data: d }) => { const e = d.entity; const name = String(e.name ?? e.title); return (
    <>
      <div className="mb-1 text-sm text-ink-soft"><Link className="link" href={`/entities/${type}`}>{type === "parties" ? "Clients & parties" : type[0].toUpperCase() + type.slice(1)}</Link> / {name}</div>
      <PageHeader title={name} sub={[e.kind, e.address, e.matterType, e.status].filter(Boolean).map(String).join(" | ")} actions={<>{(subj === "property" || subj === "matter") && <Link href="/agreements" className="btn btn-md btn-secondary">Agreement intelligence</Link>}{can("documents:write") && <Button variant="primary" icon={<Upload className="h-4 w-4" />} onClick={() => setUp(true)}>Upload document</Button>}{can("entities:write") && <Button variant="ghost" onClick={() => setDel(true)}>Delete</Button>}</>} />
      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <div><Tabs value={tab} onChange={setTab} className="mb-3" tabs={[{ id: "documents", label: "Documents", count: d.documents.length }, { id: "tasks", label: "Tasks", count: d.tasks.length }, { id: "notes", label: "Notes", count: d.notes.length }, { id: "timeline", label: "Timeline" }]} />
          {tab === "documents" && <Panel flush>{!d.documents.length ? <EmptyState title="No documents linked" body="Upload a document and link it to this record." /> : <Table><thead><tr><th className="th">Document</th><th className="th">Type</th><th className="th">Status</th><th className="th">Risk</th><th className="th">Expiry</th></tr></thead><tbody>{d.documents.map((x) => <tr key={x.id}><td className="td"><Link className="font-medium hover:text-brand" href={`/documents/${x.id}`}>{x.name}</Link></td><td className="td text-ink-soft">{x.typeLabel}</td><td className="td"><StatusBadge status={x.status} /></td><td className="td"><RiskBadge level={x.riskLevel} score={x.riskScore} /></td><td className="td tabular text-ink-soft">{fmtDate(x.expiryDate)}</td></tr>)}</tbody></Table>}</Panel>}
          {tab === "tasks" && <Panel flush>{!d.tasks.length ? <EmptyState title="No tasks" /> : <ul className="divide-y divide-line">{d.tasks.map((t) => <li key={t.id} className="flex items-center justify-between px-4 py-2 text-sm"><span>{t.title}</span><span className="flex items-center gap-2 text-xs text-ink-soft">{fmtDate(t.dueDate)}<StatusBadge status={t.status} /></span></li>)}</ul>}</Panel>}
          {tab === "notes" && <Panel>{can("entities:write") && <form className="mb-3 space-y-2" onSubmit={async (ev) => { ev.preventDefault(); if (!note.trim()) return; try { await add.mutateAsync(); setNote(""); toast.success("Note added"); } catch (x) { toast.error(x); } }}><Textarea aria-label="New note" rows={2} value={note} onChange={(ev) => setNote(ev.target.value)} placeholder="Add a note" /><Button type="submit" size="sm" variant="primary" loading={add.isPending}>Add note</Button></form>}{!d.notes.length ? <EmptyState title="No notes yet" /> : <ul className="space-y-2">{d.notes.map((n) => <li key={n.id} className="rounded-lg border border-line p-3 text-sm"><div className="text-xs text-ink-soft"><b className="text-ink">{n.userName}</b> {ago(n.createdAt)}</div><p className="mt-1 whitespace-pre-wrap">{n.body}</p></li>)}</ul>}</Panel>}
          {tab === "timeline" && <Panel flush>{!d.timeline.length ? <EmptyState title="No activity yet" /> : <ul className="divide-y divide-line">{d.timeline.map((t) => <li key={t.id} className="flex justify-between gap-3 px-4 py-2 text-sm"><span><b className="font-medium">{t.actorLabel ?? "System"}</b> <span className="text-ink-soft">{t.action.replace(/[._]/g, " ")}</span></span><span className="shrink-0 text-xs text-ink-faint">{fmtDateTime(t.createdAt)}</span></li>)}</ul>}</Panel>}
        </div>
        <div className="space-y-5">
          <Panel title={<span className="flex items-center gap-1.5"><Sparkles className="h-4 w-4 text-brand" />Summary</span>}><p className="text-sm leading-relaxed">{d.summary}</p><div className="mt-2 flex flex-wrap gap-1">{d.findings.map((f) => <RiskBadge key={f.level} level={f.level} score={f.n} />)}</div></Panel>
          <Panel title="Details"><dl className="grid grid-cols-[110px_1fr] gap-y-1 text-sm">{Object.entries(e).filter(([k, v]) => v !== null && v !== "" && !["id", "orgId", "workspaceId", "meta", "isDemo", "developerId", "clientId", "leadId"].includes(k)).map(([k, v]) => <Fragment key={k}><dt className="text-ink-soft">{k.replace(/([A-Z])/g, " $1").toLowerCase()}</dt><dd className="truncate">{/(At|On|Date)$/.test(k) ? fmtDate(String(v).slice(0, 10)) : String(v)}</dd></Fragment>)}</dl>{e.isDemo ? <Badge tone="medium" className="mt-2">Synthetic demo record</Badge> : null}<p className="mt-3 text-xs text-ink-faint">{d.access}</p></Panel>
        </div>
      </div>
      <UploadModal open={up} onClose={() => { setUp(false); q.refetch(); }} defaults={defaults} />
      <ConfirmDialog open={del} onClose={() => setDel(false)} danger title={`Delete ${name}?`} body="Linked documents are kept but unlinked from this record." confirmLabel="Delete" onConfirm={async () => { try { await rm.mutateAsync(); toast.success("Deleted"); router.replace(`/entities/${type}`); } catch (x) { toast.error(x); } }} />
    </>); }}</Async>;
}
