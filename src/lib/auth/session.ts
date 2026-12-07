import { and, eq, gt } from "drizzle-orm";
import { getDb, schema } from "../db";
import { randomToken, sha256, env } from "../env";
import { can, type Override, type Permission, type Role } from "./permissions";

export const SESSION_COOKIE = "fortiv_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

export type Ctx = {
  userId: string; email: string; name: string; orgId: string; orgName: string; orgIndustry: string; role: Role;
  workspaceId: string | null; isSuperAdmin: boolean; isDemoOrg: boolean; sessionId: string; overrides: Override[];
  can: (p: Permission) => boolean;
};

export async function createSession(userId: string, orgId: string | null, workspaceId: string | null, userAgent?: string) {
  const db = await getDb();
  const token = randomToken(32);
  await db.insert(schema.sessions).values({
    tokenHash: sha256(token), userId, orgId, workspaceId, userAgent: userAgent?.slice(0, 200),
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  });
  return token;
}

export function sessionCookie(token: string, clear = false) {
  const parts = [`${SESSION_COOKIE}=${clear ? "" : token}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${clear ? 0 : SESSION_TTL_MS / 1000}`];
  if (env.isProd) parts.push("Secure");
  return parts.join("; ");
}

export function tokenFromCookieHeader(header: string | null | undefined): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === SESSION_COOKIE) return v.join("=") || null;
  }
  return null;
}

export async function authFromToken(token: string | null | undefined): Promise<Ctx | null> {
  if (!token) return null;
  const db = await getDb();
  const [row] = await db.select({
    sid: schema.sessions.id, userId: schema.sessions.userId, orgId: schema.sessions.orgId, workspaceId: schema.sessions.workspaceId,
    email: schema.users.email, name: schema.users.name, isSuperAdmin: schema.users.isSuperAdmin,
  }).from(schema.sessions).innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.tokenHash, sha256(token)), gt(schema.sessions.expiresAt, new Date()))).limit(1);
  if (!row || !row.orgId) return null;
  const [m] = await db.select({ role: schema.memberships.role, orgName: schema.organizations.name, industry: schema.organizations.industry, isDemo: schema.organizations.isDemo })
    .from(schema.memberships).innerJoin(schema.organizations, eq(schema.organizations.id, schema.memberships.orgId))
    .where(and(eq(schema.memberships.userId, row.userId), eq(schema.memberships.orgId, row.orgId))).limit(1);
  if (!m) return null; // membership revoked -> session is dead
  const overrides = await db.select({ role: schema.permissionOverrides.role, permission: schema.permissionOverrides.permission, granted: schema.permissionOverrides.granted })
    .from(schema.permissionOverrides).where(eq(schema.permissionOverrides.orgId, row.orgId));
  const role = (row.isSuperAdmin ? "super_admin" : m.role) as Role;
  return {
    userId: row.userId, email: row.email, name: row.name, orgId: row.orgId, orgName: m.orgName, orgIndustry: m.industry, role,
    workspaceId: row.workspaceId, isSuperAdmin: row.isSuperAdmin, isDemoOrg: m.isDemo, sessionId: row.sid, overrides,
    can: (p: Permission) => can(role, p, overrides),
  };
}

/** Session identity without requiring an organization (used for onboarding and org switching). */
export async function sessionUser(token: string | null | undefined) {
  if (!token) return null;
  const db = await getDb();
  const [row] = await db.select({ sid: schema.sessions.id, userId: schema.sessions.userId, orgId: schema.sessions.orgId, workspaceId: schema.sessions.workspaceId, email: schema.users.email, name: schema.users.name, mfaEnabled: schema.users.mfaEnabled, isSuperAdmin: schema.users.isSuperAdmin })
    .from(schema.sessions).innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId)).where(and(eq(schema.sessions.tokenHash, sha256(token)), gt(schema.sessions.expiresAt, new Date()))).limit(1);
  return row ?? null;
}

export async function destroySession(token: string | null) {
  if (!token) return;
  const db = await getDb();
  await db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, sha256(token)));
}

/** For server components / layouts. */
export async function currentAuth(): Promise<Ctx | null> {
  const { cookies } = await import("next/headers");
  const jar = await cookies();
  return authFromToken(jar.get(SESSION_COOKIE)?.value);
}
