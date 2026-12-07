"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { CheckCircle2, FileUp, XCircle } from "lucide-react";
import { api, bytes, useGet, useInvalidate } from "@/lib/client/api";
import { Button, cn, Field, Input, Modal, Select, useToast } from "./ui";

type Meta = { folders: { id: string; name: string }[]; parties: { id: string; name: string; kind: string }[]; properties: { id: string; name: string }[]; matters: { id: string; name: string }[]; loans: { id: string; name: string }[]; docTypes: { id: string; label: string }[] };
type Result = { name: string; ok: boolean; documentId?: string; error?: string; code?: string; duplicateOf?: string | null };
const ACCEPT = ".pdf,.docx,.xlsx,.xls,.csv,.txt,.png,.jpg,.jpeg,.tif,.tiff,.webp";

export function UploadModal({ open, onClose, defaults, onDone }: { open: boolean; onClose: () => void; defaults?: Partial<Record<"propertyId" | "matterId" | "loanId" | "partyId" | "folderId", string>>; onDone?: (r: Result[]) => void }) {
  const meta = useGet<Meta>(open ? "/documents/meta" : null); const toast = useToast(); const inv = useInvalidate();
  const [files, setFiles] = useState<File[]>([]), [drag, setDrag] = useState(false), [busy, setBusy] = useState(false), [res, setRes] = useState<Result[] | null>(null);
  const [o, setO] = useState({ docType: "", folderId: defaults?.folderId ?? "", partyId: defaults?.partyId ?? "", propertyId: defaults?.propertyId ?? "", matterId: defaults?.matterId ?? "", loanId: defaults?.loanId ?? "", tags: "", restricted: false });
  const input = useRef<HTMLInputElement>(null); const m = meta.data?.data;
  // Copy the FileList before the state updater runs: the caller clears the input right after this call.
  const add = (list: FileList | File[]) => { const picked = Array.from(list); setFiles((f) => [...f, ...picked].slice(0, 20)); };
  const close = () => { setFiles([]); setRes(null); onClose(); };
  async function submit(allowDuplicate = false) {
    setBusy(true);
    try {
      const form = new FormData(); (res ? files.filter((f) => res.find((r) => r.name === f.name && r.code === "duplicate")) : files).forEach((f) => form.append("files", f));
      for (const [k, v] of Object.entries(o)) if (v && k !== "restricted") form.append(k, String(v)); if (o.restricted) form.append("restricted", "1"); if (allowDuplicate) form.append("allowDuplicate", "1");
      const r = await api<Result[]>("/documents", { form }); const merged = allowDuplicate && res ? [...res.filter((x) => x.code !== "duplicate"), ...r.data] : r.data; setRes(merged); inv("/documents"); inv("/dashboard"); onDone?.(merged);
      const okN = merged.filter((x) => x.ok).length; if (okN) toast.success(`${okN} file(s) uploaded. Processing has started.`);
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  }
  const dupes = res?.filter((r) => r.code === "duplicate") ?? [];
  return (
    <Modal open={open} onClose={close} wide title="Upload documents" footer={res ? <><Button onClick={close}>Done</Button>{dupes.length > 0 && <Button variant="secondary" loading={busy} onClick={() => submit(true)}>Upload {dupes.length} duplicate(s) anyway</Button>}</> : <><Button onClick={close}>Cancel</Button><Button variant="primary" loading={busy} disabled={!files.length} onClick={() => submit()}>Upload {files.length || ""} file{files.length === 1 ? "" : "s"}</Button></>}>
      {res ? (
        <ul className="space-y-1.5" aria-label="Upload results">{res.map((r) => <li key={r.name} className="flex items-start gap-2 rounded-lg border border-line px-3 py-2 text-sm">{r.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-risk-low" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-risk-critical" />}<span className="min-w-0 flex-1"><span className="block truncate font-medium">{r.name}</span>{r.ok ? <span className="text-xs text-ink-soft">Queued for processing. <Link className="link" href={`/documents/${r.documentId}`} onClick={close}>Open</Link></span> : <span className="text-xs text-risk-critical">{r.error}</span>}</span></li>)}</ul>
      ) : (
        <div className="space-y-4">
          <div onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }} onClick={() => input.current?.click()} role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && input.current?.click()} className={cn("flex cursor-pointer flex-col items-center rounded-xl border-2 border-dashed px-4 py-8 text-center", drag ? "border-brand bg-brand-soft/50" : "border-line-strong hover:bg-sunken")}>
            <FileUp className="h-7 w-7 text-ink-faint" /><p className="mt-2 text-sm font-medium">Drop files here or choose files</p><p className="text-xs text-ink-soft">PDF, DOCX, XLSX, CSV, TXT and images. Up to 25 MB each, 20 files at a time.</p>
            <input ref={input} data-testid="file-input" type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ""; }} />
          </div>
          {files.length > 0 && <ul className="max-h-36 space-y-1 overflow-y-auto scroll-thin">{files.map((f, i) => <li key={i} className="flex items-center justify-between rounded-md bg-sunken px-3 py-1.5 text-sm"><span className="truncate">{f.name}</span><span className="ml-3 flex shrink-0 items-center gap-2 text-xs text-ink-soft">{bytes(f.size)}<button aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((_, j) => j !== i))} className="text-ink-faint hover:text-risk-critical">Remove</button></span></li>)}</ul>}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Document type" hint="Leave on automatic to classify from the content."><Select value={o.docType} onChange={(e) => setO({ ...o, docType: e.target.value })}><option value="">Detect automatically</option>{m?.docTypes.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</Select></Field>
            <Field label="Folder"><Select value={o.folderId} onChange={(e) => setO({ ...o, folderId: e.target.value })}><option value="">No folder</option>{m?.folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select></Field>
            <Field label="Client or party"><Select value={o.partyId} onChange={(e) => setO({ ...o, partyId: e.target.value })}><option value="">None</option>{m?.parties.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.kind})</option>)}</Select></Field>
            <Field label="Property"><Select value={o.propertyId} onChange={(e) => setO({ ...o, propertyId: e.target.value })}><option value="">None</option>{m?.properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
            <Field label="Matter"><Select value={o.matterId} onChange={(e) => setO({ ...o, matterId: e.target.value })}><option value="">None</option>{m?.matters.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
            <Field label="Loan application"><Select value={o.loanId} onChange={(e) => setO({ ...o, loanId: e.target.value })}><option value="">None</option>{m?.loans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
            <Field label="Tags" hint="Comma separated"><Input value={o.tags} onChange={(e) => setO({ ...o, tags: e.target.value })} placeholder="nda, 2025, priority" /></Field>
            <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={o.restricted} onChange={(e) => setO({ ...o, restricted: e.target.checked })} />Restrict to me and admins</label>
          </div>
        </div>
      )}
    </Modal>
  );
}
