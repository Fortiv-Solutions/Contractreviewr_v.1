"use client";
import React, { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Inbox, Loader2, Lock, X, XCircle } from "lucide-react";
import { ApiError, type Envelope } from "@/lib/client/api";
import type { UseQueryResult } from "@tanstack/react-query";

export const cn = (...a: ClassValue[]) => twMerge(clsx(a));

/* ---------------------------------------------------------------- buttons */
type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" | "danger"; size?: "sm" | "md"; loading?: boolean; icon?: React.ReactNode };
export const Button = React.forwardRef<HTMLButtonElement, BtnProps>(function Button({ variant = "secondary", size = "md", loading, icon, className, children, disabled, type = "button", ...p }, ref) {
  return <button ref={ref} type={type} disabled={disabled || loading} className={cn("btn", `btn-${size}`, `btn-${variant}`, className)} {...p}>{loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : icon}{children}</button>;
});

/* ---------------------------------------------------------------- form fields */
export function Field({ label, hint, error, children, className }: { label: string; hint?: string; error?: string | null; children: React.ReactNode; className?: string }) {
  const id = useId();
  return (
    <div className={cn("space-y-1", className)}>
      <label htmlFor={id} className="block text-sm font-medium text-ink">{label}</label>
      {React.isValidElement(children) ? React.cloneElement(children as React.ReactElement<{ id?: string }>, { id }) : children}
      {hint && !error && <p className="text-xs text-ink-faint">{hint}</p>}
      {error && <p role="alert" className="text-xs text-risk-critical">{error}</p>}
    </div>
  );
}
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) { return <input ref={ref} className={cn("input", className)} {...p} />; });
export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...p }, ref) { return <textarea ref={ref} className={cn("textarea", className)} {...p} />; });
export function Select({ className, children, ...p }: React.SelectHTMLAttributes<HTMLSelectElement>) { return <select className={cn("input pr-8", className)} {...p}>{children}</select>; }

/* ---------------------------------------------------------------- badges */
const TONES = {
  neutral: "bg-sunken text-ink-soft border-line", brand: "bg-brand-soft text-brand-dark border-brand-ring/40", critical: "bg-risk-critical-bg text-risk-critical border-risk-critical/20",
  high: "bg-risk-high-bg text-risk-high border-risk-high/20", medium: "bg-risk-medium-bg text-risk-medium border-risk-medium/25", low: "bg-risk-low-bg text-risk-low border-risk-low/20", info: "bg-risk-info-bg text-risk-info border-risk-info/20",
} as const;
export type Tone = keyof typeof TONES;
export function Badge({ tone = "neutral", children, className, title }: { tone?: Tone; children: React.ReactNode; className?: string; title?: string }) {
  return <span title={title} className={cn("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs font-medium leading-4 whitespace-nowrap", TONES[tone], className)}>{children}</span>;
}
export const LEVEL_LABEL: Record<string, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low", info: "Informational", unrated: "Not rated" };
export function RiskBadge({ level, score }: { level?: string | null; score?: number | null }) {
  if (!level) return <span className="text-xs text-ink-faint">Not rated</span>;
  return <Badge tone={(level as Tone) in TONES ? (level as Tone) : "neutral"} title={score != null ? `Risk score ${score}/100 (fortiv-risk-v1)` : undefined}>{LEVEL_LABEL[level] ?? level}{score != null && <span className="tabular opacity-70">{score}</span>}</Badge>;
}
const STATUS_TONE: Record<string, Tone> = { processed: "low", processing: "brand", uploaded: "neutral", failed: "critical", needs_review: "medium", approved: "low", rejected: "critical", in_review: "brand", not_started: "neutral", changes_requested: "medium", open: "brand", accepted: "low", resolved: "low", legal_review: "medium", escalated: "critical", pending: "medium", done: "low", todo: "neutral", in_progress: "brand", blocked: "high", cancelled: "neutral", active: "low", draft: "neutral", inactive: "neutral", succeeded: "low", running: "brand", waiting: "medium", connected: "low", disconnected: "neutral", not_configured: "medium", error: "critical", unavailable: "neutral", matched: "low", exception: "high", pass: "low", breach: "critical", warning: "medium", unknown: "neutral", present: "low", missing: "critical", expired: "high", verify: "medium", verified: "low", uncertain: "medium", queued: "neutral", dead: "critical", skipped: "neutral" };
export function StatusBadge({ status, label }: { status: string; label?: string }) { return <Badge tone={STATUS_TONE[status] ?? "neutral"}>{label ?? status.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase())}</Badge>; }

/* ---------------------------------------------------------------- toasts */
type Toast = { id: number; kind: "success" | "error" | "info"; text: string };
const ToastCtx = createContext<{ push: (kind: Toast["kind"], text: string) => void }>({ push: () => {} });
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast["kind"], text: string) => { const id = Date.now() + Math.random(); setItems((s) => [...s.slice(-3), { id, kind, text }]); setTimeout(() => setItems((s) => s.filter((t) => t.id !== id)), kind === "error" ? 7000 : 4000); }, []);
  return (
    <ToastCtx.Provider value={{ push }}>
      {children}
      <div aria-live="polite" className="fixed bottom-4 right-4 z-[100] flex w-[360px] max-w-[calc(100vw-2rem)] flex-col gap-2">
        {items.map((t) => (
          <div key={t.id} role={t.kind === "error" ? "alert" : "status"} className={cn("flex items-start gap-2 rounded-lg border bg-panel px-3 py-2.5 text-sm shadow-pop", t.kind === "error" ? "border-risk-critical/30" : "border-line")}>
            {t.kind === "success" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-risk-low" /> : t.kind === "error" ? <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-risk-critical" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-ink-soft" />}
            <span className="flex-1">{t.text}</span>
            <button aria-label="Dismiss" onClick={() => setItems((s) => s.filter((x) => x.id !== t.id))} className="text-ink-faint hover:text-ink"><X className="h-4 w-4" /></button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export function useToast() {
  const { push } = useContext(ToastCtx);
  return { success: (t: string) => push("success", t), error: (e: unknown) => push("error", e instanceof Error ? e.message : String(e)), info: (t: string) => push("info", t) };
}

/* ---------------------------------------------------------------- modal / confirm */
export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); if (e.key === "Tab" && ref.current) { const f = ref.current.querySelectorAll<HTMLElement>("button,[href],input,select,textarea,[tabindex]:not([tabindex='-1'])"); if (!f.length) return; const first = f[0], last = f[f.length - 1]; if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } } };
    document.addEventListener("keydown", onKey); setTimeout(() => ref.current?.querySelector<HTMLElement>("input,select,textarea,button:not([aria-label='Close'])")?.focus(), 30);
    return () => { document.removeEventListener("keydown", onKey); prev?.focus(); };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink/35 p-4 pt-[8vh]" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={cn("w-full rounded-xl border border-line bg-panel shadow-pop", wide ? "max-w-3xl" : "max-w-lg")}>
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5"><h2 className="text-base font-semibold">{title}</h2><button aria-label="Close" onClick={onClose} className="rounded p-1 text-ink-faint hover:bg-sunken hover:text-ink"><X className="h-4 w-4" /></button></div>
        <div className="px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}
export function ConfirmDialog({ open, onClose, onConfirm, title, body, confirmLabel = "Confirm", danger, loading }: { open: boolean; onClose: () => void; onConfirm: () => void; title: string; body: React.ReactNode; confirmLabel?: string; danger?: boolean; loading?: boolean }) {
  return <Modal open={open} onClose={onClose} title={title} footer={<><Button onClick={onClose}>Cancel</Button><Button variant={danger ? "danger" : "primary"} loading={loading} onClick={onConfirm}>{confirmLabel}</Button></>}><div className="text-sm text-ink-soft">{body}</div></Modal>;
}

/* ---------------------------------------------------------------- menus / tabs */
export function Menu({ trigger, items, align = "right" }: { trigger: React.ReactNode; items: { label: string; onClick: () => void; danger?: boolean; disabled?: boolean; icon?: React.ReactNode }[]; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; const k = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false); document.addEventListener("mousedown", h); document.addEventListener("keydown", k); return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); }; }, [open]);
  return (
    <div ref={ref} className="relative inline-block">
      <span onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>{trigger}</span>
      {open && <div role="menu" className={cn("absolute z-40 mt-1 min-w-[190px] overflow-hidden rounded-lg border border-line bg-panel py-1 shadow-pop", align === "right" ? "right-0" : "left-0")}>
        {items.map((it) => <button key={it.label} role="menuitem" disabled={it.disabled} onClick={() => { setOpen(false); it.onClick(); }} className={cn("flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-sunken disabled:opacity-40", it.danger && "text-risk-critical")}>{it.icon}{it.label}</button>)}
      </div>}
    </div>
  );
}
export function Tabs<T extends string>({ tabs, value, onChange, className }: { tabs: { id: T; label: string; count?: number | null }[]; value: T; onChange: (t: T) => void; className?: string }) {
  return (
    <div role="tablist" className={cn("flex gap-1 overflow-x-auto border-b border-line scroll-thin", className)}>
      {tabs.map((t) => <button key={t.id} role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)} className={cn("-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors", value === t.id ? "border-brand text-brand-dark" : "border-transparent text-ink-soft hover:text-ink")}>{t.label}{t.count != null && <span className="ml-1.5 rounded bg-sunken px-1.5 text-xs tabular text-ink-soft">{t.count}</span>}</button>)}
    </div>
  );
}

/* ---------------------------------------------------------------- states */
export const Spinner = ({ className }: { className?: string }) => <Loader2 className={cn("h-4 w-4 animate-spin text-ink-faint", className)} aria-label="Loading" />;
export const Skeleton = ({ className }: { className?: string }) => <div className={cn("animate-pulse rounded bg-sunken", className)} />;
export function Loading({ rows = 4 }: { rows?: number }) { return <div className="space-y-2 p-4" aria-busy="true">{Array.from({ length: rows }).map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}</div>; }
export function EmptyState({ title, body, action, icon }: { title: string; body?: string; action?: React.ReactNode; icon?: React.ReactNode }) {
  return <div className="flex flex-col items-center px-6 py-12 text-center"><div className="mb-3 text-ink-faint">{icon ?? <Inbox className="h-8 w-8" />}</div><h3 className="text-sm font-semibold">{title}</h3>{body && <p className="mt-1 max-w-sm text-sm text-ink-soft">{body}</p>}{action && <div className="mt-4">{action}</div>}</div>;
}
export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const denied = error instanceof ApiError && error.status === 403;
  if (denied) return <EmptyState icon={<Lock className="h-8 w-8" />} title="You do not have access to this" body="Your role does not include this permission. Ask an organization admin if you need it." />;
  return <EmptyState icon={<AlertTriangle className="h-8 w-8 text-risk-high" />} title="This could not be loaded" body={error instanceof Error ? error.message : "Unexpected error"} action={retry && <Button onClick={retry}>Try again</Button>} />;
}
/** Renders loading / error / content for a query. */
export function Async<T>({ q, children, rows, empty }: { q: UseQueryResult<Envelope<T>>; children: (d: Envelope<T>) => React.ReactNode; rows?: number; empty?: (d: T) => boolean | React.ReactNode }) {
  if (q.isLoading) return <Loading rows={rows} />;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return null;
  return <>{children(q.data)}</>;
}
export function Pagination({ page, onPage }: { page?: { total: number; limit: number; offset: number }; onPage: (offset: number) => void }) {
  if (!page || page.total <= page.limit) return page ? <div className="px-3 py-2 text-xs text-ink-soft">{page.total} {page.total === 1 ? "result" : "results"}</div> : null;
  const from = page.offset + 1, to = Math.min(page.total, page.offset + page.limit);
  return (
    <div className="flex items-center justify-between border-t border-line px-3 py-2 text-xs text-ink-soft">
      <span className="tabular">{from}-{to} of {page.total}</span>
      <div className="flex gap-1"><Button size="sm" aria-label="Previous page" disabled={page.offset === 0} onClick={() => onPage(Math.max(0, page.offset - page.limit))} icon={<ChevronLeft className="h-3.5 w-3.5" />} /><Button size="sm" aria-label="Next page" disabled={to >= page.total} onClick={() => onPage(page.offset + page.limit)} icon={<ChevronRight className="h-3.5 w-3.5" />} /></div>
    </div>
  );
}
export function Progress({ value, tone = "brand" }: { value: number; tone?: "brand" | "warn" | "bad" }) { return <div className="h-1.5 w-full overflow-hidden rounded bg-sunken" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}><div className={cn("h-full rounded", tone === "brand" ? "bg-brand" : tone === "warn" ? "bg-risk-medium" : "bg-risk-critical")} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></div>; }

/* ---------------------------------------------------------------- layout */
export function PageHeader({ title, sub, actions }: { title: string; sub?: React.ReactNode; actions?: React.ReactNode }) {
  return <div className="mb-4 flex flex-wrap items-end justify-between gap-3"><div><h1 className="text-xl font-semibold tracking-tight">{title}</h1>{sub && <p className="mt-0.5 text-sm text-ink-soft">{sub}</p>}</div>{actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}</div>;
}
export const Panel = ({ title, actions, children, className, flush }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; flush?: boolean }) => (
  <section className={cn("panel", className)}>{(title || actions) && <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5"><h2 className="text-sm font-semibold">{title}</h2><div className="flex items-center gap-1.5">{actions}</div></header>}<div className={flush ? "" : "p-4"}>{children}</div></section>
);
export function Table({ children, className }: { children: React.ReactNode; className?: string }) { return <div className={cn("overflow-x-auto scroll-thin", className)}><table className="w-full border-collapse">{children}</table></div>; }
export function SortTh({ id, label, sort, dir, onSort, className }: { id: string; label: string; sort: string; dir: string; onSort: (id: string) => void; className?: string }) {
  const active = sort === id; return <th className={cn("th", className)} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}><button onClick={() => onSort(id)} className="inline-flex items-center gap-1 hover:text-ink">{label}<span className={cn("text-[10px]", active ? "text-brand" : "text-transparent")}>{dir === "asc" ? "▲" : "▼"}</span></button></th>;
}
export function Stat({ label, value, sub, href, tone }: { label: string; value: React.ReactNode; sub?: string; href?: string; tone?: string }) {
  const inner = <><div className="text-xs text-ink-soft">{label}</div><div className={cn("mt-0.5 text-xl font-semibold tabular", tone === "bad" && "text-risk-critical", tone === "warn" && "text-risk-high", tone === "good" && "text-risk-low")}>{value}</div>{sub && <div className="text-xs text-ink-faint">{sub}</div>}</>;
  return href ? <a href={href} className="block rounded-lg px-3 py-2 hover:bg-sunken">{inner}</a> : <div className="px-3 py-2">{inner}</div>;
}
export function Confidence({ v }: { v: number }) { const p = Math.round(v * 100); return <span className={cn("tabular text-xs", p >= 80 ? "text-risk-low" : p >= 60 ? "text-risk-medium" : "text-risk-high")} title="Extraction confidence">{p}%</span>; }
export function Disclaimer({ children }: { children?: React.ReactNode }) { return <p className="rounded-lg border border-line bg-sunken/60 px-3 py-2 text-xs text-ink-soft">{children ?? "Assistive analysis only. Findings are generated from extracted text and must be confirmed by a qualified reviewer before any decision."}</p>; }
