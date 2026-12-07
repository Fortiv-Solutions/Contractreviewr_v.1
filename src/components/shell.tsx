"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bell, Building2, ChevronDown, ChevronRight, CircleHelp, FileText, Landmark, LayoutDashboard, ListChecks, LogOut, PanelLeftClose, PanelLeftOpen, Plug, Scale, Search, Settings, ShieldAlert, Sparkles, Users, Workflow, BookOpen, BarChart3, X, CornerDownLeft } from "lucide-react";
import { api, ago, useGet, useInvalidate } from "@/lib/client/api";
import { INDUSTRY_LABEL, useMe, useSwitch } from "@/lib/client/session";
import { Badge, Button, cn, Menu, Modal, Spinner } from "./ui";
import { Copilot, type Scope } from "./copilot";

type Item = { label: string; href: string };
type Nav = { id: string; label: string; href: string; icon: React.ComponentType<{ className?: string }>; perm?: string; industries?: string[]; children?: Item[] };

function buildNav(industry: string): Nav[] {
  return [
    { id: "overview", label: "Overview", href: "/", icon: LayoutDashboard },
    { id: "ai", label: "AI Workspace", href: "/ai", icon: Sparkles, perm: "ai:use" },
    { id: "documents", label: "Documents", href: "/documents", icon: FileText, children: [{ label: "All documents", href: "/documents" }, { label: "Needs attention", href: "/documents?status=failed,needs_review" }, { label: "Archived", href: "/documents?archived=1" }] },
    { id: "contracts", label: "Contract Intelligence", href: "/contracts", icon: Scale, children: [{ label: "Contract reviews", href: "/contracts" }, { label: "Agreement intelligence", href: "/agreements" }, { label: "Compare documents", href: "/compare" }, { label: "Clause library", href: "/clauses" }] },
    { id: "finance", label: "Financial Intelligence", href: "/finance", icon: Landmark, perm: "finance:read", industries: ["finance", "real_estate"], children: [{ label: "Overview", href: "/finance" }, { label: "Bank statements", href: "/finance?tab=bank" }, { label: "Statements & ratios", href: "/finance?tab=statements" }, { label: "Loans & credit", href: "/finance?tab=loans" }, { label: "Covenants", href: "/finance?tab=covenants" }, { label: "Reconciliation", href: "/finance?tab=reconciliation" }] },
    { id: "risk", label: "Risk & Compliance", href: "/risk", icon: ShieldAlert, children: [{ label: "Risk register", href: "/risk" }, { label: "Deadlines", href: "/risk?tab=deadlines" }, { label: "Review policies", href: "/risk?tab=policies" }] },
    { id: "workflows", label: "Workflows", href: "/workflows", icon: Workflow, perm: "workflows:read" },
    { id: "knowledge", label: "Knowledge Base", href: "/knowledge", icon: BookOpen, perm: "knowledge:read" },
    { id: "reports", label: "Reports & Analytics", href: "/reports", icon: BarChart3, perm: "reports:read" },
    { id: "tasks", label: "Tasks & Approvals", href: "/tasks", icon: ListChecks, perm: "tasks:read" },
    { id: "integrations", label: "Integrations", href: "/integrations", icon: Plug, perm: "integrations:manage" },
    { id: "team", label: "Team & Access", href: "/team", icon: Users, perm: "team:read" },
    { id: "settings", label: "Settings", href: "/settings", icon: Settings, perm: "settings:manage" },
  ].filter((n) => !n.industries || n.industries.includes(industry));
}
const RECORDS: Record<string, Item[]> = {
  real_estate: [{ label: "Properties", href: "/entities/properties" }, { label: "Developers", href: "/entities/parties?kind=developer" }, { label: "Buyers & tenants", href: "/entities/parties?kinds=buyer,tenant,seller" }],
  legal: [{ label: "Matters", href: "/entities/matters" }, { label: "Clients", href: "/entities/parties?kind=client" }],
  finance: [{ label: "Borrowers", href: "/entities/parties?kind=borrower" }, { label: "Loan applications", href: "/finance?tab=loans" }],
};

function useAiScope(): Scope {
  const p = usePathname(); const m = /^\/documents\/([0-9a-f-]{36})/.exec(p); const e = /^\/entities\/(parties|properties|matters)\/([0-9a-f-]{36})/.exec(p);
  return { page: p, ...(m ? { documentId: m[1] } : {}), ...(e ? { subjectType: ({ parties: "party", properties: "property", matters: "matter" } as const)[e[1] as "parties"], subjectId: e[2] } : {}) };
}

function Sidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const path = usePathname(); const sp = useSearchParams(); const { industry, can, me } = useMe();
  const full = path + (sp.toString() ? `?${sp.toString()}` : "");
  const nav = useMemo(() => buildNav(industry).filter((n) => !n.perm || can(n.perm)), [industry, me]); // eslint-disable-line react-hooks/exhaustive-deps
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const active = (href: string) => (href === "/" ? path === "/" : href.includes("?") ? full === href : path === href || path.startsWith(href + "/"));
  const childActive = (n: Nav, href: string) => full === href || (!href.includes("?") && path === href && !n.children!.some((c) => c.href !== href && full === c.href));
  const groupActive = (n: Nav) => active(n.href) || n.children?.some((c) => active(c.href)) || (n.id === "contracts" && ["/agreements", "/compare", "/clauses"].some((x) => path.startsWith(x))) || (n.id === "documents" && path.startsWith("/documents"));
  return (
    <aside className={cn("flex shrink-0 flex-col border-r border-line bg-sunken/70 transition-[width] duration-150", collapsed ? "w-[60px]" : "w-[248px]")} aria-label="Primary">
      <div className="flex h-14 items-center justify-between px-3">
        <Link href="/" className="flex items-center gap-2 font-semibold"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-brand text-white">F</span>{!collapsed && <span>Fortiv</span>}</Link>
        {!collapsed && <button aria-label="Collapse sidebar" onClick={onToggle} className="rounded p-1 text-ink-faint hover:bg-line/60 hover:text-ink"><PanelLeftClose className="h-4 w-4" /></button>}
      </div>
      {collapsed && <button aria-label="Expand sidebar" onClick={onToggle} className="mx-auto mb-1 rounded p-1.5 text-ink-faint hover:bg-line/60 hover:text-ink"><PanelLeftOpen className="h-4 w-4" /></button>}
      <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto scroll-thin px-2 pb-3">
        {nav.map((n) => {
          const on = groupActive(n), expanded = !collapsed && n.children && (open[n.id] ?? on);
          return (
            <div key={n.id}>
              <div className="flex items-center">
                <Link href={n.href} title={collapsed ? n.label : undefined} aria-current={on ? "page" : undefined} className={cn("flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm", on ? "bg-brand text-white" : "text-ink-soft hover:bg-line/60 hover:text-ink")}><n.icon className="h-4 w-4 shrink-0" />{!collapsed && <span className="truncate">{n.label}</span>}</Link>
                {!collapsed && n.children && <button aria-label={`${expanded ? "Collapse" : "Expand"} ${n.label}`} aria-expanded={!!expanded} onClick={() => setOpen((o) => ({ ...o, [n.id]: !expanded }))} className="ml-0.5 rounded p-1 text-ink-faint hover:bg-line/60">{expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}</button>}
              </div>
              {expanded && <div className="ml-[18px] mt-0.5 space-y-0.5 border-l border-line pl-2">{n.children!.map((c) => <Link key={c.href} href={c.href} className={cn("block rounded-md px-2 py-1 text-[13px]", childActive(n, c.href) ? "font-medium text-brand-dark" : "text-ink-soft hover:text-ink")}>{c.label}</Link>)}</div>}
            </div>
          );
        })}
        {can("entities:read") && (
          <div className="pt-3">
            {!collapsed && <div className="px-2.5 pb-1 text-xs font-medium text-ink-faint">{INDUSTRY_LABEL[industry]} records</div>}
            {RECORDS[industry].map((r) => <Link key={r.href} href={r.href} title={collapsed ? r.label : undefined} className={cn("flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm", active(r.href) ? "font-medium text-brand-dark" : "text-ink-soft hover:bg-line/60 hover:text-ink")}><Building2 className="h-4 w-4 shrink-0" />{!collapsed && <span className="truncate">{r.label}</span>}</Link>)}
          </div>
        )}
      </nav>
    </aside>
  );
}

type NotificationRow = { id: string; title: string; body: string | null; href: string | null; readAt: string | null; createdAt: string };
function Notifications() {
  const q = useGet<NotificationRow[]>("/notifications", { poll: 30_000 }); const inv = useInvalidate(); const router = useRouter(); const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h); }, [open]);
  const unread = (q.data as unknown as { unread?: number } | undefined)?.unread ?? 0;
  async function read(ids?: string[]) { await api("/notifications/read", { json: ids ? { ids } : { all: true } }); inv("/notifications"); }
  return (
    <div ref={ref} className="relative">
      <button aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`} onClick={() => setOpen((o) => !o)} className="relative rounded-lg p-2 text-ink-soft hover:bg-sunken"><Bell className="h-[18px] w-[18px]" />{unread > 0 && <span className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-brand px-1 text-[10px] font-medium text-white tabular">{unread > 9 ? "9+" : unread}</span>}</button>
      {open && <div className="absolute right-0 z-40 mt-1 w-[360px] overflow-hidden rounded-xl border border-line bg-panel shadow-pop">
        <div className="flex items-center justify-between border-b border-line px-3 py-2"><span className="text-sm font-semibold">Notifications</span><button className="text-xs link" onClick={() => read()}>Mark all read</button></div>
        <div className="max-h-[360px] overflow-y-auto scroll-thin">
          {q.isLoading ? <div className="p-4"><Spinner /></div> : !q.data?.data.length ? <p className="p-6 text-center text-sm text-ink-soft">Nothing new. Alerts about assignments, approvals and expiring contracts appear here.</p> : q.data.data.map((n) => (
            <button key={n.id} onClick={async () => { if (!n.readAt) await read([n.id]); setOpen(false); if (n.href) router.push(n.href); }} className={cn("flex w-full gap-2 border-b border-line px-3 py-2 text-left hover:bg-sunken", !n.readAt && "bg-brand-soft/40")}>
              <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-brand")} /><span className="min-w-0"><span className="block truncate text-sm font-medium">{n.title}</span>{n.body && <span className="block truncate text-xs text-ink-soft">{n.body}</span>}<span className="text-[11px] text-ink-faint">{ago(n.createdAt)}</span></span>
            </button>))}
        </div>
      </div>}
    </div>
  );
}

type Group = { type: string; label: string; items: { id: string; title: string; sub?: string; href: string }[] };
function CommandPalette({ open, onClose, onAsk }: { open: boolean; onClose: () => void; onAsk: (q: string) => void }) {
  const router = useRouter(); const { industry, can } = useMe(); const [q, setQ] = useState(""); const [res, setRes] = useState<Group[]>([]); const [busy, setBusy] = useState(false); const [idx, setIdx] = useState(0);
  const pages: Item[] = useMemo(() => [{ label: "Overview", href: "/" }, { label: "AI Workspace", href: "/ai" }, { label: "Documents", href: "/documents" }, { label: "Contract reviews", href: "/contracts" }, { label: "Agreement intelligence", href: "/agreements" }, { label: "Compare documents", href: "/compare" }, { label: "Clause library", href: "/clauses" }, { label: "Risk register", href: "/risk" }, { label: "Workflows", href: "/workflows" }, { label: "Knowledge base", href: "/knowledge" }, { label: "Reports", href: "/reports" }, { label: "Tasks & approvals", href: "/tasks" }, ...(can("finance:read") && industry !== "legal" ? [{ label: "Financial intelligence", href: "/finance" }] : []), ...(can("integrations:manage") ? [{ label: "Integrations", href: "/integrations" }] : []), ...(can("team:read") ? [{ label: "Team & access", href: "/team" }] : []), ...(can("settings:manage") ? [{ label: "Settings", href: "/settings" }] : [])], [industry, can]);
  useEffect(() => { if (!open) { setQ(""); setRes([]); setIdx(0); } }, [open]);
  useEffect(() => { if (!open || q.trim().length < 2) { setRes([]); return; } setBusy(true); const t = setTimeout(async () => { try { setRes((await api<Group[]>(`/search?q=${encodeURIComponent(q)}`)).data); } catch { setRes([]); } finally { setBusy(false); } }, 200); return () => clearTimeout(t); }, [q, open]);
  const flat: { label: string; sub?: string; run: () => void; group: string }[] = [
    ...pages.filter((p) => !q || p.label.toLowerCase().includes(q.toLowerCase())).slice(0, 6).map((p) => ({ label: p.label, group: "Go to", run: () => router.push(p.href) })),
    ...res.flatMap((g) => g.items.map((i) => ({ label: i.title, sub: i.sub, group: g.label, run: () => router.push(i.href) }))),
    ...(q.trim().length > 1 && can("ai:use") ? [{ label: `Ask the assistant: "${q.trim()}"`, group: "AI", run: () => onAsk(q.trim()) }] : []),
  ];
  const go = (i: number) => { const it = flat[i]; if (it) { onClose(); it.run(); } };
  return (
    <Modal open={open} onClose={onClose} title="Search and commands">
      <div onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(flat.length - 1, i + 1)); } else if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); } else if (e.key === "Enter") { e.preventDefault(); go(idx); } }}>
        <div className="relative"><Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-faint" /><input autoFocus aria-label="Search" value={q} onChange={(e) => { setQ(e.target.value); setIdx(0); }} placeholder="Search documents, clients, properties, matters, tasks, reports" className="input pl-9" />{busy && <Spinner className="absolute right-3 top-2.5" />}</div>
        <div className="mt-3 max-h-[50vh] overflow-y-auto scroll-thin" role="listbox">
          {!flat.length ? <p className="p-4 text-center text-sm text-ink-soft">{q.length > 1 && !busy ? "No results you have access to." : "Type to search."}</p> : flat.map((it, i) => (
            <div key={i}>{(i === 0 || flat[i - 1].group !== it.group) && <div className="px-2 pb-1 pt-2 text-xs font-medium text-ink-faint">{it.group}</div>}
              <button role="option" aria-selected={i === idx} onMouseEnter={() => setIdx(i)} onClick={() => go(i)} className={cn("flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm", i === idx && "bg-brand-soft")}><span className="min-w-0"><span className="block truncate">{it.label}</span>{it.sub && <span className="block truncate text-xs text-ink-soft">{it.sub}</span>}</span>{i === idx && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-ink-faint" />}</button></div>))}
        </div>
      </div>
    </Modal>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { me, industry, workspace, isLoading, error } = useMe(); const sw = useSwitch(); const router = useRouter(); const scope = useAiScope();
  const [collapsed, setCollapsed] = useState(false), [palette, setPalette] = useState(false), [aiOpen, setAiOpen] = useState(false), [pendingQ, setPendingQ] = useState<string | null>(null);
  useEffect(() => { try { setCollapsed(localStorage.getItem("fortiv.sidebar") === "1"); } catch { /* ignore */ } }, []);
  const toggle = useCallback(() => setCollapsed((c) => { try { localStorage.setItem("fortiv.sidebar", c ? "0" : "1"); } catch { /* ignore */ } return !c; }), []);
  useEffect(() => { const h = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); } }; window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h); }, []);
  useEffect(() => { if (me?.needsOnboarding) router.replace("/onboarding"); }, [me?.needsOnboarding, router]);
  if (isLoading) return <div className="grid h-screen place-items-center"><Spinner className="h-6 w-6" /></div>;
  if (error && !me) return <div className="grid h-screen place-items-center p-6 text-center"><div><p className="font-medium">Could not load your session</p><p className="mt-1 text-sm text-ink-soft">{error instanceof Error ? error.message : ""}</p><Button className="mt-3" onClick={() => location.reload()}>Reload</Button></div></div>;
  if (!me?.current) return <div className="grid h-screen place-items-center"><Spinner className="h-6 w-6" /></div>;
  const ask = (q: string) => { setPendingQ(q); setAiOpen(true); };
  return (
    <div className="flex h-screen overflow-hidden">
      <Suspense fallback={<div className="w-[248px] border-r border-line bg-sunken/70" />}><Sidebar collapsed={collapsed} onToggle={toggle} /></Suspense>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-canvas px-4">
          <Menu align="left" trigger={<button className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium hover:bg-sunken" aria-label="Switch organization"><Building2 className="h-4 w-4 text-ink-soft" /><span className="max-w-[200px] truncate">{me.current.orgName}</span><ChevronDown className="h-3.5 w-3.5 text-ink-faint" /></button>} items={me.orgs.map((o) => ({ label: `${o.name}${o.id === me.current!.orgId ? " (current)" : ""}`, onClick: () => o.id !== me.current!.orgId && sw.org(o.id) }))} />
          {me.current.isDemo && <Badge tone="medium" title="This organization contains synthetic data only">Synthetic demo data</Badge>}
          <span className="text-ink-faint">/</span>
          <Menu align="left" trigger={<button className="flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-sm hover:bg-sunken" aria-label="Switch industry workspace">{workspace?.name ?? INDUSTRY_LABEL[industry]}<ChevronDown className="h-3.5 w-3.5 text-ink-faint" /></button>} items={me.workspaces.map((w) => ({ label: `${w.name} (${INDUSTRY_LABEL[w.industry]})`, onClick: () => w.id !== me.current!.workspaceId && sw.workspace(w.id) }))} />
          <button onClick={() => setPalette(true)} className="mx-auto hidden h-9 w-full max-w-md items-center gap-2 rounded-lg border border-line-strong bg-panel px-3 text-sm text-ink-faint hover:border-brand-ring md:flex" aria-label="Open search"><Search className="h-4 w-4" />Search documents, clients, matters...<kbd className="ml-auto rounded border border-line bg-sunken px-1.5 text-[11px] text-ink-soft">Ctrl K</kbd></button>
          <div className="ml-auto flex items-center gap-0.5 md:ml-0">
            <button onClick={() => setPalette(true)} aria-label="Search" className="rounded-lg p-2 text-ink-soft hover:bg-sunken md:hidden"><Search className="h-[18px] w-[18px]" /></button>
            <Button variant={aiOpen ? "primary" : "secondary"} size="sm" icon={<Sparkles className="h-3.5 w-3.5" />} onClick={() => setAiOpen((o) => !o)} aria-pressed={aiOpen} className="mr-1">Ask AI</Button>
            <Notifications />
            <Link href="/tasks" aria-label="Tasks" className="rounded-lg p-2 text-ink-soft hover:bg-sunken"><ListChecks className="h-[18px] w-[18px]" /></Link>
            <Menu trigger={<button aria-label="Help" className="rounded-lg p-2 text-ink-soft hover:bg-sunken"><CircleHelp className="h-[18px] w-[18px]" /></button>} items={[{ label: "Keyboard: Ctrl/Cmd + K opens search", onClick: () => setPalette(true) }, { label: "API reference (docs/API.md)", onClick: () => window.open("https://github.com/", "_blank") }, { label: "How risk scores work", onClick: () => router.push("/risk?tab=policies") }]} />
            <Menu trigger={<button aria-label="Account menu" className="ml-1 grid h-8 w-8 place-items-center rounded-full bg-ink text-xs font-semibold text-white">{me.user.name.split(" ").map((s) => s[0]).slice(0, 2).join("")}</button>} items={[{ label: `${me.user.name} (${me.current.role.replace(/_/g, " ")})`, onClick: () => {}, disabled: true }, { label: "Settings", onClick: () => router.push("/settings") }, { label: "Sign out", onClick: () => sw.logout(), icon: <LogOut className="h-3.5 w-3.5" /> }]} />
          </div>
        </header>
        <div className="flex min-h-0 flex-1">
          <main className="min-w-0 flex-1 overflow-y-auto scroll-thin"><div className="mx-auto max-w-[1400px] px-6 py-5"><Suspense fallback={<div className="p-8"><Spinner /></div>}>{children}</Suspense></div></main>
          {aiOpen && <aside className="flex w-[400px] shrink-0 flex-col border-l border-line bg-panel" aria-label="AI assistant">
            <div className="flex h-12 items-center justify-between border-b border-line px-4"><div className="flex items-center gap-2 text-sm font-semibold"><Sparkles className="h-4 w-4 text-brand" />Assistant<span className="text-xs font-normal text-ink-faint">{scope.documentId ? "scoped to this document" : scope.subjectId ? "scoped to this record" : "organization-wide"}</span></div><button aria-label="Close assistant" onClick={() => setAiOpen(false)} className="rounded p-1 text-ink-faint hover:bg-sunken"><X className="h-4 w-4" /></button></div>
            <CopilotWithPending key={`${scope.documentId ?? ""}${scope.subjectId ?? ""}`} scope={scope} pending={pendingQ} onSent={() => setPendingQ(null)} />
          </aside>}
        </div>
      </div>
      <CommandPalette open={palette} onClose={() => setPalette(false)} onAsk={ask} />
    </div>
  );
}

function CopilotWithPending({ scope, pending, onSent }: { scope: Scope; pending: string | null; onSent: () => void }) {
  return <Copilot className="min-h-0 flex-1" scope={scope} compact initialQuestion={pending} onInitialSent={onSent} />;
}
