"use client";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, ChevronLeft, ChevronRight, Download, FileText, MessageSquarePlus, RefreshCw, Search, Share2, Sparkles, Trash2, Upload, ZoomIn, ZoomOut } from "lucide-react";
import { ago, api, bytes, fmtDate, fmtDateTime, useAct, useGet, useInvalidate } from "@/lib/client/api";
import { Async, Badge, Button, Confidence, ConfirmDialog, Disclaimer, EmptyState, ErrorState, Field, Input, Loading, Menu, Modal, PageHeader, Progress, RiskBadge, Select, Spinner, StatusBadge, Table, Tabs, Textarea, useToast, cn, LEVEL_LABEL } from "@/components/ui";
import { useMe } from "@/lib/client/session";

type Doc = { id: string; name: string; docType: string | null; docTypeConfidence: number | null; status: string; reviewStatus: string; riskScore: number | null; riskLevel: string | null; pageCount: number | null; currentVersion: number; mimeType: string; sizeBytes: number; expiryDate: string | null; ownerId: string | null; restricted: boolean; tags: string[]; createdAt: string; archivedAt: string | null; owner: { id: string; name: string } | null; party: { id: string; name: string } | null; stages: Stage[]; versions: { version: number; fileName: string; sizeBytes: number; createdAt: string; uploadedBy: string | null }[]; job: { id: string; status: string; attempts: number; maxAttempts: number; lastError: string | null } | null; folderId: string | null };
type Stage = { id: string; stage: string; position: number; status: string; error: string | null; detail: string | null; attempts: number; finishedAt: string | null };
type Page = { pageNumber: number; text: string; extraction: string; confidence: number | null };
type Entity = { id: string; kind: string; label: string; value: string | null; normalized: string | null; page: number | null; excerpt: string | null; confidence: number; verification: "verified" | "uncertain" | "missing"; method: string; userVerified: boolean };
type Finding = { id: string; ruleId: string | null; category: string; clauseType: string | null; level: string; title: string; explanation: string; excerpt: string | null; page: number | null; businessImpact: string | null; suggestedAction: string | null; confidence: number; status: string; ownerId: string | null; ownerName: string | null; dueDate: string | null; source: string; commentCount: number; resolution: string | null; clauseId: string | null };
type Review = { document: { riskScore: number | null; riskLevel: string | null }; review: { summary: string | null; riskScore: number | null; riskLevel: string | null; methodology: string; engine: string; createdAt: string; details: { keyTerms?: { label: string; value: string }[]; counts?: Record<string, number> } } | null; history: { id: string; riskScore: number | null; createdAt: string; engine: string }[]; findings: Finding[]; clauseTable: { clauseId: string; clause: string; clauseType: string; heading: string | null; page: number | null; risk: string | null; explanation: string | null; action: string | null; findingId: string | null; status: string | null; text: string }[]; policies: { id: string; name: string }[] };
type Comment = { id: string; body: string; page: number | null; quote: string | null; kind: string; userName: string | null; createdAt: string };
type Meta = { members: { id: string; name: string }[] };
type Hl = { page: number; text: string; n: number } | null;

const VERIFY_LABEL = { verified: "Found in source", uncertain: "Uncertain", missing: "Not found" } as const;
const VERIFY_TIP = { verified: "Matched a strong pattern in the cited page text. Still confirm before relying on it for a consequential decision.", uncertain: "Weak or ambiguous match. Check the source page.", missing: "No evidence of this in the extracted text. That is not proof it is absent from the document." } as const;
const STAGE_LABEL: Record<string, string> = { upload: "Upload", validation: "File validation", security: "Security checks", extraction: "Text extraction / OCR", layout: "Layout & tables", classification: "Classification", entities: "Entity extraction", clauses: "Clause extraction", financial: "Financial data", risk: "Risk analysis", verification: "Validation", indexing: "Indexing", search: "Search availability" };
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

function highlightRegex(text: string) { const words = norm(text).split(" ").filter(Boolean).slice(0, 14); if (!words.length) return null; try { return new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), "i"); } catch { return null; } }

function PageText({ page, size, hl, term }: { page?: Page; size: number; hl: Hl; term: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const nodes = useMemo(() => {
    if (!page) return null; const text = page.text; const ranges: { s: number; e: number; kind: "hl" | "find" }[] = [];
    if (hl && hl.page === page.pageNumber) { const m = highlightRegex(hl.text)?.exec(text); if (m) ranges.push({ s: m.index, e: m.index + m[0].length, kind: "hl" }); }
    if (term.length > 1) { const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"); let m: RegExpExecArray | null; while ((m = re.exec(text)) && ranges.length < 200) { if (!ranges.some((r) => m!.index < r.e && m!.index + m![0].length > r.s)) ranges.push({ s: m.index, e: m.index + m[0].length, kind: "find" }); } }
    ranges.sort((a, b) => a.s - b.s); const out: React.ReactNode[] = []; let at = 0;
    ranges.forEach((r, i) => { out.push(text.slice(at, r.s)); out.push(<mark key={i} data-hl={r.kind === "hl" ? "1" : undefined} className={r.kind === "hl" ? "rounded bg-risk-medium-bg px-0.5 ring-2 ring-risk-medium/50" : "rounded bg-brand-soft px-0.5"}>{text.slice(r.s, r.e)}</mark>); at = r.e; });
    out.push(text.slice(at)); return out;
  }, [page, hl, term]);
  useEffect(() => { ref.current?.querySelector("[data-hl]")?.scrollIntoView({ block: "center", behavior: "smooth" }); }, [hl, page?.pageNumber]);
  if (!page) return <Loading rows={8} />;
  return <div ref={ref} data-testid="page-text" className="whitespace-pre-wrap break-words font-serif leading-relaxed text-ink" style={{ fontSize: size }}>{nodes}</div>;
}

export default function DocumentPage() {
  const { id } = useParams<{ id: string }>(); const sp = useSearchParams(); const router = useRouter(); const toast = useToast(); const inv = useInvalidate(); const { can, me } = useMe();
  const doc = useGet<Doc>(`/documents/${id}`, { poll: (d) => (d && ["uploaded", "processing"].includes(d.data.status) ? 1500 : false) });
  const d = doc.data?.data; const ready = d?.status === "processed" || d?.status === "needs_review";
  const pagesQ = useGet<Page[]>(d && d.pageCount ? `/documents/${id}/pages?from=1&to=500` : null);
  const review = useGet<Review>(d && d.status === "processed" ? `/documents/${id}/review` : null);
  const ents = useGet<Entity[]>(d && d.status === "processed" ? `/documents/${id}/entities` : null);
  const comments = useGet<Comment[]>(d ? `/documents/${id}/comments` : null);
  const meta = useGet<Meta>("/documents/meta");
  const [tab, setTab] = useState<"insights" | "data" | "findings" | "clauses" | "comments" | "processing" | "details">((sp.get("tab") as "findings") || "insights");
  const [page, setPage] = useState(Number(sp.get("page") || 1)); const [zoom, setZoom] = useState(15); const [hl, setHl] = useState<Hl>(sp.get("q") ? { page: Number(sp.get("page") || 1), text: sp.get("q")!, n: 0 } : null); const [term, setTerm] = useState(""); const [mode, setMode] = useState<"text" | "pdf">("text");
  const [sel, setSel] = useState<string>(""); const [modal, setModal] = useState<null | "comment" | "upload" | "share" | "delete" | "assign" | "approval">(null);
  const pages = pagesQ.data?.data ?? []; const cur = pages.find((p) => p.pageNumber === page); const total = d?.pageCount ?? pages.length;
  const goto = useCallback((p: number | null | undefined, text?: string | null) => { if (!p) return; setMode("text"); setPage(p); setHl(text ? { page: p, text, n: Date.now() } : null); }, []);
  useEffect(() => { const h = () => setSel(window.getSelection()?.toString().trim() ?? ""); document.addEventListener("selectionchange", h); return () => document.removeEventListener("selectionchange", h); }, []);
  const matches = useMemo(() => (term.length > 1 ? pages.filter((p) => p.text.toLowerCase().includes(term.toLowerCase())).map((p) => p.pageNumber) : []), [pages, term]);
  const patch = useAct(async (b: Record<string, unknown>) => api(`/documents/${id}`, { method: "PATCH", json: b }), [`/documents`, "/dashboard"]);
  const reprocess = useAct(async () => api(`/documents/${id}/reprocess`, { json: {} }), [`/documents/${id}`]);
  const del = useAct(async () => api(`/documents/${id}`, { method: "DELETE" }), ["/documents", "/dashboard"]);

  if (doc.isLoading) return <Loading rows={8} />;
  if (doc.error || !d) return <ErrorState error={doc.error} retry={() => doc.refetch()} />;
  const inProgress = ["uploaded", "processing"].includes(d.status);
  const done = d.stages.filter((s) => ["succeeded", "skipped"].includes(s.status)).length;
  const openF = review.data?.data.findings.filter((f) => !["accepted", "resolved"].includes(f.status)) ?? [];

  return (
    <>
      <div className="mb-1 text-sm text-ink-soft"><Link href="/documents" className="link">Documents</Link> / <span>{d.name}</span></div>
      <PageHeader title={d.name} sub={<span className="flex flex-wrap items-center gap-2"><StatusBadge status={d.status} /><RiskBadge level={d.riskLevel} score={d.riskScore} /><StatusBadge status={d.reviewStatus} label={`Review: ${d.reviewStatus.replace(/_/g, " ")}`} />{d.docType && <Badge>{d.docType.replace(/_/g, " ")}{d.docTypeConfidence != null && d.docTypeConfidence < 1 ? ` (${Math.round(d.docTypeConfidence * 100)}%)` : ""}</Badge>}<span>v{d.currentVersion} - {bytes(d.sizeBytes)}{d.pageCount ? ` - ${d.pageCount} page${d.pageCount === 1 ? "" : "s"}` : ""}</span>{d.restricted && <Badge tone="info">Restricted</Badge>}{d.archivedAt && <Badge>Archived</Badge>}</span>}
        actions={<>
          <Button icon={<Download className="h-4 w-4" />} onClick={() => window.open(`/api/documents/${id}/file`, "_blank")}>Download</Button>
          {can("documents:write") && <Button icon={<Upload className="h-4 w-4" />} onClick={() => setModal("upload")}>New version</Button>}
          {can("tasks:manage") && <Button onClick={() => setModal("approval")}>Request approval</Button>}
          <Menu trigger={<Button aria-label="More actions">More</Button>} items={[...(can("documents:write") ? [{ label: "Assign reviewer", onClick: () => setModal("assign") }, { label: "Reprocess document", icon: <RefreshCw className="h-3.5 w-3.5" />, onClick: async () => { try { await reprocess.mutateAsync(); toast.success("Reprocessing started"); } catch (e) { toast.error(e); } } }, { label: d.archivedAt ? "Restore from archive" : "Archive", icon: <Archive className="h-3.5 w-3.5" />, onClick: async () => { await patch.mutateAsync({ archived: !d.archivedAt }); toast.success(d.archivedAt ? "Restored" : "Archived"); } }] : []), ...(can("documents:share") ? [{ label: "Share or restrict access", icon: <Share2 className="h-3.5 w-3.5" />, onClick: () => setModal("share") }] : []), ...(can("documents:delete") ? [{ label: "Delete", danger: true, icon: <Trash2 className="h-3.5 w-3.5" />, onClick: () => setModal("delete") }] : [])]} />
        </>} />

      {inProgress && <div className="mb-4 rounded-xl border border-brand-ring/40 bg-brand-soft/40 p-4" role="status"><div className="flex items-center justify-between text-sm"><span className="flex items-center gap-2 font-medium"><Spinner />Processing {done} of {d.stages.length} stages</span><span className="text-ink-soft">{d.stages.find((s) => s.status === "running")?.stage ? STAGE_LABEL[d.stages.find((s) => s.status === "running")!.stage] : "Queued"}</span></div><div className="mt-2"><Progress value={(done / d.stages.length) * 100} /></div></div>}
      {d.status === "failed" && <div role="alert" className="mb-4 rounded-xl border border-risk-critical/30 bg-risk-critical-bg p-4 text-sm"><b className="text-risk-critical">Processing failed.</b> {d.stages.find((s) => s.status === "failed")?.error ?? d.job?.lastError ?? "Unknown error."} {can("documents:write") && <Button size="sm" className="ml-2" onClick={() => reprocess.mutate()}>Retry processing</Button>}</div>}
      {d.status === "needs_review" && <div role="alert" className="mb-4 rounded-xl border border-risk-medium/30 bg-risk-medium-bg p-4 text-sm"><b className="text-risk-medium">Manual attention needed.</b> {d.stages.find((s) => s.status === "failed")?.error ?? "Processing could not complete automatically."} </div>}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(420px,1fr)]">
        {/* ---------------- viewer */}
        <section className="panel flex h-[calc(100vh-200px)] min-h-[560px] flex-col" aria-label="Document viewer">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
            <Button size="sm" aria-label="Previous page" disabled={page <= 1} onClick={() => goto(page - 1)} icon={<ChevronLeft className="h-3.5 w-3.5" />} />
            <label className="flex items-center gap-1 text-sm">Page <input aria-label="Page number" type="number" min={1} max={total || 1} value={page} onChange={(e) => goto(Math.min(Math.max(1, Number(e.target.value) || 1), total || 1))} className="input h-7 w-14 px-2 text-center tabular" /> of {total || "-"}</label>
            <Button size="sm" aria-label="Next page" disabled={page >= total} onClick={() => goto(page + 1)} icon={<ChevronRight className="h-3.5 w-3.5" />} />
            <div className="ml-1 flex items-center gap-1"><Button size="sm" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(11, z - 1))} icon={<ZoomOut className="h-3.5 w-3.5" />} /><span className="w-10 text-center text-xs tabular text-ink-soft">{Math.round((zoom / 15) * 100)}%</span><Button size="sm" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(22, z + 1))} icon={<ZoomIn className="h-3.5 w-3.5" />} /></div>
            <div className="relative ml-auto min-w-[160px] flex-1 sm:max-w-[240px]"><Search className="absolute left-2 top-2 h-3.5 w-3.5 text-ink-faint" /><Input aria-label="Search within document" value={term} onChange={(e) => { setTerm(e.target.value); setMode("text"); }} placeholder="Find in document" className="h-7 pl-7 text-xs" /></div>
            {term.length > 1 && <span className="text-xs text-ink-soft tabular">{matches.length ? <>on {matches.length} page{matches.length === 1 ? "" : "s"} {matches.includes(page) ? "" : <button className="link" onClick={() => goto(matches.find((m) => m > page) ?? matches[0])}>next match</button>}</> : "no matches"}</span>}
            {d.mimeType === "pdf" && <div className="flex rounded-lg border border-line-strong p-0.5 text-xs"><button className={cn("rounded-md px-2 py-1", mode === "text" && "bg-brand text-white")} onClick={() => setMode("text")}>Extracted text</button><button className={cn("rounded-md px-2 py-1", mode === "pdf" && "bg-brand text-white")} onClick={() => setMode("pdf")}>Original PDF</button></div>}
          </div>
          {hl && mode === "text" && <div className="flex items-center justify-between border-b border-line bg-risk-medium-bg/50 px-3 py-1.5 text-xs"><span>Showing the source text for the selected item on page {hl.page}.</span><button className="link" onClick={() => setHl(null)}>Clear highlight</button></div>}
          <div className="min-h-0 flex-1 overflow-y-auto scroll-thin bg-sunken/40 p-4">
            {mode === "pdf" ? <iframe title="Original PDF" src={`/api/documents/${id}/file?inline=1#page=${page}`} className="h-[640px] w-full rounded-lg border border-line bg-white" />
              : !d.pageCount ? (inProgress ? <div className="flex items-center gap-2 p-6 text-sm text-ink-soft"><Spinner />Waiting for text extraction...</div> : <EmptyState title="No extracted text" body="Text could not be extracted from this file. See the Processing tab for the reason." />)
              : <article className="mx-auto max-w-[780px] rounded-lg border border-line bg-white p-8 shadow-card"><PageText page={cur} size={zoom} hl={hl} term={term} />{cur?.extraction === "ocr" && <p className="mt-4 text-xs text-ink-faint">Text recognised by OCR{cur.confidence != null ? ` (${Math.round(cur.confidence * 100)}% confidence)` : ""}. Check it against the original image.</p>}</article>}
          </div>
          {sel.length > 2 && can("documents:read") && mode === "text" && <div className="flex items-center justify-between gap-2 border-t border-line bg-brand-soft/40 px-3 py-2 text-sm"><span className="truncate">Selected: &ldquo;{sel.slice(0, 80)}&rdquo;</span><Button size="sm" icon={<MessageSquarePlus className="h-3.5 w-3.5" />} onClick={() => setModal("comment")}>Comment on selection</Button></div>}
        </section>

        {/* ---------------- side panel */}
        <section className="panel flex h-[calc(100vh-200px)] min-h-[560px] flex-col" aria-label="Document analysis">
          <Tabs value={tab} onChange={setTab} className="px-2" tabs={[{ id: "insights", label: "AI insights" }, { id: "findings", label: "Findings", count: review.data ? openF.length : null }, { id: "data", label: "Extracted data" }, { id: "clauses", label: "Clauses" }, { id: "comments", label: "Comments", count: comments.data?.data.length ?? null }, { id: "processing", label: "Processing" }, { id: "details", label: "Details" }]} />
          <div className="min-h-0 flex-1 overflow-y-auto scroll-thin p-4">
            {tab === "insights" && <Insights d={d} review={review.data?.data} loading={review.isLoading} onJump={goto} onTab={setTab} onRerun={() => review.refetch()} id={id} />}
            {tab === "findings" && (d.status !== "processed" ? <EmptyState title="Findings appear after processing" /> : <Async q={review}>{({ data }) => <Findings docId={id} findings={data.findings} members={meta.data?.data.members ?? []} onJump={goto} />}</Async>)}
            {tab === "data" && (d.status !== "processed" ? <EmptyState title="Extracted data appears after processing" /> : <Async q={ents}>{({ data }) => <Extracted ents={data} onJump={goto} docId={id} />}</Async>)}
            {tab === "clauses" && (d.status !== "processed" ? <EmptyState title="Clauses appear after processing" /> : <Async q={review}>{({ data }) => <Clauses docId={id} rows={data.clauseTable} onJump={goto} />}</Async>)}
            {tab === "comments" && <Comments docId={id} q={comments} onJump={goto} />}
            {tab === "processing" && <Processing d={d} onRetry={() => reprocess.mutate()} canRetry={can("documents:write")} />}
            {tab === "details" && <Details d={d} meId={me?.user.id} onPatch={async (b) => { try { await patch.mutateAsync(b); inv(`/documents/${id}`); toast.success("Saved"); } catch (e) { toast.error(e); } }} members={meta.data?.data.members ?? []} />}
          </div>
        </section>
      </div>

      <CommentModal open={modal === "comment"} onClose={() => setModal(null)} docId={id} page={page} quote={sel} />
      <VersionModal open={modal === "upload"} onClose={() => setModal(null)} docId={id} />
      <ShareModal open={modal === "share"} onClose={() => setModal(null)} d={d} members={meta.data?.data.members ?? []} />
      <AssignModal open={modal === "assign"} onClose={() => setModal(null)} d={d} members={meta.data?.data.members ?? []} />
      <ApprovalModal open={modal === "approval"} onClose={() => setModal(null)} d={d} />
      <ConfirmDialog open={modal === "delete"} onClose={() => setModal(null)} danger title="Delete this document?" body="This permanently removes the file, all versions, extracted data, findings and the search index. This cannot be undone." confirmLabel="Delete permanently" loading={del.isPending} onConfirm={async () => { try { await del.mutateAsync(); toast.success("Document deleted"); router.replace("/documents"); } catch (e) { toast.error(e); } }} />
    </>
  );
}

/* ------------------------------------------------------------------ tabs */
function Insights({ d, review, loading, onJump, onTab, onRerun, id }: { d: Doc; review?: Review; loading: boolean; onJump: (p: number | null, t?: string | null) => void; onTab: (t: "findings") => void; onRerun: () => void; id: string }) {
  const toast = useToast(); const { can } = useMe(); const [policy, setPolicy] = useState(""); const inv = useInvalidate();
  const rerun = useAct(async () => api(`/documents/${id}/review`, { json: { policyId: policy || null } }), []);
  if (d.status !== "processed") return <EmptyState title="Insights appear when processing finishes" body="Summary, key terms and risk are generated from the extracted text." />;
  if (loading || !review) return <Loading />;
  const r = review.review; const counts = r?.details.counts ?? {};
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3"><div><div className="text-xs text-ink-soft">Overall risk</div><div className="mt-1 flex items-center gap-2"><RiskBadge level={review.document.riskLevel} score={review.document.riskScore} /><span className="text-xs text-ink-faint">method {r?.methodology ?? "fortiv-risk-v1"}</span></div></div>
        <div className="flex flex-wrap justify-end gap-1">{(["critical", "high", "medium", "low"] as const).map((l) => counts[l] ? <button key={l} onClick={() => onTab("findings")} title={`${counts[l]} ${LEVEL_LABEL[l]} finding(s)`}><RiskBadge level={l} score={counts[l]} /></button> : null)}</div></div>
      <div><h3 className="mb-1 flex items-center gap-1.5 text-sm font-semibold"><Sparkles className="h-4 w-4 text-brand" />Summary</h3><p className="text-sm leading-relaxed">{r?.summary ?? "No summary yet."}</p><p className="mt-1 text-xs text-ink-faint">Generated by the {r?.engine === "rules" ? "rules engine from the extracted text" : r?.engine}. Explainability: every finding cites its source page and excerpt.</p></div>
      {!!r?.details.keyTerms?.length && <div><h3 className="mb-1 text-sm font-semibold">Key terms</h3><dl className="divide-y divide-line rounded-lg border border-line">{r.details.keyTerms.map((k) => <div key={k.label} className="grid grid-cols-[120px_1fr] gap-2 px-3 py-1.5 text-sm"><dt className="text-ink-soft">{k.label}</dt><dd className="font-medium">{k.value}</dd></div>)}</dl></div>}
      {can("contracts:review") && <div className="rounded-lg border border-line p-3"><h3 className="text-sm font-semibold">Run review again</h3><p className="mb-2 text-xs text-ink-soft">Apply a different review policy to the already extracted text. Reviewer decisions are kept.</p><div className="flex gap-2"><Select aria-label="Review policy" value={policy} onChange={(e) => setPolicy(e.target.value)}><option value="">Organization default</option>{review.policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select><Button loading={rerun.isPending} onClick={async () => { try { const r2 = await rerun.mutateAsync(); toast.success(`Review complete: score ${(r2 as { data: { score: number } }).data.score}`); inv(`/documents/${id}`); onRerun(); } catch (e) { toast.error(e); } }}>Run review</Button></div></div>}
      {review.history.length > 1 && <div><h3 className="mb-1 text-sm font-semibold">Review history</h3><ul className="text-xs text-ink-soft">{review.history.map((h) => <li key={h.id} className="flex justify-between border-b border-line py-1"><span>{fmtDateTime(h.createdAt)} ({h.engine})</span><span className="tabular">score {h.riskScore}</span></li>)}</ul></div>}
      <Disclaimer />
    </div>
  );
}

function Findings({ docId, findings, members, onJump }: { docId: string; findings: Finding[]; members: { id: string; name: string }[]; onJump: (p: number | null, t?: string | null) => void }) {
  const toast = useToast(); const { can } = useMe(); const inv = useInvalidate(); const [filter, setFilter] = useState("active"); const [open, setOpen] = useState<string | null>(null); const [resolve, setResolve] = useState<Finding | null>(null); const [ai, setAi] = useState<{ id: string; kind: "explain" | "alt"; text: string | null; note?: string; engine?: string } | null>(null); const [busy, setBusy] = useState<string | null>(null);
  const upd = useAct(async (a: { id: string; body: Record<string, unknown> }) => api(`/findings/${a.id}`, { method: "PATCH", json: a.body }), []);
  const shown = findings.filter((f) => filter === "all" || (filter === "active" ? !["accepted", "resolved"].includes(f.status) : f.status === filter));
  async function change(f: Finding, body: Record<string, unknown>, msg: string) { try { await upd.mutateAsync({ id: f.id, body }); inv(`/documents/${docId}`); toast.success(msg); } catch (e) { toast.error(e); } }
  async function askAi(f: Finding, kind: "explain" | "alt") { setBusy(f.id + kind); try { const r = await api<{ text: string | null; note?: string; engine: string }>(`/findings/${f.id}/${kind === "alt" ? "alternative" : "explain"}`, { json: {} }); setAi({ id: f.id, kind, text: r.data.text, note: r.data.note, engine: r.data.engine }); } catch (e) { toast.error(e); } finally { setBusy(null); } }
  async function task(f: Finding) { try { await api("/tasks", { json: { title: `Review ${f.level} finding: ${f.title}`, priority: f.level === "critical" ? "urgent" : "high", subjectType: "document", subjectId: docId, assigneeId: f.ownerId } }); toast.success("Task created"); } catch (e) { toast.error(e); } }
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2"><Select aria-label="Filter findings" className="w-[170px]" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="active">Open and in progress</option><option value="all">All findings</option><option value="accepted">Accepted</option><option value="resolved">Resolved</option><option value="legal_review">Legal review</option><option value="escalated">Escalated</option></Select><span className="text-xs text-ink-soft">{shown.length} of {findings.length}</span></div>
      {!shown.length ? <EmptyState title={findings.length ? "No findings in this view" : "No findings"} body={findings.length ? "Change the filter to see others." : "The rules engine found nothing to flag. Absence of findings is not a guarantee: a qualified reviewer should still read the document."} /> : shown.map((f) => (
        <article key={f.id} className="rounded-lg border border-line" data-testid="finding">
          <button className="flex w-full items-start gap-2 px-3 py-2.5 text-left" onClick={() => setOpen(open === f.id ? null : f.id)} aria-expanded={open === f.id}><RiskBadge level={f.level} /><span className="min-w-0 flex-1"><span className="block text-sm font-medium">{f.title}</span><span className="text-xs text-ink-soft">{f.category}{f.page ? ` - page ${f.page}` : ""} - <Confidence v={f.confidence} /> confidence</span></span><StatusBadge status={f.status} /></button>
          {open === f.id && (
            <div className="space-y-3 border-t border-line px-3 py-3 text-sm">
              <p>{f.explanation}</p>
              {f.excerpt && <blockquote className="rounded-md border-l-2 border-brand bg-sunken/60 px-3 py-2 text-xs"><span className="text-ink-soft">Source{f.page ? `, page ${f.page}` : ""}: </span>{f.excerpt}{f.page && <button className="ml-2 link" onClick={() => onJump(f.page, f.excerpt)}>Show in document</button>}</blockquote>}
              {f.businessImpact && <p><b className="font-medium">Business impact:</b> {f.businessImpact}</p>}{f.suggestedAction && <p><b className="font-medium">Suggested action:</b> {f.suggestedAction}</p>}
              {f.resolution && <p className="rounded bg-risk-low-bg px-2 py-1 text-xs text-risk-low">Resolution: {f.resolution}</p>}
              {can("findings:manage") && <>
                <div className="flex flex-wrap gap-1.5"><Button size="sm" onClick={() => change(f, { status: "accepted" }, "Clause accepted")}>Accept</Button><Button size="sm" onClick={() => change(f, { status: "rejected" }, "Clause rejected")}>Reject</Button><Button size="sm" onClick={() => change(f, { status: "legal_review" }, "Marked for legal review")}>Legal review</Button><Button size="sm" onClick={() => change(f, { status: "escalated" }, "Escalated")}>Escalate</Button><Button size="sm" variant="primary" onClick={() => setResolve(f)}>Resolve</Button>{f.status !== "open" && <Button size="sm" variant="ghost" onClick={() => change(f, { status: "open" }, "Reopened")}>Reopen</Button>}</div>
                <div className="grid grid-cols-2 gap-2"><Field label="Owner"><Select value={f.ownerId ?? ""} onChange={(e) => change(f, { ownerId: e.target.value || null }, "Owner updated")}><option value="">Unassigned</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field><Field label="Due date"><Input type="date" value={f.dueDate ?? ""} onChange={(e) => change(f, { dueDate: e.target.value || null }, "Due date updated")} /></Field></div></>}
              <div className="flex flex-wrap gap-1.5 border-t border-line pt-2"><Button size="sm" variant="ghost" loading={busy === f.id + "explain"} onClick={() => askAi(f, "explain")}>Explain</Button><Button size="sm" variant="ghost" loading={busy === f.id + "alt"} onClick={() => askAi(f, "alt")}>Alternative wording</Button>{can("tasks:manage") && <Button size="sm" variant="ghost" onClick={() => task(f)}>Create task</Button>}</div>
              {ai?.id === f.id && <div className="rounded-lg border border-line bg-sunken/50 p-3 text-sm"><div className="mb-1 text-xs font-medium text-ink-soft">{ai.kind === "explain" ? "Explanation" : "Alternative wording"} ({ai.engine})</div>{ai.text ? <p className="whitespace-pre-wrap">{ai.text}</p> : null}{ai.note && <p className="mt-1 text-xs text-ink-soft">{ai.note}</p>}</div>}
              <FindingComments id={f.id} />
            </div>)}
        </article>))}
      <ResolveModal f={resolve} onClose={() => setResolve(null)} onSubmit={async (note) => { await change(resolve!, { status: "resolved", resolution: note }, "Finding resolved"); setResolve(null); }} />
    </div>
  );
}
function ResolveModal({ f, onClose, onSubmit }: { f: Finding | null; onClose: () => void; onSubmit: (n: string) => Promise<void> }) {
  const [n, setN] = useState(""); const [busy, setBusy] = useState(false); useEffect(() => setN(""), [f?.id]);
  return <Modal open={!!f} onClose={onClose} title="Resolve finding" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={n.trim().length < 3} onClick={async () => { setBusy(true); await onSubmit(n.trim()); setBusy(false); }}>Mark resolved</Button></>}><p className="mb-3 text-sm text-ink-soft">{f?.title}</p><Field label="How was this resolved?" hint="Recorded in the audit trail with your name."><Textarea rows={3} value={n} onChange={(e) => setN(e.target.value)} /></Field></Modal>;
}
function FindingComments({ id }: { id: string }) {
  const q = useGet<{ comments: { id: string; body: string; userName: string | null; createdAt: string }[] }>(`/findings/${id}`); const [t, setT] = useState(""); const inv = useInvalidate(); const toast = useToast();
  const add = useAct(async () => api(`/findings/${id}/comments`, { json: { body: t } }), []);
  return <div className="border-t border-line pt-2"><div className="mb-1 text-xs font-medium text-ink-soft">Comments</div>{q.data?.data.comments.map((c) => <p key={c.id} className="mb-1 text-xs"><b>{c.userName ?? "User"}</b> <span className="text-ink-faint">{ago(c.createdAt)}</span><br />{c.body}</p>)}<form className="mt-1 flex gap-1.5" onSubmit={async (e) => { e.preventDefault(); if (!t.trim()) return; try { await add.mutateAsync(); setT(""); inv(`/findings/${id}`); } catch (x) { toast.error(x); } }}><Input aria-label="Add a comment" placeholder="Add a comment" value={t} onChange={(e) => setT(e.target.value)} className="h-8 text-xs" /><Button size="sm" type="submit" loading={add.isPending}>Post</Button></form></div>;
}

function Extracted({ ents, onJump, docId }: { ents: Entity[]; onJump: (p: number | null, t?: string | null) => void; docId: string }) {
  const { can } = useMe(); const toast = useToast(); const inv = useInvalidate(); const [filter, setFilter] = useState<"all" | "verified" | "uncertain" | "missing">("all");
  const rows = ents.filter((e) => e.kind !== "party" && e.kind !== "amount" && (filter === "all" || e.verification === filter)); const amounts = ents.filter((e) => e.kind === "amount");
  const c = (v: string) => ents.filter((e) => e.kind !== "party" && e.kind !== "amount" && e.verification === v).length;
  async function verify(e: Entity, v: boolean) { try { await api(`/documents/${docId}/entities/${e.id}/verify`, { json: { verified: v } }); inv(`/documents/${docId}/entities`); toast.success(v ? "Marked as verified by you" : "Verification removed"); } catch (x) { toast.error(x); } }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5 text-xs">{(["all", "verified", "uncertain", "missing"] as const).map((f) => <button key={f} onClick={() => setFilter(f)} className={cn("rounded-md border px-2 py-1", filter === f ? "border-brand bg-brand-soft text-brand-dark" : "border-line text-ink-soft hover:bg-sunken")}>{f === "all" ? `All (${ents.filter((e) => e.kind !== "party" && e.kind !== "amount").length})` : `${VERIFY_LABEL[f]} (${c(f)})`}</button>)}</div>
      <Table><thead><tr><th className="th">Field</th><th className="th">Value</th><th className="th">Status</th><th className="th">Page</th></tr></thead><tbody>
        {rows.map((e) => (
          <tr key={e.id} className={cn(e.page && "cursor-pointer hover:bg-sunken/60")} onClick={() => e.page && onJump(e.page, e.excerpt ?? e.value)}>
            <td className="td w-[130px] text-ink-soft">{e.label}</td><td className="td"><span className="font-medium">{e.value ?? <span className="text-ink-faint">Not found in the document text</span>}</span>{e.method === "computed" && <div className="text-xs text-ink-faint">Computed: {e.excerpt}</div>}{e.userVerified && <div className="text-xs text-risk-low">Confirmed by a reviewer</div>}</td>
            <td className="td whitespace-nowrap"><span title={VERIFY_TIP[e.verification]}><StatusBadge status={e.verification} label={e.userVerified ? "Reviewer verified" : VERIFY_LABEL[e.verification]} /></span>{e.verification !== "missing" && <> <Confidence v={e.confidence} /></>}{can("documents:write") && e.verification !== "missing" && <button className="ml-1.5 text-xs link" onClick={(ev) => { ev.stopPropagation(); verify(e, !e.userVerified); }}>{e.userVerified ? "Undo" : "Confirm"}</button>}</td>
            <td className="td tabular">{e.page ?? "-"}</td></tr>))}
      </tbody></Table>
      {!!amounts.length && <details className="rounded-lg border border-line"><summary className="cursor-pointer px-3 py-2 text-sm font-medium">All amounts found ({amounts.length})</summary><ul className="divide-y divide-line">{amounts.map((a) => <li key={a.id}><button className="flex w-full items-center justify-between px-3 py-1.5 text-left text-sm hover:bg-sunken" onClick={() => onJump(a.page, a.excerpt ?? a.value)}><span>{a.label}: <b>{a.value}</b></span><span className="text-xs text-ink-faint">p.{a.page}</span></button></li>)}</ul></details>}
      <p className="text-xs text-ink-faint">Click a row to open and highlight its source text. &ldquo;Found in source&rdquo; means the text matched in the cited page, not that a person has verified it.</p>
    </div>
  );
}

function Clauses({ docId, rows, onJump }: { docId: string; rows: Review["clauseTable"]; onJump: (p: number | null, t?: string | null) => void }) {
  const [cmp, setCmp] = useState<string | null>(null); const q = useGet<{ clause: { text: string }; templates: { id: string; title: string; diff: { op: string; text: string }[] }[] }>(cmp ? `/documents/${docId}/clauses/${cmp}/template-compare` : null);
  if (!rows.length) return <EmptyState title="No clauses detected" body="The document has no recognisable clause structure." />;
  return (
    <div>
      <Table><thead><tr><th className="th">Clause</th><th className="th">Risk</th><th className="th">Explanation</th><th className="th">Action</th></tr></thead><tbody>
        {rows.map((r) => <tr key={r.clauseId} className="align-top hover:bg-sunken/50"><td className="td"><button className="text-left font-medium hover:text-brand" onClick={() => onJump(r.page, r.text.slice(0, 60))}>{r.clause}</button><div className="text-xs text-ink-faint">p.{r.page}</div><button className="text-xs link" onClick={() => setCmp(r.clauseId)}>Compare to template</button></td><td className="td"><RiskBadge level={r.risk ?? undefined} />{!r.risk && <span className="text-xs text-ink-faint">No issue</span>}</td><td className="td text-xs">{r.explanation ?? "-"}</td><td className="td text-xs">{r.action ?? "-"}</td></tr>)}
      </tbody></Table>
      <Modal open={!!cmp} onClose={() => setCmp(null)} wide title="Compare against approved template">
        {q.isLoading ? <Loading rows={3} /> : q.error ? <ErrorState error={q.error} /> : !q.data?.data.templates.length ? <EmptyState title="No approved template for this clause type" body="Add approved wording under Contract Intelligence, Clause library." action={<Link className="btn btn-md btn-secondary" href="/clauses">Open clause library</Link>} /> : q.data.data.templates.map((t) => <div key={t.id} className="mb-4"><h4 className="mb-1 text-sm font-semibold">{t.title}</h4><p className="mb-1 text-xs text-ink-soft">Template text on the left of each change is removed; text added in this document is highlighted.</p><div className="rounded-lg border border-line bg-sunken/40 p-3 text-sm leading-relaxed">{t.diff.map((s, i) => <span key={i} className={s.op === "add" ? "rounded bg-risk-low-bg" : s.op === "del" ? "rounded bg-risk-critical-bg line-through" : ""}>{s.text}</span>)}</div></div>)}
      </Modal>
    </div>
  );
}

function Comments({ docId, q, onJump }: { docId: string; q: ReturnType<typeof useGet<Comment[]>>; onJump: (p: number | null, t?: string | null) => void }) {
  const [t, setT] = useState(""); const toast = useToast(); const inv = useInvalidate();
  const add = useAct(async () => api(`/documents/${docId}/comments`, { json: { body: t } }), []); const rm = useAct(async (cid: string) => api(`/documents/${docId}/comments/${cid}`, { method: "DELETE" }), []);
  return (
    <div className="space-y-3">
      <form className="space-y-2" onSubmit={async (e) => { e.preventDefault(); if (!t.trim()) return; try { await add.mutateAsync(); setT(""); inv(`/documents/${docId}/comments`); } catch (x) { toast.error(x); } }}><Textarea aria-label="New comment" rows={2} value={t} onChange={(e) => setT(e.target.value)} placeholder="Add a comment on this document. To annotate specific text, select it in the viewer." /><Button type="submit" size="sm" variant="primary" loading={add.isPending} disabled={!t.trim()}>Post comment</Button></form>
      <Async q={q}>{({ data }) => !data.length ? <EmptyState title="No comments yet" body="Comments and annotations on this document appear here." /> : <ul className="space-y-2">{data.map((c) => <li key={c.id} className="rounded-lg border border-line p-3 text-sm"><div className="flex items-center justify-between text-xs text-ink-soft"><span><b className="text-ink">{c.userName ?? "User"}</b> {ago(c.createdAt)}{c.kind === "annotation" && <Badge className="ml-1" tone="brand">Annotation</Badge>}</span><button className="link" onClick={async () => { await rm.mutateAsync(c.id); inv(`/documents/${docId}/comments`); }}>Delete</button></div>{c.quote && <button onClick={() => onJump(c.page, c.quote)} className="mt-1 block w-full rounded border-l-2 border-brand bg-sunken/60 px-2 py-1 text-left text-xs">&ldquo;{c.quote}&rdquo; <span className="text-ink-faint">page {c.page}</span></button>}<p className="mt-1 whitespace-pre-wrap">{c.body}</p></li>)}</ul>}</Async>
    </div>
  );
}

function Processing({ d, onRetry, canRetry }: { d: Doc; onRetry: () => void; canRetry: boolean }) {
  return (
    <div className="space-y-3">
      <ol className="space-y-1" aria-label="Processing stages">{d.stages.map((s) => <li key={s.id} className="flex items-start gap-3 rounded-lg border border-line px-3 py-2"><span className="mt-0.5 w-[110px] shrink-0"><StatusBadge status={s.status} /></span><span className="min-w-0 flex-1"><span className="block text-sm font-medium">{STAGE_LABEL[s.stage] ?? s.stage}</span>{s.error ? <span className="block text-xs text-risk-critical">{s.error}</span> : s.detail ? <span className="block text-xs text-ink-soft">{s.detail}</span> : null}</span>{s.attempts > 1 && <span className="text-xs text-ink-faint">{s.attempts} attempts</span>}</li>)}</ol>
      {d.job && <p className="text-xs text-ink-soft">Job {d.job.status}, attempt {d.job.attempts} of {d.job.maxAttempts}.{d.job.lastError ? ` Last error: ${d.job.lastError}` : ""}</p>}
      {canRetry && ["failed", "needs_review", "processed"].includes(d.status) && <Button icon={<RefreshCw className="h-4 w-4" />} onClick={onRetry}>Reprocess document</Button>}
    </div>
  );
}

function Details({ d, onPatch, members, meId }: { d: Doc; onPatch: (b: Record<string, unknown>) => void; members: { id: string; name: string }[]; meId?: string }) {
  const { can } = useMe(); const [name, setName] = useState(d.name); const [tags, setTags] = useState(d.tags.join(", ")); const [exp, setExp] = useState(d.expiryDate ?? "");
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-[130px_1fr] gap-y-1.5 text-sm"><dt className="text-ink-soft">Uploaded</dt><dd>{fmtDateTime(d.createdAt)}</dd><dt className="text-ink-soft">Owner</dt><dd>{d.owner?.name ?? "-"}</dd><dt className="text-ink-soft">Client / party</dt><dd>{d.party ? <Link className="link" href={`/entities/parties/${d.party.id}`}>{d.party.name}</Link> : "-"}</dd><dt className="text-ink-soft">Expiry</dt><dd>{fmtDate(d.expiryDate)}</dd><dt className="text-ink-soft">Visibility</dt><dd>{d.restricted ? "Restricted to owner, admins and shared users" : "All members with document access"}</dd></dl>
      {can("documents:write") && <div className="space-y-3 border-t border-line pt-3"><Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name !== d.name && name.trim() && onPatch({ name })} /></Field><Field label="Tags" hint="Comma separated. Saved when you leave the field."><Input value={tags} onChange={(e) => setTags(e.target.value)} onBlur={() => onPatch({ tags: tags.split(",").map((t) => t.trim()).filter(Boolean) })} /></Field><Field label="Expiry date" hint="Overrides the extracted date."><Input type="date" value={exp} onChange={(e) => { setExp(e.target.value); onPatch({ expiryDate: e.target.value || null }); }} /></Field>
        <Field label="Review status"><Select value={d.reviewStatus} onChange={(e) => onPatch({ reviewStatus: e.target.value })}>{["not_started", "in_review", "approved", "rejected", "changes_requested"].map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}</Select></Field>
        <Field label="Owner"><Select value={d.ownerId ?? ""} onChange={(e) => onPatch({ ownerId: e.target.value || null })}><option value="">Unassigned</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}{m.id === meId ? " (you)" : ""}</option>)}</Select></Field></div>}
      <div className="border-t border-line pt-3"><h3 className="mb-1 text-sm font-semibold">Versions</h3><ul className="divide-y divide-line rounded-lg border border-line text-sm">{d.versions.map((v) => <li key={v.version} className="flex items-center justify-between px-3 py-2"><span>v{v.version} - {v.fileName} <span className="text-xs text-ink-faint">{bytes(v.sizeBytes)}</span></span><span className="flex items-center gap-2 text-xs text-ink-soft">{v.uploadedBy} {ago(v.createdAt)}<button className="link" onClick={() => window.open(`/api/documents/${d.id}/file?version=${v.version}`, "_blank")}>Download</button></span></li>)}</ul></div>
    </div>
  );
}

/* ------------------------------------------------------------------ modals */
function CommentModal({ open, onClose, docId, page, quote }: { open: boolean; onClose: () => void; docId: string; page: number; quote: string }) {
  const [t, setT] = useState(""); const [kind, setKind] = useState("annotation"); const toast = useToast(); const inv = useInvalidate(); const [q] = useState(quote);
  const add = useAct(async () => api(`/documents/${docId}/comments`, { json: { body: t, page, quote: quote.slice(0, 500), kind } }), []);
  useEffect(() => { if (open) setT(""); }, [open]);
  return <Modal open={open} onClose={onClose} title="Comment on selected text" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={add.isPending} disabled={!t.trim()} onClick={async () => { try { await add.mutateAsync(); inv(`/documents/${docId}/comments`); toast.success("Comment added"); onClose(); } catch (e) { toast.error(e); } }}>Add comment</Button></>}><blockquote className="mb-3 rounded border-l-2 border-brand bg-sunken/60 px-3 py-2 text-sm">{quote || q}<div className="text-xs text-ink-faint">Page {page}</div></blockquote><Field label="Comment"><Textarea rows={3} value={t} onChange={(e) => setT(e.target.value)} /></Field><label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={kind === "annotation"} onChange={(e) => setKind(e.target.checked ? "annotation" : "comment")} />Save as an annotation on this text</label></Modal>;
}
function VersionModal({ open, onClose, docId }: { open: boolean; onClose: () => void; docId: string }) {
  const [f, setF] = useState<File | null>(null); const [busy, setBusy] = useState(false); const toast = useToast(); const inv = useInvalidate();
  return <Modal open={open} onClose={onClose} title="Upload a new version" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!f} onClick={async () => { setBusy(true); try { const form = new FormData(); form.append("file", f!); await api(`/documents/${docId}/versions`, { form }); inv(`/documents`); toast.success("New version uploaded. Reprocessing started."); setF(null); onClose(); } catch (e) { toast.error(e); } finally { setBusy(false); } }}>Upload version</Button></>}><p className="mb-3 text-sm text-ink-soft">The previous version is kept. The document is reprocessed, and your earlier review decisions are preserved.</p><input type="file" aria-label="New version file" accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.png,.jpg,.jpeg" onChange={(e) => setF(e.target.files?.[0] ?? null)} /></Modal>;
}
function ShareModal({ open, onClose, d, members }: { open: boolean; onClose: () => void; d: Doc; members: { id: string; name: string }[] }) {
  const q = useGet<{ userId: string; name: string; email: string; permission: string }[]>(open ? `/documents/${d.id}/shares` : null); const toast = useToast(); const inv = useInvalidate(); const [u, setU] = useState(""); const [perm, setPerm] = useState("view");
  const share = useAct(async () => api(`/documents/${d.id}/shares`, { json: { userId: u, permission: perm } }), []); const unshare = useAct(async (id: string) => api(`/documents/${d.id}/shares/${id}`, { method: "DELETE" }), []);
  const patch = useAct(async (b: Record<string, unknown>) => api(`/documents/${d.id}`, { method: "PATCH", json: b }), []);
  return (
    <Modal open={open} onClose={onClose} title="Share or restrict access" footer={<Button onClick={onClose}>Done</Button>}>
      <label className="mb-3 flex items-start gap-2 text-sm"><input type="checkbox" defaultChecked={d.restricted} onChange={async (e) => { try { await patch.mutateAsync({ restricted: e.target.checked }); inv(`/documents/${d.id}`); toast.success(e.target.checked ? "Document is now restricted" : "Restriction removed"); } catch (x) { toast.error(x); } }} /><span><b>Restrict this document</b><br /><span className="text-ink-soft">Only the owner, admins and people you share it with can see it, open it, or find it in search.</span></span></label>
      <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (!u) return; try { await share.mutateAsync(); inv(`/documents/${d.id}/shares`); setU(""); toast.success("Shared"); } catch (x) { toast.error(x); } }}><Select aria-label="Person" value={u} onChange={(e) => setU(e.target.value)}><option value="">Choose a person</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select><Select aria-label="Permission" className="w-[100px]" value={perm} onChange={(e) => setPerm(e.target.value)}><option value="view">Can view</option><option value="edit">Can edit</option></Select><Button type="submit" variant="primary" loading={share.isPending}>Share</Button></form>
      <ul className="mt-3 divide-y divide-line rounded-lg border border-line">{q.data?.data.length ? q.data.data.map((s) => <li key={s.userId} className="flex items-center justify-between px-3 py-2 text-sm"><span>{s.name} <span className="text-xs text-ink-faint">{s.permission}</span></span><button className="text-xs link" onClick={async () => { await unshare.mutateAsync(s.userId); inv(`/documents/${d.id}/shares`); }}>Remove</button></li>) : <li className="px-3 py-3 text-center text-sm text-ink-soft">Not shared with anyone individually.</li>}</ul>
    </Modal>
  );
}
function AssignModal({ open, onClose, d, members }: { open: boolean; onClose: () => void; d: Doc; members: { id: string; name: string }[] }) {
  const [u, setU] = useState(""); const toast = useToast(); const inv = useInvalidate(); const patch = useAct(async () => api(`/documents/${d.id}`, { method: "PATCH", json: { ownerId: u, reviewStatus: "in_review" } }), []);
  return <Modal open={open} onClose={onClose} title="Assign reviewer" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!u} loading={patch.isPending} onClick={async () => { try { await patch.mutateAsync(); inv("/documents"); toast.success("Reviewer assigned and notified"); onClose(); } catch (e) { toast.error(e); } }}>Assign</Button></>}><Field label="Reviewer"><Select value={u} onChange={(e) => setU(e.target.value)}><option value="">Choose a member</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field></Modal>;
}
function ApprovalModal({ open, onClose, d }: { open: boolean; onClose: () => void; d: Doc }) {
  const [levels, setLevels] = useState<string[]>(["approver"]); const [title, setTitle] = useState(`Approve ${d.name}`); const toast = useToast(); const inv = useInvalidate(); const router = useRouter();
  const mk = useAct(async () => api("/approvals", { json: { kind: "contract", title, subjectType: "document", subjectId: d.id, levels } }), []);
  return <Modal open={open} onClose={onClose} title="Request approval" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={mk.isPending} disabled={title.trim().length < 3} onClick={async () => { try { await mk.mutateAsync(); inv("/approvals"); inv("/dashboard"); toast.success("Approval requested"); onClose(); router.push("/tasks?tab=approvals"); } catch (e) { toast.error(e); } }}>Request approval</Button></>}>
    <Field label="Title"><Input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
    <div className="mt-3 space-y-2"><div className="text-sm font-medium">Approval chain</div>{levels.map((l, i) => <div key={i} className="flex items-center gap-2"><span className="w-16 text-sm text-ink-soft">Level {i + 1}</span><Select aria-label={`Level ${i + 1} approver role`} value={l} onChange={(e) => setLevels(levels.map((x, j) => (j === i ? e.target.value : x)))}>{["approver", "legal_admin", "finance_admin", "workspace_manager", "admin", "owner"].map((r) => <option key={r} value={r}>{r.replace(/_/g, " ")}</option>)}</Select>{levels.length > 1 && <Button size="sm" variant="ghost" onClick={() => setLevels(levels.filter((_, j) => j !== i))}>Remove</Button>}</div>)}{levels.length < 4 && <Button size="sm" onClick={() => setLevels([...levels, "owner"])}>Add level</Button>}</div>
  </Modal>;
}
