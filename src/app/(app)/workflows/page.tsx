"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Plus, Sparkles } from "lucide-react";
import { ago, api, useAct, useGet } from "@/lib/client/api";
import { Async, Button, ConfirmDialog, EmptyState, Field, Modal, PageHeader, Panel, StatusBadge, Table, Textarea, useToast, Menu } from "@/components/ui";
import { useMe } from "@/lib/client/session";

type W = { id: string; name: string; description: string | null; status: string; triggerType: string; executions: number; failures: number; lastRun: string | null; updatedAt: string; version: number };
const BLANK = { nodes: [{ id: "n1", type: "trigger", label: "Document processed", config: { event: "document.processed", pos: { x: 260, y: 30 } } }, { id: "n2", type: "end", label: "End", config: { pos: { x: 260, y: 200 } } }], edges: [{ from: "n1", to: "n2" }] };

export default function WorkflowsPage() {
  const { can } = useMe(); const router = useRouter(); const toast = useToast(); const q = useGet<W[]>("/workflows"); const meta = useGet<{ triggers: { value: string; label: string }[] }>("/workflows/meta");
  const [gen, setGen] = useState(false), [prompt, setPrompt] = useState(""), [del, setDel] = useState<W | null>(null);
  const create = useAct(async (b: { name: string; description?: string; graph: unknown }) => api<{ id: string }>("/workflows", { json: b }), ["/workflows"]);
  const toggle = useAct(async (w: W) => api(`/workflows/${w.id}/${w.status === "active" ? "deactivate" : "activate"}`, { json: {} }), ["/workflows"]);
  const rm = useAct(async (id: string) => api(`/workflows/${id}`, { method: "DELETE" }), ["/workflows"]);
  const draft = useAct(async () => api<{ name: string; description: string; graph: unknown; engine: string; note?: string }>("/workflows/generate", { json: { prompt } }), []);
  const label = (t: string) => meta.data?.data.triggers.find((x) => x.value === t)?.label ?? t;
  if (!can("workflows:read")) return <EmptyState title="Workflows are not available for your role" />;
  return (
    <>
      <PageHeader title="Workflows" sub="Automate review steps. Each node runs through the backend and every execution is recorded." actions={can("workflows:manage") && <><Button icon={<Sparkles className="h-4 w-4" />} onClick={() => setGen(true)}>Draft with AI</Button><Button variant="primary" icon={<Plus className="h-4 w-4" />} loading={create.isPending} onClick={async () => { try { const r = await create.mutateAsync({ name: "Untitled workflow", graph: BLANK }); router.push(`/workflows/${r.data.id}`); } catch (e) { toast.error(e); } }}>New workflow</Button></>} />
      <Panel flush><Async q={q}>{({ data }) => !data.length ? <EmptyState title="No workflows yet" body="Start from scratch or describe what should happen and let the assistant draft it." /> : <Table><thead><tr><th className="th">Workflow</th><th className="th">Trigger</th><th className="th">Status</th><th className="th text-right">Executions</th><th className="th text-right">Failures</th><th className="th">Last run</th><th className="th"></th></tr></thead><tbody>{data.map((w) => <tr key={w.id} className="hover:bg-sunken/40"><td className="td"><Link href={`/workflows/${w.id}`} className="font-medium hover:text-brand">{w.name}</Link>{w.description && <div className="max-w-[360px] truncate text-xs text-ink-soft">{w.description}</div>}</td><td className="td text-ink-soft">{label(w.triggerType)}</td><td className="td"><StatusBadge status={w.status} /></td><td className="td text-right tabular">{w.executions}</td><td className="td text-right tabular">{w.failures ? <span className="text-risk-critical">{w.failures}</span> : 0}</td><td className="td text-ink-soft">{w.lastRun ? ago(w.lastRun) : "Never"}</td><td className="td">{can("workflows:manage") && <Menu trigger={<Button size="sm">Actions</Button>} items={[{ label: "Open builder", onClick: () => router.push(`/workflows/${w.id}`) }, { label: w.status === "active" ? "Deactivate" : "Activate", onClick: async () => { try { await toggle.mutateAsync(w); toast.success(w.status === "active" ? "Deactivated" : "Activated"); } catch (e) { toast.error(e); } } }, { label: "Delete", danger: true, onClick: () => setDel(w) }]} />}</td></tr>)}</tbody></Table>}</Async></Panel>
      <Modal open={gen} onClose={() => setGen(false)} title="Draft a workflow" footer={<><Button onClick={() => setGen(false)}>Cancel</Button><Button variant="primary" loading={draft.isPending || create.isPending} disabled={prompt.trim().length < 8} onClick={async () => { try { const d = (await draft.mutateAsync()).data; const r = await create.mutateAsync({ name: d.name, description: d.description, graph: d.graph }); toast.success(d.note ?? `Draft created by ${d.engine === "llm" ? "the AI model" : "template"}. Review it before activating.`); router.push(`/workflows/${r.data.id}`); } catch (e) { toast.error(e); } }}>Create draft</Button></>}>
        <Field label="What should happen?" hint="Example: When a high-risk contract is found, assign a reviewer, create a task and notify the owner."><Textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} /></Field><p className="mt-2 text-xs text-ink-faint">The draft is saved inactive. Nothing runs until you activate it.</p></Modal>
      <ConfirmDialog open={!!del} onClose={() => setDel(null)} danger title="Delete workflow?" body={`"${del?.name}" and its execution history will be removed.`} confirmLabel="Delete" onConfirm={async () => { try { await rm.mutateAsync(del!.id); toast.success("Deleted"); setDel(null); } catch (e) { toast.error(e); } }} />
    </>
  );
}
