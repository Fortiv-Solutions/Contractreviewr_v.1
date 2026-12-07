import { NextResponse } from "next/server";
import { ZodError, type ZodTypeAny, type z } from "zod";
import { authFromToken, tokenFromCookieHeader, type Ctx } from "./auth/session";
import type { Permission } from "./auth/permissions";
import { getDb, type DB } from "./db";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}
export const notFound = (what = "Resource") => new HttpError(404, "not_found", `${what} not found`);
export const forbidden = (msg = "You do not have permission to do this") => new HttpError(403, "forbidden", msg);
export const badRequest = (msg: string, details?: unknown) => new HttpError(400, "bad_request", msg, details);

/* ---- in-memory rate limiter (swap for Redis in multi-instance deployments) ---- */
const buckets = new Map<string, { n: number; reset: number }>();
export function rateLimit(key: string, limit: number, windowMs: number) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset < now) { buckets.set(key, { n: 1, reset: now + windowMs }); return; }
  if (++b.n > limit) throw new HttpError(429, "rate_limited", "Too many requests. Please slow down.");
}
export function resetRateLimits() { buckets.clear(); }

export const clientIp = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";

export type Api = { req: Request; ctx: Ctx; db: DB; params: Record<string, string>; url: URL; ip: string };
export type PublicApi = Omit<Api, "ctx"> & { ctx: Ctx | null };

type Opts = { perm?: Permission | Permission[]; rate?: [number, number] };

function sameOrigin(req: Request) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return true;
  const origin = req.headers.get("origin");
  if (!origin) return true; // non-browser clients (API tokens, tests) carry no Origin
  const host = req.headers.get("host");
  try { return new URL(origin).host === host; } catch { return false; }
}

function toResponse(e: unknown) {
  if (e instanceof HttpError) return NextResponse.json({ error: { code: e.code, message: e.message, details: e.details } }, { status: e.status });
  if (e instanceof ZodError) return NextResponse.json({ error: { code: "validation_error", message: "Invalid input", details: e.flatten() } }, { status: 400 });
  console.error("[api] unhandled", e);
  return NextResponse.json({ error: { code: "internal_error", message: "Something went wrong. Please try again." } }, { status: 500 });
}

type RouteCtx = { params: Promise<Record<string, string>> };

/** Authenticated route. Enforces session, permission, same-origin and rate limit before the handler runs. */
export function api(opts: Opts, handler: (a: Api) => Promise<unknown>) {
  return async (req: Request, rc: RouteCtx) => {
    try {
      if (!sameOrigin(req)) throw new HttpError(403, "csrf", "Cross-origin request blocked");
      const ip = clientIp(req);
      const [limit, win] = opts.rate ?? [300, 60_000];
      rateLimit(`${ip}:${req.method}:${new URL(req.url).pathname.replace(/[0-9a-f-]{36}/g, ":id")}`, limit, win);
      const ctx = await authFromToken(tokenFromCookieHeader(req.headers.get("cookie")));
      if (!ctx) throw new HttpError(401, "unauthenticated", "Please sign in");
      for (const p of ([] as Permission[]).concat(opts.perm ?? [])) if (!ctx.can(p)) throw forbidden();
      const db = await getDb();
      const out = await handler({ req, ctx, db, params: (await rc.params) ?? {}, url: new URL(req.url), ip });
      if (out instanceof Response) return out;
      return NextResponse.json(out === undefined ? { data: { ok: true } } : out);
    } catch (e) { return toResponse(e); }
  };
}

/** Unauthenticated route (login, register...). Always rate limited. */
export function publicApi(opts: { rate?: [number, number] }, handler: (a: PublicApi) => Promise<unknown>) {
  return async (req: Request, rc: RouteCtx) => {
    try {
      if (!sameOrigin(req)) throw new HttpError(403, "csrf", "Cross-origin request blocked");
      const ip = clientIp(req);
      const [limit, win] = opts.rate ?? [30, 60_000];
      rateLimit(`${ip}:${new URL(req.url).pathname}`, limit, win);
      const ctx = await authFromToken(tokenFromCookieHeader(req.headers.get("cookie")));
      const db = await getDb();
      const out = await handler({ req, ctx, db, params: (await rc.params) ?? {}, url: new URL(req.url), ip });
      if (out instanceof Response) return out;
      return NextResponse.json(out === undefined ? { data: { ok: true } } : out);
    } catch (e) { return toResponse(e); }
  };
}

export async function body<S extends ZodTypeAny>(req: Request, schema: S): Promise<z.infer<S>> {
  let json: unknown;
  try { json = await req.json(); } catch { throw badRequest("Request body must be valid JSON"); }
  return schema.parse(json);
}

export function query(url: URL) {
  const p = url.searchParams;
  const limit = Math.min(Math.max(parseInt(p.get("limit") || "25", 10) || 25, 1), 200);
  const offset = Math.max(parseInt(p.get("offset") || "0", 10) || 0, 0);
  return { p, limit, offset, q: (p.get("q") || "").trim(), sort: p.get("sort") || "", dir: p.get("dir") === "asc" ? "asc" as const : "desc" as const };
}
