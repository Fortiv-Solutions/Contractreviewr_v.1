"use client";
import { useState } from "react";
import { Copilot, type Scope } from "@/components/copilot";
import { ago, useGet } from "@/lib/client/api";
import { Async, EmptyState, PageHeader, Panel, Select } from "@/components/ui";
import { useMe } from "@/lib/client/session";

export default function AiWorkspacePage() {
  const { can, industry } = useMe();
  const docs = useGet<{ id: string; name: string }[]>("/documents?status=processed&limit=100&sort=name&dir=asc");
  const subjects = useGet<{ id: string; name: string; type: "property" | "matter" | "loan" }[]>("/agreement/subjects");
  const hist = useGet<{ id: string; title: string; createdAt: string }[]>("/ai/sessions");
  const [docId, setDocId] = useState(""), [subject, setSubject] = useState(""), [key, setKey] = useState(0);
  if (!can("ai:use")) return <EmptyState title="The assistant is not available for your role" />;
  const s = subjects.data?.data.find((x) => `${x.type}:${x.id}` === subject);
  const scope: Scope = { ...(docId ? { documentId: docId } : {}), ...(s ? { subjectType: s.type, subjectId: s.id } : {}), page: "ai" };
  return (
    <>
      <PageHeader title="AI Workspace" sub="Ask across your authorised documents, run deterministic analysis, and propose actions you confirm. Every answer shows its sources." />
      <div className="grid gap-5 lg:grid-cols-[280px_1fr]">
        <div className="space-y-5">
          <Panel title="Context">
            <label className="mb-3 block text-sm font-medium" htmlFor="ctx-doc">Document</label>
            <Select id="ctx-doc" value={docId} onChange={(e) => { setDocId(e.target.value); setKey((k) => k + 1); }}><option value="">All authorised documents</option>{docs.data?.data.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>
            <label className="mb-1 mt-3 block text-sm font-medium" htmlFor="ctx-subj">{industry === "legal" ? "Matter" : industry === "finance" ? "Loan application" : "Property"}</label>
            <Select id="ctx-subj" value={subject} onChange={(e) => { setSubject(e.target.value); setKey((k) => k + 1); }}><option value="">None</option>{subjects.data?.data.map((x) => <option key={x.type + x.id} value={`${x.type}:${x.id}`}>{x.name}</option>)}</Select>
            <p className="mt-3 text-xs text-ink-faint">Changing context starts a new conversation. Questions only see what your role may access.</p>
          </Panel>
          <Panel flush title="Recent conversations"><Async q={hist} rows={3}>{({ data }) => !data.length ? <EmptyState title="No conversations yet" /> : <ul className="divide-y divide-line">{data.slice(0, 8).map((h) => <li key={h.id} className="px-4 py-2 text-sm"><div className="truncate">{h.title}</div><div className="text-xs text-ink-faint">{ago(h.createdAt)}</div></li>)}</ul>}</Async></Panel>
        </div>
        <Panel flush className="flex h-[calc(100vh-190px)] min-h-[520px] flex-col"><Copilot key={key} scope={scope} className="h-full" /></Panel>
      </div>
    </>
  );
}
