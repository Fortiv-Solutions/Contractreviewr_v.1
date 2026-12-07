"use client";
import { useMutation, useQuery, useQueryClient, type UseQueryOptions } from "@tanstack/react-query";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}

export type Envelope<T> = { data: T; page?: { total: number; limit: number; offset: number; pending?: number }; [k: string]: unknown };

export async function api<T = unknown>(path: string, o: { method?: string; json?: unknown; form?: FormData; signal?: AbortSignal } = {}): Promise<Envelope<T>> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (o.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.json); } else if (o.form) body = o.form;
  const res = await fetch(`/api${path}`, { method: o.method ?? (body ? "POST" : "GET"), headers, body, credentials: "same-origin", signal: o.signal });
  const ct = res.headers.get("content-type") ?? "";
  if (!ct.includes("json")) { if (!res.ok) throw new ApiError(res.status, "error", `Request failed (${res.status})`); return { data: (await res.blob()) as unknown as T }; }
  const json = await res.json();
  if (!res.ok) throw new ApiError(res.status, json?.error?.code ?? "error", json?.error?.message ?? "Something went wrong", json?.error?.details);
  return json;
}

export const qs = (o: Record<string, string | number | boolean | null | undefined>) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "" && v !== false) p.set(k, String(v)); const s = p.toString(); return s ? `?${s}` : ""; };

export function useGet<T = unknown>(path: string | null, opts: Partial<UseQueryOptions<Envelope<T>>> & { poll?: number | ((d?: Envelope<T>) => number | false) } = {}) {
  const { poll, ...rest } = opts;
  return useQuery<Envelope<T>>({ queryKey: [path], queryFn: ({ signal }) => api<T>(path!, { signal }), enabled: !!path, refetchInterval: typeof poll === "function" ? ((q) => poll(q.state.data as Envelope<T> | undefined)) : poll, retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 1, ...rest });
}

/** Mutation helper that invalidates the given query-key prefixes on success. */
export function useAct<A = void, R = unknown>(fn: (a: A) => Promise<R>, invalidate: string[] = []) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => { for (const k of invalidate) qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith(k) }); } });
}
export const useInvalidate = () => { const qc = useQueryClient(); return (prefix: string) => qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith(prefix) }); };

export function download(blob: Blob, name: string) { const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
export function toCsv(rows: Record<string, unknown>[]) { if (!rows.length) return ""; const cols = Object.keys(rows[0]); const esc = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }; return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n"); }
export const exportCsv = (rows: Record<string, unknown>[], name: string) => download(new Blob([toCsv(rows)], { type: "text/csv" }), name);

export const fmtDate = (v?: string | null) => (v ? new Date(v.length === 10 ? v + "T00:00:00Z" : v).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: v.length === 10 ? "UTC" : undefined }) : "-");
export const fmtDateTime = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");
export const fmtNum = (n?: number | string | null, dp = 0) => (n === null || n === undefined || n === "" ? "-" : Number(n).toLocaleString("en-IN", { maximumFractionDigits: dp, minimumFractionDigits: dp }));
export const fmtInr = (n?: number | string | null) => (n === null || n === undefined || n === "" ? "-" : new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(Number(n)));
export const ago = (v?: string | null) => { if (!v) return "-"; const s = (Date.now() - new Date(v).getTime()) / 1000; if (s < 60) return "just now"; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`; return `${Math.floor(s / 86400)} d ago`; };
export const bytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
export const titleCase = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
