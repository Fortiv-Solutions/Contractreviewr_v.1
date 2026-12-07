import { NextResponse, type NextRequest } from "next/server";

// UX gate only: sends visitors without a session cookie to the login page. Authorization is enforced by the API.
const PUBLIC = ["/login", "/register", "/forgot", "/reset", "/accept-invite"];
export function middleware(req: NextRequest) {
  const p = req.nextUrl.pathname;
  if (p.startsWith("/api") || p.startsWith("/_next") || p === "/favicon.ico") return NextResponse.next();
  const has = req.cookies.has("fortiv_session");
  if (!has && !PUBLIC.some((x) => p.startsWith(x))) return NextResponse.redirect(new URL("/login", req.url));
  if (has && (p === "/login" || p === "/register")) return NextResponse.redirect(new URL("/", req.url));
  return NextResponse.next();
}
export const config = { matcher: ["/((?!_next/static|_next/image|.*\\.png$).*)"] };
