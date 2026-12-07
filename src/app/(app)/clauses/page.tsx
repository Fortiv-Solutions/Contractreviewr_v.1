"use client";
import { useState } from "react";
import { Plus } from "lucide-react";
import { api, useAct, useGet } from "@/lib/client/api";
import { Async, Badge, Button, ConfirmDialog, EmptyState, Field, Input, Modal, PageHeader, Panel, Select, Textarea, useToast } from "@/components/ui";
import { useMe } from "@/lib/client/session";

type Clause = { id: string; clauseType: string; title: string; text: string; approved: boolean; industry: string | null };
const TYPES = ["liability", "indemnity", "termination", "confidentiality", "governing_law", "jurisdiction", "dispute_resolution", "payment", "renewal", "ip", "warranties", "force_majeure", "assignment", "possession", "title", "interest", "security"];

export default function ClausesPage() {
  const { can } = useMe(); const toast = useToast(); const [type, setType] = useState(""), [q, setQ] = useState("");
  const list = useGet<Clause[]>(`/clause-library?${new URLSearchParams({ ...(type ? { clauseType: type } : {}), ...(q ? { q } : {}) })}`);
  const [edit, setEdit] = useState<Partial<Clause> | null>(null), [del, setDel] = useState<Clause | null>(null);
  const save = useAct(async (c: Partial<Clause>) => (c.id ? api(`/clause-library/${c.id}`, { method: "PATCH", json: { clauseType: c.clauseType, title: c.title, text: c.text, approved: c.approved } }) : api("/clause-library", { json: { clauseType: c.clauseType, title: c.title, text: c.text, approved: c.approved ?? true } })), ["/clause-library"]);
  const rm = useAct(async (id: string) => api(`/clause-library/${id}`, { method: "DELETE" }), ["/clause-library"]);
  const valid = !!edit?.clauseType && (edit.title?.trim().length ?? 0) >= 2 && (edit.text?.trim().length ?? 0) >= 10;
  return (
    <>
      <PageHeader title="Clause library" sub="Approved wording and fallback positions. Reviews compare clauses against these, and alternative wording starts from them." actions={can("knowledge:write") && <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setEdit({ clauseType: "liability", approved: true })}>Add clause</Button>} />
      <div className="mb-4 flex flex-wrap gap-2"><Input aria-label="Search clauses" placeholder="Search clause text" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-xs" /><Select aria-label="Clause type" className="w-[200px]" value={type} onChange={(e) => setType(e.target.value)}><option value="">All clause types</option>{TYPES.map((t) => <option key={t} value={t}>{t.replace(/_/g, " ")}</option>)}</Select></div>
      <Async q={list} rows={4}>{({ data }) => !data.length ? <Panel><EmptyState title="No clauses found" body="Add approved clause wording so reviewers can compare against it." action={can("knowledge:write") ? <Button variant="primary" onClick={() => setEdit({ clauseType: "liability", approved: true })}>Add clause</Button> : undefined} /></Panel> : (
        <div className="grid gap-3 lg:grid-cols-2">{data.map((c) => <Panel key={c.id} title={<span className="flex items-center gap-2">{c.title}<Badge tone="brand">{c.clauseType.replace(/_/g, " ")}</Badge>{!c.approved && <Badge tone="medium">Not approved</Badge>}</span>} actions={can("knowledge:write") && <><Button size="sm" variant="ghost" onClick={() => setEdit(c)}>Edit</Button><Button size="sm" variant="ghost" onClick={() => setDel(c)}>Delete</Button></>}><p className="whitespace-pre-wrap text-sm leading-relaxed">{c.text}</p></Panel>)}</div>)}</Async>
      <Modal open={!!edit} onClose={() => setEdit(null)} wide title={edit?.id ? "Edit clause" : "Add clause"} footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" disabled={!valid} loading={save.isPending} onClick={async () => { try { await save.mutateAsync(edit!); toast.success("Saved"); setEdit(null); } catch (e) { toast.error(e); } }}>Save clause</Button></>}>
        <div className="space-y-3"><div className="grid grid-cols-2 gap-3"><Field label="Clause type"><Select value={edit?.clauseType ?? ""} onChange={(e) => setEdit({ ...edit, clauseType: e.target.value })}>{TYPES.map((t) => <option key={t} value={t}>{t.replace(/_/g, " ")}</option>)}</Select></Field><Field label="Title"><Input value={edit?.title ?? ""} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field></div><Field label="Approved wording" hint="At least 10 characters."><Textarea rows={7} value={edit?.text ?? ""} onChange={(e) => setEdit({ ...edit, text: e.target.value })} /></Field><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={edit?.approved ?? true} onChange={(e) => setEdit({ ...edit, approved: e.target.checked })} />Approved for use</label></div>
      </Modal>
      <ConfirmDialog open={!!del} onClose={() => setDel(null)} danger title="Delete this clause?" body={`"${del?.title}" will be removed from the library.`} confirmLabel="Delete" loading={rm.isPending} onConfirm={async () => { try { await rm.mutateAsync(del!.id); toast.success("Deleted"); setDel(null); } catch (e) { toast.error(e); } }} />
    </>
  );
}
