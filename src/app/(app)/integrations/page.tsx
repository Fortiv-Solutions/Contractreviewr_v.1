"use client";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ago, api, useAct, useGet } from "@/lib/client/api";
import { Async, Badge, Button, EmptyState, Field, Input, Modal, PageHeader, Panel, StatusBadge, useToast } from "@/components/ui";

type C = { id: string; name: string; category: string; description: string; auth: string; fields: { key: string; label: string; secret: boolean; placeholder?: string }[]; capabilities: string[]; status: string; account: string | null; scopes: string[]; lastSyncAt: string | null; lastError: string | null; setupHint: string | null };
const STATUS_LABEL: Record<string, string> = { connected: "Connected", disconnected: "Not connected", not_configured: "Server not configured", error: "Connection error", unavailable: "Not available yet" };

export default function IntegrationsPage() {
  const sp = useSearchParams(); const toast = useToast(); const q = useGet<C[]>("/integrations"); const [cfg, setCfg] = useState<C | null>(null), [vals, setVals] = useState<Record<string, string>>({}), [logs, setLogs] = useState<string | null>(null);
  useEffect(() => { if (sp.get("connected")) toast.success(`Connected ${sp.get("connected")}`); if (sp.get("error")) toast.error(new Error(`Connection failed: ${sp.get("error")}`)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const connect = useAct(async (a: { c: C; body: Record<string, string> }) => api<{ authUrl?: string; status?: string }>(`/integrations/${a.c.id}/connect`, { json: a.body }), ["/integrations"]);
  const sync = useAct(async (c: C) => api<{ imported: number; skipped: number }>(`/integrations/${c.id}/sync`, { json: {} }), ["/integrations", "/documents"]);
  const disc = useAct(async (c: C) => api(`/integrations/${c.id}/disconnect`, { json: {} }), ["/integrations"]);
  const lq = useGet<{ id: string; status: string; message: string; itemsSynced: number; createdAt: string }[]>(logs ? `/integrations/${logs}/logs` : null);
  async function start(c: C) { if (c.auth === "oauth2") { try { const r = await connect.mutateAsync({ c, body: {} }); if (r.data.authUrl) window.location.href = r.data.authUrl; } catch (e) { toast.error(e); } } else { setVals({}); setCfg(c); } }
  const groups = (d: C[]) => Array.from(new Set(d.map((c) => c.category)));
  return (
    <>
      <PageHeader title="Integrations" sub="Connections are real: a connector only shows Connected after a successful authenticated call. Credentials are encrypted at rest." />
      <Async q={q} rows={6}>{({ data }) => <div className="space-y-6">{groups(data).map((g) => <section key={g}><h2 className="mb-2 text-sm font-semibold">{g}</h2><div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{data.filter((c) => c.category === g).map((c) => (
        <Panel key={c.id} className="flex flex-col"><div className="flex items-start justify-between gap-2"><div><h3 className="font-medium">{c.name}</h3><p className="mt-0.5 text-sm text-ink-soft">{c.description}</p></div><StatusBadge status={c.status} label={STATUS_LABEL[c.status]} /></div>
          <dl className="mt-3 space-y-0.5 text-xs text-ink-soft">{c.account && <div>Account: <b className="text-ink">{c.account}</b></div>}{c.scopes.length > 0 && <div>Permissions: {c.scopes.join(", ")}</div>}<div>Last sync: {c.lastSyncAt ? ago(c.lastSyncAt) : "never"}</div>{c.capabilities.length > 0 && <div>Can: {c.capabilities.map((x) => x.replace("_", " ")).join(", ")}</div>}{c.lastError && <div className="text-risk-critical">Error: {c.lastError}</div>}{c.setupHint && <div className="text-risk-medium">{c.setupHint}</div>}</dl>
          <div className="mt-auto flex flex-wrap gap-2 pt-3">{c.status === "connected" ? <>{c.capabilities.some((x) => x.startsWith("import")) && <Button size="sm" variant="primary" loading={sync.isPending && sync.variables?.id === c.id} onClick={async () => { try { const r = await sync.mutateAsync(c); toast.success(`Imported ${r.data.imported}, skipped ${r.data.skipped}`); } catch (e) { toast.error(e); } }}>Sync now</Button>}<Button size="sm" onClick={async () => { await disc.mutateAsync(c); toast.success("Disconnected"); }}>Disconnect</Button></> : c.status === "unavailable" ? <Badge>Planned</Badge> : <Button size="sm" variant="primary" disabled={c.status === "not_configured"} onClick={() => start(c)}>Connect</Button>}<Button size="sm" variant="ghost" onClick={() => setLogs(c.id)}>Sync history</Button></div>
        </Panel>))}</div></section>)}</div>}</Async>
      <Modal open={!!cfg} onClose={() => setCfg(null)} title={`Connect ${cfg?.name}`} footer={<><Button onClick={() => setCfg(null)}>Cancel</Button><Button variant="primary" loading={connect.isPending} onClick={async () => { try { await connect.mutateAsync({ c: cfg!, body: vals }); toast.success(`${cfg!.name} connected`); setCfg(null); } catch (e) { toast.error(e); } }}>Test and connect</Button></>}><p className="mb-3 text-sm text-ink-soft">We make a live call with these credentials. They are stored encrypted only if the call succeeds.</p><div className="space-y-3">{cfg?.fields.map((f) => <Field key={f.key} label={f.label}><Input type={f.secret ? "password" : "text"} autoComplete="off" placeholder={f.placeholder} value={vals[f.key] ?? ""} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} /></Field>)}</div></Modal>
      <Modal open={!!logs} onClose={() => setLogs(null)} title="Synchronisation history"><Async q={lq} rows={3}>{({ data }) => !data.length ? <EmptyState title="No sync runs yet" /> : <ul className="divide-y divide-line text-sm">{data.map((l) => <li key={l.id} className="py-2"><StatusBadge status={l.status === "ok" ? "succeeded" : "error"} /> <span className="text-ink-soft">{ago(l.createdAt)}</span><p className="mt-0.5">{l.message}</p></li>)}</ul>}</Async></Modal>
    </>
  );
}
