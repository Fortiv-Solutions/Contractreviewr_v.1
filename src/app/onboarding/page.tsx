"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Building2, Check, Gavel, Landmark, Loader2 } from "lucide-react";
import { api, ApiError, useGet } from "@/lib/client/api";
import { Button, cn, Field, Input, Progress, Select, StatusBadge, useToast } from "@/components/ui";
import { useMe } from "@/lib/client/session";

type Industry = "real_estate" | "legal" | "finance";
const INDUSTRIES: { id: Industry; label: string; sub: string; icon: typeof Gavel }[] = [
  { id: "real_estate", label: "Real estate", sub: "Sale and builder-buyer agreements, leases, title evidence, payment schedules.", icon: Building2 },
  { id: "legal", label: "Law firm or legal team", sub: "MSAs, NDAs, amendments, clause review, matters and obligations.", icon: Gavel },
  { id: "finance", label: "Banking and finance", sub: "Bank statements, financial statements, loan agreements, covenants.", icon: Landmark },
];
const STEPS = ["Industry", "Organization", "Team", "First document", "First analysis"];

export default function OnboardingPage() {
  const router = useRouter(); const toast = useToast(); const { me, isLoading } = useMe();
  const [step, setStep] = useState(0), [industry, setIndustry] = useState<Industry>("legal"), [extra, setExtra] = useState<Industry[]>([]), [name, setName] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const [invites, setInvites] = useState<{ email: string; role: string; link?: string }[]>([]), [ie, setIe] = useState(""), [ir, setIr] = useState("reviewer");
  const [docId, setDocId] = useState<string | null>(null); const input = useRef<HTMLInputElement>(null);
  const doc = useGet<{ status: string; stages: { stage: string; status: string }[]; riskLevel: string | null; riskScore: number | null }>(docId && step === 4 ? `/documents/${docId}` : null, { poll: (d) => (d && ["uploaded", "processing"].includes(d.data.status) ? 1200 : false) });
  const hasOrg = !!me?.current;

  async function createOrg() {
    if (name.trim().length < 2) { setErr("Enter your organization name"); return; }
    setBusy(true); setErr(null);
    try { if (!hasOrg) await api("/onboarding/organization", { json: { name: name.trim(), industry, extraIndustries: extra } }); setStep(2); } catch (e) { setErr(e instanceof Error ? e.message : "Could not create the organization"); } finally { setBusy(false); }
  }
  async function invite() {
    if (!/^\S+@\S+\.\S+$/.test(ie)) { setErr("Enter a valid email address"); return; } setErr(null);
    try { const r = await api<{ inviteUrl: string }>("/org/invitations", { json: { email: ie, role: ir } }); setInvites([...invites, { email: ie, role: ir, link: `${location.origin}${r.data.inviteUrl}` }]); setIe(""); } catch (e) { setErr(e instanceof Error ? e.message : "Invite failed"); }
  }
  async function upload(f: File) {
    setBusy(true); setErr(null);
    try { const form = new FormData(); form.append("files", f); const r = await api<{ ok: boolean; documentId?: string; error?: string }[]>("/documents", { form }); const x = r.data[0]; if (!x.ok) throw new Error(x.error); setDocId(x.documentId!); setStep(4); } catch (e) { setErr(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "Upload failed"); } finally { setBusy(false); }
  }
  if (isLoading) return <div className="grid min-h-screen place-items-center"><Loader2 className="h-6 w-6 animate-spin text-ink-faint" /></div>;
  const d = doc.data?.data; const running = d && ["uploaded", "processing"].includes(d.status); const doneN = d?.stages.filter((s) => ["succeeded", "skipped"].includes(s.status)).length ?? 0;

  return (
    <main className="mx-auto min-h-screen max-w-2xl px-6 py-10">
      <div className="mb-8 flex items-center gap-2 font-semibold"><span className="grid h-8 w-8 place-items-center rounded-lg bg-brand text-white">F</span>Fortiv Intelligence</div>
      <ol className="mb-8 flex gap-2" aria-label="Setup steps">{STEPS.map((s, i) => <li key={s} className="flex-1"><div className={cn("h-1 rounded", i <= step ? "bg-brand" : "bg-line")} /><div className={cn("mt-1.5 text-xs", i === step ? "font-medium text-ink" : "text-ink-faint")}>{s}</div></li>)}</ol>

      {step === 0 && <section><h1 className="text-2xl font-semibold tracking-tight">What kind of work will you do here?</h1><p className="mt-1 text-sm text-ink-soft">This sets up your workspace with the right document types, review rules and checklists. You can add the other workspaces later.</p>
        <div className="mt-6 grid gap-3" role="radiogroup" aria-label="Industry">{INDUSTRIES.map((i) => <button key={i.id} role="radio" aria-checked={industry === i.id} onClick={() => setIndustry(i.id)} className={cn("flex items-start gap-3 rounded-xl border p-4 text-left", industry === i.id ? "border-brand bg-brand-soft/50 ring-1 ring-brand" : "border-line bg-panel hover:bg-sunken")}><i.icon className="mt-0.5 h-5 w-5 text-brand" /><span><span className="block font-medium">{i.label}</span><span className="text-sm text-ink-soft">{i.sub}</span></span></button>)}</div>
        <div className="mt-6 flex justify-end"><Button variant="primary" onClick={() => setStep(1)}>Continue</Button></div></section>}

      {step === 1 && <section><h1 className="text-2xl font-semibold tracking-tight">Name your organization</h1>
        {hasOrg ? <p className="mt-3 rounded-lg border border-line bg-sunken/60 p-3 text-sm">You already belong to <b>{me?.current?.orgName}</b>. <Link className="link" href="/">Go to your workspace</Link> or continue to upload your first document.</p> : (
          <div className="mt-6 space-y-4"><Field label="Organization name" error={err}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Legal LLP" autoFocus /></Field>
            <fieldset><legend className="mb-1 text-sm font-medium">Additional workspaces (optional)</legend><div className="flex flex-wrap gap-3 text-sm">{INDUSTRIES.filter((i) => i.id !== industry).map((i) => <label key={i.id} className="flex items-center gap-2"><input type="checkbox" checked={extra.includes(i.id)} onChange={(e) => setExtra(e.target.checked ? [...extra, i.id] : extra.filter((x) => x !== i.id))} />{i.label}</label>)}</div></fieldset></div>)}
        <div className="mt-6 flex justify-between"><Button onClick={() => setStep(0)}>Back</Button>{hasOrg ? <Button variant="primary" onClick={() => setStep(2)}>Continue</Button> : <Button variant="primary" loading={busy} onClick={createOrg}>Create organization</Button>}</div></section>}

      {step === 2 && <section><h1 className="text-2xl font-semibold tracking-tight">Invite your team</h1><p className="mt-1 text-sm text-ink-soft">Optional. Email delivery is not configured on this server, so you will get a link to share with each person.</p>
        <div className="mt-6 flex gap-2"><Input aria-label="Email" type="email" placeholder="colleague@company.com" value={ie} onChange={(e) => setIe(e.target.value)} /><Select aria-label="Role" className="w-[150px]" value={ir} onChange={(e) => setIr(e.target.value)}>{["admin", "reviewer", "analyst", "approver", "standard", "read_only"].map((r) => <option key={r} value={r}>{r.replace("_", " ")}</option>)}</Select><Button onClick={invite}>Invite</Button></div>
        {err && <p role="alert" className="mt-2 text-sm text-risk-critical">{err}</p>}
        <ul className="mt-3 space-y-2">{invites.map((i) => <li key={i.email} className="rounded-lg border border-line p-3 text-sm"><b>{i.email}</b> as {i.role.replace("_", " ")}<div className="mt-1 break-all rounded bg-sunken px-2 py-1 text-xs">{i.link}</div></li>)}</ul>
        <div className="mt-6 flex justify-between"><Button onClick={() => setStep(1)}>Back</Button><Button variant="primary" onClick={() => { setErr(null); setStep(3); }}>{invites.length ? "Continue" : "Skip for now"}</Button></div></section>}

      {step === 3 && <section><h1 className="text-2xl font-semibold tracking-tight">Upload your first document</h1><p className="mt-1 text-sm text-ink-soft">Choose an agreement, statement or any supported file. It is processed for real: extraction, classification, clauses and risk.</p>
        <button onClick={() => input.current?.click()} disabled={busy} className="mt-6 flex w-full flex-col items-center rounded-xl border-2 border-dashed border-line-strong px-4 py-12 text-center hover:bg-sunken">{busy ? <Loader2 className="h-6 w-6 animate-spin" /> : null}<span className="font-medium">Choose a file</span><span className="text-xs text-ink-soft">PDF, DOCX, XLSX, CSV, TXT or image, up to 25 MB</span></button>
        <input ref={input} data-testid="onboarding-file" type="file" className="hidden" accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.png,.jpg,.jpeg" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        {err && <p role="alert" className="mt-3 text-sm text-risk-critical">{err}</p>}
        <div className="mt-6 flex justify-between"><Button onClick={() => setStep(2)}>Back</Button><Button variant="ghost" onClick={() => { location.assign("/"); }}>Skip to workspace</Button></div></section>}

      {step === 4 && <section><h1 className="text-2xl font-semibold tracking-tight">{running ? "Analysing your document" : d?.status === "processed" ? "Your first analysis is ready" : "Processing finished with a problem"}</h1>
        <div className="mt-6 rounded-xl border border-line bg-panel p-4"><div className="flex items-center justify-between text-sm"><span className="font-medium">{running ? `Stage ${doneN} of ${d?.stages.length ?? 13}` : "Done"}</span>{d && <StatusBadge status={d.status} />}</div><div className="mt-2"><Progress value={d ? (doneN / d.stages.length) * 100 : 0} /></div>
          <ul className="mt-3 grid grid-cols-2 gap-1 text-xs">{d?.stages.map((s) => <li key={s.stage} className="flex items-center gap-1.5">{s.status === "succeeded" || s.status === "skipped" ? <Check className="h-3.5 w-3.5 text-risk-low" /> : s.status === "running" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <span className="h-3.5 w-3.5 rounded-full border border-line-strong" />}<span className={s.status === "failed" ? "text-risk-critical" : ""}>{s.stage}</span></li>)}</ul></div>
        <div className="mt-6 flex justify-end gap-2">{d?.status === "processed" ? <Button variant="primary" onClick={() => { location.assign(`/documents/${docId}?tab=findings`); }}>Open the review</Button> : !running && <Button variant="primary" onClick={() => { location.assign(`/documents/${docId}`); }}>See details</Button>}</div></section>}
    </main>
  );
}
