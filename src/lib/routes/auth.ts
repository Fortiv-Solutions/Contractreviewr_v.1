import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { NextResponse } from "next/server";
import { pub, route } from "../router";
import { body, HttpError, forbidden } from "../http";
import { getDb, schema } from "../db";
import { acceptInvitation, createOrganization, defaultContext, orgSchema, registerSchema, registerUser, verifyLogin } from "../services/auth";
import { createSession, destroySession, sessionCookie, sessionUser, SESSION_COOKIE, tokenFromCookieHeader } from "../auth/session";
import { audit } from "../audit";
import { hashPassword, passwordProblems } from "../auth/password";
import { env, randomToken, sha256 } from "../env";
import { newSecret, otpauthUrl, verifyTotp } from "../auth/totp";

const withCookie = (data: unknown, token: string | null, clear = false) => { const r = NextResponse.json({ data }); r.headers.append("set-cookie", sessionCookie(token ?? "", clear)); return r; };
const tokenOf = (req: Request) => tokenFromCookieHeader(req.headers.get("cookie"));
async function needUser(req: Request) { const u = await sessionUser(tokenOf(req)); if (!u) throw new HttpError(401, "unauthenticated", "Please sign in"); return u; }

pub.post("/auth/register", { rate: [10, 60_000] }, async ({ req, ip }) => {
  const input = await body(req, registerSchema);
  const user = await registerUser(input);
  const token = await createSession(user.id, null, null, req.headers.get("user-agent") ?? undefined);
  await audit({ orgId: null, userId: user.id, name: user.name }, "auth.login", "user", user.id, {}, ip);
  return withCookie({ user: { id: user.id, name: user.name, email: user.email }, needsOnboarding: true }, token);
});

pub.post("/auth/login", { rate: [15, 60_000] }, async ({ req, ip }) => {
  const input = await body(req, z.object({ email: z.string().email(), password: z.string().min(1).max(200), code: z.string().optional() }));
  const u = await verifyLogin(input.email, input.password);
  if (u.mfaEnabled) {
    if (!input.code) throw new HttpError(401, "mfa_required", "Enter the 6-digit code from your authenticator app");
    if (!u.mfaSecret || !verifyTotp(u.mfaSecret, input.code)) throw new HttpError(401, "mfa_invalid", "That code is not valid");
  }
  const dc = await defaultContext(u.id);
  const token = await createSession(u.id, dc.orgId, dc.workspaceId, req.headers.get("user-agent") ?? undefined);
  await audit({ orgId: dc.orgId, userId: u.id, name: u.name }, "auth.login", "user", u.id, {}, ip);
  return withCookie({ user: { id: u.id, name: u.name, email: u.email }, needsOnboarding: !dc.orgId }, token);
});

pub.post("/auth/logout", { rate: [60, 60_000] }, async ({ req, ctx }) => {
  await destroySession(tokenOf(req));
  if (ctx) await audit(ctx, "auth.logout", "user", ctx.userId);
  return withCookie({ ok: true }, null, true);
});

pub.get("/auth/me", { rate: [300, 60_000] }, async ({ req, ctx }) => {
  const u = await sessionUser(tokenOf(req));
  if (!u) throw new HttpError(401, "unauthenticated", "Please sign in");
  const db = await getDb();
  const orgs = await db.select({ id: schema.organizations.id, name: schema.organizations.name, industry: schema.organizations.industry, isDemo: schema.organizations.isDemo, role: schema.memberships.role })
    .from(schema.memberships).innerJoin(schema.organizations, eq(schema.organizations.id, schema.memberships.orgId)).where(eq(schema.memberships.userId, u.userId));
  const workspaces = ctx ? await db.select().from(schema.workspaces).where(eq(schema.workspaces.orgId, ctx.orgId)) : [];
  const { PERMISSIONS } = await import("../auth/permissions");
  return { data: { user: { id: u.userId, name: u.name, email: u.email, mfaEnabled: u.mfaEnabled }, orgs, needsOnboarding: !ctx,
    current: ctx ? { orgId: ctx.orgId, orgName: ctx.orgName, industry: ctx.orgIndustry, role: ctx.role, workspaceId: ctx.workspaceId, isDemo: ctx.isDemoOrg, permissions: PERMISSIONS.filter((p) => ctx.can(p)) } : null, workspaces } };
});

route.post("/auth/switch-org", {}, async ({ req, ctx, db }) => {
  const { orgId } = await body(req, z.object({ orgId: z.string().uuid() }));
  const [m] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.userId, ctx.userId), eq(schema.memberships.orgId, orgId)));
  if (!m) throw forbidden("You are not a member of that organization");
  const [w] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.orgId, orgId)).limit(1);
  await db.update(schema.sessions).set({ orgId, workspaceId: w?.id ?? null }).where(eq(schema.sessions.id, ctx.sessionId));
  await audit({ orgId, userId: ctx.userId, name: ctx.name }, "auth.switch_org", "organization", orgId);
  return { data: { orgId } };
});

route.post("/auth/switch-workspace", {}, async ({ req, ctx, db }) => {
  const { workspaceId } = await body(req, z.object({ workspaceId: z.string().uuid() }));
  const [w] = await db.select().from(schema.workspaces).where(and(eq(schema.workspaces.id, workspaceId), eq(schema.workspaces.orgId, ctx.orgId)));
  if (!w) throw new HttpError(404, "not_found", "Workspace not found");
  await db.update(schema.sessions).set({ workspaceId }).where(eq(schema.sessions.id, ctx.sessionId));
  return { data: { workspaceId, industry: w.industry } };
});

/* onboarding: the user has an account but no organization yet */
pub.post("/onboarding/organization", { rate: [10, 60_000] }, async ({ req }) => {
  const u = await needUser(req);
  const input = await body(req, orgSchema);
  const { org, workspaces } = await createOrganization(u.userId, input);
  const db = await getDb();
  await db.update(schema.sessions).set({ orgId: org.id, workspaceId: workspaces[0].id }).where(eq(schema.sessions.id, u.sid));
  await audit({ orgId: org.id, userId: u.userId, name: u.name }, "organization.created", "organization", org.id, { industry: org.industry });
  return { data: { org, workspaces } };
});

pub.post("/auth/invitations/accept", { rate: [10, 60_000] }, async ({ req }) => {
  const u = await needUser(req);
  const { token } = await body(req, z.object({ token: z.string().min(10).max(200) }));
  const inv = await acceptInvitation(token, u.userId, u.email);
  const db = await getDb();
  const [w] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.orgId, inv.orgId)).limit(1);
  await db.update(schema.sessions).set({ orgId: inv.orgId, workspaceId: w?.id ?? null }).where(eq(schema.sessions.id, u.sid));
  await audit({ orgId: inv.orgId, userId: u.userId, name: u.name }, "invitation.accepted", "invitation", inv.id);
  return { data: { orgId: inv.orgId, role: inv.role } };
});

/* password reset. No email provider is bundled: in production the link must be delivered by your mail integration. */
pub.post("/auth/password-reset/request", { rate: [5, 60_000] }, async ({ req }) => {
  const { email } = await body(req, z.object({ email: z.string().email() }));
  const db = await getDb();
  const [u] = await db.select().from(schema.users).where(eq(schema.users.email, email.toLowerCase()));
  let devToken: string | undefined;
  if (u) {
    const token = randomToken(32);
    await db.insert(schema.passwordResets).values({ userId: u.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 30 * 60_000) });
    await audit({ orgId: null, userId: u.id, name: u.name }, "auth.password_reset_requested", "user", u.id);
    if (!env.isProd) devToken = token;
  }
  // identical response whether or not the account exists
  return { data: { ok: true, message: "If that email has an account, a reset link has been issued.", ...(devToken ? { devToken, devNote: "Shown only outside production because no email provider is configured." } : {}) } };
});
pub.post("/auth/password-reset/confirm", { rate: [10, 60_000] }, async ({ req }) => {
  const { token, password } = await body(req, z.object({ token: z.string().min(10), password: z.string().min(1).max(200) }));
  const p = passwordProblems(password); if (p.length) throw new HttpError(400, "weak_password", `Password needs ${p.join(", ")}`);
  const db = await getDb();
  const [r] = await db.select().from(schema.passwordResets).where(and(eq(schema.passwordResets.tokenHash, sha256(token)), gt(schema.passwordResets.expiresAt, new Date())));
  if (!r || r.usedAt) throw new HttpError(400, "invalid_token", "This reset link is invalid or has expired");
  await db.update(schema.users).set({ passwordHash: hashPassword(password), failedLogins: 0, lockedUntil: null }).where(eq(schema.users.id, r.userId));
  await db.update(schema.passwordResets).set({ usedAt: new Date() }).where(eq(schema.passwordResets.id, r.id));
  await db.delete(schema.sessions).where(eq(schema.sessions.userId, r.userId)); // revoke every session
  await audit({ orgId: null, userId: r.userId }, "auth.password_reset", "user", r.userId);
  return { data: { ok: true } };
});

/* MFA (TOTP) */
route.post("/auth/mfa/setup", {}, async ({ ctx, db }) => {
  const secret = newSecret();
  await db.update(schema.users).set({ mfaSecret: secret, mfaEnabled: false }).where(eq(schema.users.id, ctx.userId));
  return { data: { secret, otpauthUrl: otpauthUrl(ctx.email, secret) } };
});
route.post("/auth/mfa/enable", {}, async ({ req, ctx, db }) => {
  const { code } = await body(req, z.object({ code: z.string() }));
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, ctx.userId));
  if (!u.mfaSecret || !verifyTotp(u.mfaSecret, code)) throw new HttpError(400, "mfa_invalid", "That code is not valid");
  await db.update(schema.users).set({ mfaEnabled: true }).where(eq(schema.users.id, ctx.userId));
  await audit(ctx, "auth.mfa_enabled", "user", ctx.userId);
  return { data: { mfaEnabled: true } };
});
route.post("/auth/mfa/disable", {}, async ({ req, ctx, db }) => {
  const { code } = await body(req, z.object({ code: z.string() }));
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, ctx.userId));
  if (!u.mfaSecret || !verifyTotp(u.mfaSecret, code)) throw new HttpError(400, "mfa_invalid", "That code is not valid");
  await db.update(schema.users).set({ mfaEnabled: false, mfaSecret: null }).where(eq(schema.users.id, ctx.userId));
  await audit(ctx, "auth.mfa_disabled", "user", ctx.userId);
  return { data: { mfaEnabled: false } };
});
export { SESSION_COOKIE };
