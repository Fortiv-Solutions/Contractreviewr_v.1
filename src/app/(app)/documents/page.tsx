"use client";
import Link from "next/link";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Archive, Download, FolderPlus, MoreHorizontal, Search, Upload, UserPlus } from "lucide-react";
import { api, bytes, fmtDate, qs, useAct, useGet } from "@/lib/client/api";
import { Async, Badge, Button, ConfirmDialog, EmptyState, Field, Input, Menu, Modal, PageHeader, Pagination, Panel, RiskBadge, Select, SortTh, StatusBadge, Table, useToast } from "@/components/ui";
import { UploadModal } from "@/components/upload";
import { useMe } from "@/lib/client/session";

type Doc = { id: string; name: string; docType: string | null; status: string; reviewStatus: string; riskScore: number | null; riskLevel: string | null; ownerName: string | null; partyName: string | null; propertyName: string | null; matterTitle: string | null; expiryDate: string | null; currentVersion: number; createdAt: string; tags: string[]; sizeBytes: number; archivedAt: string | null; restricted: boolean };
type Meta = { folders: { id: string; name: string }[]; members: { id: string; name: string }[]; docTypes: { id: string; label: string }[]; tags: string[] };
const typeLabel = (m: Meta | undefined, t: string | null) => (t ? m?.docTypes.find((x) => x.id === t)?.label ?? t : "Unclassified");

export default function DocumentsPage() {
  const sp = useSearchParams(), router = useRouter(), path = usePathname(); const toast = useToast(); const { can } = useMe();
  const get = (k: string) => sp.get(k) ?? "";
  const [search, setSearch] = useState(get("q")); const [sel, setSel] = useState<string[]>([]); const [upload, setUpload] = useState(false); const [folders, setFolders] = useState(false); const [confirm, setConfirm] = useState<null | { ids: string[] }>(null); const [prompt, setPrompt] = useState<null | { action: "tag" | "assign" | "set_review" | "move" }>(null);
  const set = (patch: Record<string, string | number | null>) => { const p = new URLSearchParams(sp.toString()); for (const [k, v] of Object.entries(patch)) { if (v === null || v === "") p.delete(k); else p.set(k, String(v)); } if (!("offset" in patch)) p.delete("offset"); router.replace(`${path}?${p.toString()}`); setSel([]); };
  useEffect(() => { const t = setTimeout(() => { if (search !== get("q")) set({ q: search }); }, 300); return () => clearTimeout(t); }, [search]); // eslint-disable-line react-hooks/exhaustive-deps
  const limit = 25, offset = Number(get("offset") || 0), sort = get("sort") || "created_at", dir = get("dir") || "desc";
  const query = qs({ q: get("q"), status: get("status"), type: get("type"), review: get("review"), risk: get("risk"), folderId: get("folderId"), tag: get("tag"), ownerId: get("ownerId"), from: get("from"), to: get("to"), archived: get("archived") === "1" ? 1 : 0, expiringDays: get("expiringDays"), limit, offset, sort, dir, all: get("all") });
  const list = useGet<Doc[]>(`/documents${query}`, { poll: (d) => (d?.page?.pending || d?.data.some((x) => ["uploaded", "processing"].includes(x.status)) ? 2500 : false) });
  const meta = useGet<Meta>("/documents/meta");
  const bulk = useAct(async (a: { ids: string[]; action: string; value?: string }) => api("/documents/bulk", { json: a }), ["/documents", "/dashboard"]);
  const run = async (ids: string[], action: string, value?: string, msg?: string) => { try { await bulk.mutateAsync({ ids, action, value }); toast.success(msg ?? "Done"); setSel([]); } catch (e) { toast.error(e); } };
  const rows = list.data?.data ?? []; const allSel = rows.length > 0 && rows.every((r) => sel.includes(r.id));
  const onSort = (id: string) => set({ sort: id, dir: sort === id && dir === "desc" ? "asc" : "desc" });
  const filtersOn = ["status", "type", "review", "risk", "folderId", "tag", "ownerId", "from", "to", "archived", "expiringDays"].some((k) => get(k));
  const mdata = meta.data?.data;

  return (
    <>
      <PageHeader title={get("archived") === "1" ? "Archived documents" : "Documents"} sub="Every upload is classified, extracted, risk-reviewed and indexed. Status reflects real processing."
        actions={<>{can("documents:write") && <Button icon={<FolderPlus className="h-4 w-4" />} onClick={() => setFolders(true)}>Folders</Button>}{can("documents:write") && <Button variant="primary" icon={<Upload className="h-4 w-4" />} onClick={() => setUpload(true)}>Upload</Button>}</>} />
      <Panel flush>
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <div className="relative min-w-[220px] flex-1"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-ink-faint" /><Input aria-label="Search documents" placeholder="Search names, tags and document text" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-8" /></div>
          <Select aria-label="Status" className="w-[140px]" value={get("status")} onChange={(e) => set({ status: e.target.value })}><option value="">Any status</option><option value="processed">Processed</option><option value="processing,uploaded">In progress</option><option value="failed,needs_review">Needs attention</option></Select>
          <Select aria-label="Document type" className="w-[170px]" value={get("type")} onChange={(e) => set({ type: e.target.value })}><option value="">Any type</option><option value="agreements">All agreements</option><option value="financial">Financial documents</option>{mdata?.docTypes.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</Select>
          <Select aria-label="Risk" className="w-[130px]" value={get("risk")} onChange={(e) => set({ risk: e.target.value })}><option value="">Any risk</option><option value="high">High or critical</option><option value="medium">Medium</option><option value="low">Low</option><option value="unrated">Not rated</option></Select>
          <Select aria-label="Review status" className="w-[150px]" value={get("review")} onChange={(e) => set({ review: e.target.value })}><option value="">Any review status</option><option value="pending">Pending review</option><option value="not_started">Not started</option><option value="in_review">In review</option><option value="approved">Approved</option><option value="rejected">Rejected</option></Select>
          <Select aria-label="Folder" className="w-[140px]" value={get("folderId")} onChange={(e) => set({ folderId: e.target.value })}><option value="">Any folder</option><option value="none">No folder</option>{mdata?.folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select>
          <Select aria-label="Tag" className="w-[120px]" value={get("tag")} onChange={(e) => set({ tag: e.target.value })}><option value="">Any tag</option>{mdata?.tags.map((t) => <option key={t}>{t}</option>)}</Select>
          <Input aria-label="Uploaded from" type="date" className="w-[140px]" value={get("from")} onChange={(e) => set({ from: e.target.value })} /><Input aria-label="Uploaded to" type="date" className="w-[140px]" value={get("to")} onChange={(e) => set({ to: e.target.value })} />
          {filtersOn && <Button variant="ghost" size="sm" onClick={() => router.replace(path)}>Clear filters</Button>}
        </div>
        {sel.length > 0 && can("documents:write") && (
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-brand-soft/50 px-3 py-2 text-sm"><b>{sel.length} selected</b>
            <Button size="sm" icon={<Archive className="h-3.5 w-3.5" />} onClick={() => run(sel, get("archived") === "1" ? "unarchive" : "archive", undefined, get("archived") === "1" ? "Restored" : "Archived")}>{get("archived") === "1" ? "Restore" : "Archive"}</Button>
            <Button size="sm" onClick={() => setPrompt({ action: "tag" })}>Add tag</Button><Button size="sm" icon={<UserPlus className="h-3.5 w-3.5" />} onClick={() => setPrompt({ action: "assign" })}>Assign reviewer</Button><Button size="sm" onClick={() => setPrompt({ action: "set_review" })}>Set review status</Button><Button size="sm" onClick={() => setPrompt({ action: "move" })}>Move to folder</Button>
            <Button size="sm" onClick={() => run(sel, "reprocess", undefined, "Reprocessing started")}>Reprocess</Button>{can("documents:delete") && <Button size="sm" variant="danger" onClick={() => setConfirm({ ids: sel })}>Delete</Button>}
            <button className="ml-auto text-xs link" onClick={() => setSel([])}>Clear selection</button></div>)}
        <Async q={list} rows={6}>{(r) => !r.data.length ? (
          <EmptyState title={filtersOn || get("q") ? "No documents match these filters" : "No documents yet"} body={filtersOn || get("q") ? "Try removing a filter or searching for different words." : "Upload agreements, statements or other files to start extracting and reviewing."} action={filtersOn || get("q") ? <Button onClick={() => { setSearch(""); router.replace(path); }}>Clear filters</Button> : can("documents:write") ? <Button variant="primary" icon={<Upload className="h-4 w-4" />} onClick={() => setUpload(true)}>Upload documents</Button> : undefined} />
        ) : (
          <>
            <Table><thead><tr>
              <th className="th w-8"><input type="checkbox" aria-label="Select all" checked={allSel} onChange={(e) => setSel(e.target.checked ? rows.map((x) => x.id) : [])} /></th>
              <SortTh id="name" label="Document" sort={sort} dir={dir} onSort={onSort} /><SortTh id="doc_type" label="Type" sort={sort} dir={dir} onSort={onSort} /><th className="th">Client / entity</th><SortTh id="created_at" label="Uploaded" sort={sort} dir={dir} onSort={onSort} /><th className="th">Owner</th><SortTh id="status" label="Processing" sort={sort} dir={dir} onSort={onSort} /><SortTh id="risk_score" label="Risk" sort={sort} dir={dir} onSort={onSort} /><th className="th">Review</th><SortTh id="expiry_date" label="Expiry" sort={sort} dir={dir} onSort={onSort} /><th className="th">Ver.</th><th className="th w-8"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{rows.map((d) => (
                <tr key={d.id} className="hover:bg-sunken/50"><td className="td"><input type="checkbox" aria-label={`Select ${d.name}`} checked={sel.includes(d.id)} onChange={(e) => setSel(e.target.checked ? [...sel, d.id] : sel.filter((x) => x !== d.id))} /></td>
                  <td className="td max-w-[320px]"><Link href={`/documents/${d.id}`} className="block truncate font-medium hover:text-brand">{d.name}</Link><div className="mt-0.5 flex flex-wrap gap-1">{d.restricted && <Badge tone="info">Restricted</Badge>}{d.tags.filter((t) => t !== "synthetic" && t !== "demo").slice(0, 3).map((t) => <Badge key={t}>{t}</Badge>)}</div></td>
                  <td className="td whitespace-nowrap">{typeLabel(mdata, d.docType)}</td><td className="td max-w-[180px] truncate text-ink-soft">{d.partyName ?? d.propertyName ?? d.matterTitle ?? "-"}</td><td className="td whitespace-nowrap text-ink-soft">{fmtDate(d.createdAt)}</td><td className="td whitespace-nowrap text-ink-soft">{d.ownerName ?? "-"}</td>
                  <td className="td"><StatusBadge status={d.status} /></td><td className="td"><RiskBadge level={d.riskLevel} score={d.riskScore} /></td><td className="td"><StatusBadge status={d.reviewStatus} /></td><td className="td whitespace-nowrap tabular text-ink-soft">{fmtDate(d.expiryDate)}</td><td className="td tabular text-ink-soft">v{d.currentVersion}</td>
                  <td className="td"><Menu trigger={<button aria-label={`Actions for ${d.name}`} className="rounded p-1 hover:bg-sunken"><MoreHorizontal className="h-4 w-4" /></button>} items={[{ label: "Open", onClick: () => router.push(`/documents/${d.id}`) }, { label: "Download original", icon: <Download className="h-3.5 w-3.5" />, onClick: () => window.open(`/api/documents/${d.id}/file`, "_blank") }, ...(can("documents:write") ? [{ label: d.archivedAt ? "Restore" : "Archive", onClick: () => run([d.id], d.archivedAt ? "unarchive" : "archive", undefined, d.archivedAt ? "Restored" : "Archived") }, { label: "Reprocess", onClick: () => run([d.id], "reprocess", undefined, "Reprocessing started") }] : []), ...(can("documents:delete") ? [{ label: "Delete", danger: true, onClick: () => setConfirm({ ids: [d.id] }) }] : [])]} /></td></tr>))}</tbody></Table>
            <Pagination page={r.page} onPage={(o) => set({ offset: o })} />
          </>)}</Async>
      </Panel>
      <UploadModal open={upload} onClose={() => setUpload(false)} />
      <ConfirmDialog open={!!confirm} onClose={() => setConfirm(null)} danger title={`Delete ${confirm?.ids.length === 1 ? "this document" : `${confirm?.ids.length} documents`}?`} body="This permanently removes the document, its versions, extracted data and search index. Related findings are removed too. This cannot be undone. Consider archiving instead." confirmLabel="Delete permanently" loading={bulk.isPending} onConfirm={async () => { await run(confirm!.ids, "delete", undefined, "Deleted"); setConfirm(null); }} />
      <BulkPrompt prompt={prompt} onClose={() => setPrompt(null)} meta={mdata} onRun={async (a, v) => { await run(sel, a, v, "Updated"); setPrompt(null); }} />
      <FoldersModal open={folders} onClose={() => setFolders(false)} />
    </>
  );
}

function BulkPrompt({ prompt, onClose, meta, onRun }: { prompt: { action: "tag" | "assign" | "set_review" | "move" } | null; onClose: () => void; meta?: Meta; onRun: (a: string, v: string) => void }) {
  const [v, setV] = useState(""); useEffect(() => setV(""), [prompt?.action]);
  const a = prompt?.action; const title = { tag: "Add a tag", assign: "Assign a reviewer", set_review: "Set review status", move: "Move to folder" }[a ?? "tag"];
  return (
    <Modal open={!!prompt} onClose={onClose} title={title} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={a !== "move" && !v} onClick={() => onRun(a!, v)}>Apply</Button></>}>
      {a === "tag" && <Field label="Tag"><Input value={v} onChange={(e) => setV(e.target.value)} placeholder="e.g. priority" /></Field>}
      {a === "assign" && <Field label="Reviewer"><Select value={v} onChange={(e) => setV(e.target.value)}><option value="">Choose a member</option>{meta?.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>}
      {a === "set_review" && <Field label="Status"><Select value={v} onChange={(e) => setV(e.target.value)}><option value="">Choose a status</option><option value="not_started">Not started</option><option value="in_review">In review</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="changes_requested">Changes requested</option></Select></Field>}
      {a === "move" && <Field label="Folder"><Select value={v} onChange={(e) => setV(e.target.value)}><option value="">No folder</option>{meta?.folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select></Field>}
    </Modal>
  );
}

function FoldersModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const q = useGet<{ id: string; name: string }[]>(open ? "/folders" : null); const toast = useToast(); const [name, setName] = useState(""); const [del, setDel] = useState<string | null>(null);
  const add = useAct(async () => api("/folders", { json: { name } }), ["/folders", "/documents/meta"]); const rm = useAct(async (id: string) => api(`/folders/${id}`, { method: "DELETE" }), ["/folders", "/documents"]);
  const ren = useAct(async (a: { id: string; name: string }) => api(`/folders/${a.id}`, { method: "PATCH", json: { name: a.name } }), ["/folders", "/documents/meta"]);
  return (
    <Modal open={open} onClose={onClose} title="Folders" footer={<Button onClick={onClose}>Close</Button>}>
      <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (!name.trim()) return; try { await add.mutateAsync(); setName(""); toast.success("Folder created"); } catch (x) { toast.error(x); } }}><Input aria-label="New folder name" placeholder="New folder name" value={name} onChange={(e) => setName(e.target.value)} /><Button type="submit" variant="primary" loading={add.isPending}>Create</Button></form>
      <ul className="mt-3 divide-y divide-line rounded-lg border border-line">{q.data?.data.length ? q.data.data.map((f) => <li key={f.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm"><span>{f.name}</span><span className="flex gap-1"><Button size="sm" variant="ghost" onClick={async () => { const n = window.prompt("Rename folder", f.name); if (n?.trim()) { try { await ren.mutateAsync({ id: f.id, name: n.trim() }); } catch (x) { toast.error(x); } } }}>Rename</Button>{del === f.id ? <Button size="sm" variant="danger" onClick={async () => { await rm.mutateAsync(f.id); setDel(null); toast.success("Folder deleted. Its documents are kept."); }}>Confirm delete</Button> : <Button size="sm" variant="ghost" onClick={() => setDel(f.id)}>Delete</Button>}</span></li>) : <li className="px-3 py-4 text-center text-sm text-ink-soft">No folders yet.</li>}</ul>
    </Modal>
  );
}
