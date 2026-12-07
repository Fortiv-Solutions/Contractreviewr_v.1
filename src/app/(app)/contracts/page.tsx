"use client";
import Link from "next/link";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { useState } from "react";
import { GitCompare, Upload } from "lucide-react";
import { fmtDate, qs, useGet } from "@/lib/client/api";
import { Async, Button, EmptyState, Input, PageHeader, Pagination, Panel, RiskBadge, Select, StatusBadge, Table } from "@/components/ui";
import { UploadModal } from "@/components/upload";
import { useMe } from "@/lib/client/session";

type Row = { id: string; name: string; docType: string | null; status: string; reviewStatus: string; riskScore: number | null; riskLevel: string | null; openFindings: number; highFindings: number; ownerName: string | null; expiryDate: string | null; createdAt: string };

export default function ContractsPage() {
  const sp = useSearchParams(), router = useRouter(), path = usePathname(); const { can } = useMe(); const [up, setUp] = useState(false);
  const g = (k: string) => sp.get(k) ?? ""; const set = (k: string, v: string) => { const p = new URLSearchParams(sp.toString()); v ? p.set(k, v) : p.delete(k); if (k !== "offset") p.delete("offset"); router.replace(`${path}?${p}`); };
  const offset = Number(g("offset") || 0);
  const q = useGet<Row[]>(`/contracts${qs({ q: g("q"), status: g("status"), risk: g("risk"), limit: 20, offset })}`, { poll: (d) => (d?.data.some((x) => ["uploaded", "processing"].includes(x.status)) ? 3000 : false) });
  return (
    <>
      <PageHeader title="Contract reviews" sub="Contracts and agreements in this workspace, ordered by risk. Open one to review findings clause by clause."
        actions={<><Link href="/compare" className="btn btn-md btn-secondary"><GitCompare className="h-4 w-4" />Compare versions</Link>{can("documents:write") && <Button variant="primary" icon={<Upload className="h-4 w-4" />} onClick={() => setUp(true)}>Upload for review</Button>}</>} />
      <Panel flush>
        <div className="flex flex-wrap gap-2 border-b border-line p-3">
          <Input aria-label="Search contracts" placeholder="Search by name" defaultValue={g("q")} onChange={(e) => { const v = e.target.value; clearTimeout((window as unknown as { __t?: number }).__t); (window as unknown as { __t?: number }).__t = window.setTimeout(() => set("q", v), 300); }} className="max-w-xs" />
          <Select aria-label="Review status" className="w-[160px]" value={g("status")} onChange={(e) => set("status", e.target.value)}><option value="">Any review status</option><option value="not_started">Not started</option><option value="in_review">In review</option><option value="changes_requested">Changes requested</option><option value="approved">Approved</option><option value="rejected">Rejected</option></Select>
          <Select aria-label="Risk" className="w-[140px]" value={g("risk")} onChange={(e) => set("risk", e.target.value)}><option value="">Any risk</option><option value="high">High or critical</option><option value="medium">Medium</option><option value="low">Low or info</option></Select>
        </div>
        <Async q={q} rows={6}>{(r) => !r.data.length ? <EmptyState title="No contracts match" body="Upload an agreement to see its extracted terms, risk findings and clause table." action={can("documents:write") ? <Button variant="primary" onClick={() => setUp(true)}>Upload for review</Button> : undefined} /> : (
          <><Table><thead><tr><th className="th">Contract</th><th className="th">Risk</th><th className="th">Open findings</th><th className="th">Review</th><th className="th">Owner</th><th className="th">Expiry</th><th className="th">Processing</th></tr></thead><tbody>
            {r.data.map((d) => <tr key={d.id} className="hover:bg-sunken/50"><td className="td"><Link href={`/documents/${d.id}?tab=findings`} className="font-medium hover:text-brand">{d.name}</Link><div className="text-xs text-ink-faint">{(d.docType ?? "unclassified").replace(/_/g, " ")}</div></td><td className="td"><RiskBadge level={d.riskLevel} score={d.riskScore} /></td><td className="td tabular">{d.openFindings}{d.highFindings > 0 && <span className="ml-1 text-risk-critical">({d.highFindings} high)</span>}</td><td className="td"><StatusBadge status={d.reviewStatus} /></td><td className="td text-ink-soft">{d.ownerName ?? "-"}</td><td className="td tabular text-ink-soft">{fmtDate(d.expiryDate)}</td><td className="td"><StatusBadge status={d.status} /></td></tr>)}</tbody></Table>
          <Pagination page={r.page} onPage={(o) => set("offset", String(o))} /></>)}</Async>
      </Panel>
      <UploadModal open={up} onClose={() => setUp(false)} />
    </>
  );
}
