import { NextResponse } from "next/server";
import { api, publicApi, type Api, type PublicApi } from "./http";
import type { Permission } from "./auth/permissions";

type M = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Entry = { method: M; parts: string[]; run: (req: Request, params: Record<string, string>) => Promise<Response> };
const table: Entry[] = [];
let sorted = false;

type Opts = { perm?: Permission | Permission[]; rate?: [number, number] };
const split = (p: string) => p.split("/").filter(Boolean);

function add(method: M, path: string, wrap: (req: Request, params: Record<string, string>) => Promise<Response>) { table.push({ method, parts: split(path), run: wrap }); sorted = false; }

function authed(method: M) {
  return (path: string, opts: Opts, h: (a: Api) => Promise<unknown>) => {
    const fn = api(opts, h);
    add(method, path, (req, params) => fn(req, { params: Promise.resolve(params) }) as Promise<Response>);
  };
}
function open(method: M) {
  return (path: string, opts: { rate?: [number, number] }, h: (a: PublicApi) => Promise<unknown>) => {
    const fn = publicApi(opts, h);
    add(method, path, (req, params) => fn(req, { params: Promise.resolve(params) }) as Promise<Response>);
  };
}
export const route = { get: authed("GET"), post: authed("POST"), put: authed("PUT"), patch: authed("PATCH"), delete: authed("DELETE") };
export const pub = { get: open("GET"), post: open("POST") };

export async function dispatch(req: Request, segments: string[]): Promise<Response> {
  await import("./routes");
  if (!sorted) { table.sort((a, b) => b.parts.filter((p) => !p.startsWith(":")).length - a.parts.filter((p) => !p.startsWith(":")).length); sorted = true; }
  let pathMatched = false;
  for (const e of table) {
    if (e.parts.length !== segments.length) continue;
    const params: Record<string, string> = {}; let ok = true;
    for (let i = 0; i < e.parts.length; i++) { if (e.parts[i].startsWith(":")) params[e.parts[i].slice(1)] = decodeURIComponent(segments[i]); else if (e.parts[i] !== segments[i]) { ok = false; break; } }
    if (!ok) continue;
    pathMatched = true;
    if (e.method === req.method) return e.run(req, params);
  }
  return NextResponse.json({ error: { code: pathMatched ? "method_not_allowed" : "not_found", message: pathMatched ? "Method not allowed" : "Endpoint not found" } }, { status: pathMatched ? 405 : 404 });
}

export function listRoutes() { return table.map((e) => `${e.method} /${e.parts.join("/")}`).sort(); }
