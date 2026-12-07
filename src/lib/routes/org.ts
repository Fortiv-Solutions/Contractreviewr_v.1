import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { route } from "../router";
import { body, HttpError, forbidden, notFound, query } from "../http";
import { schema } from "../db";
import { audit } from "../audit";
import { isRole, PERMISSIONS, ROLE_PERMISSIONS, ROLES, type Role } from "../auth/permissions";
import { createInvitation, INDUSTRY_LABEL } from "../services/auth";
import { encryptSecret } from "../env";
import { providerStatus } from "../ai/provider";
import { queueStats } from "../jobs/queue";
import { DEFAULT_CHECKLISTS } from "../services/agreement";

const industry = z.enum(["real_estate", "legal", "finance"]);

route.get("/org", { perm: "team:read" }, async ({ ctx, db }) => {
  const [org] = await db.select().from(schema.organizations).where(eq(schema.organizations.id, ctx.orgId));
  const workspaces = await db.select().from(schema.workspaces).where(eq(schema.workspaces.orgId, ctx.orgId));
  const settings = { ...(org.settings as Record<string, unknown>) }; delete settings.aiKeys;
  return { data: { ...org, settings, workspaces, checklists: (org.settings as { checklists?: unknown }).checklists ?? DEFAULT_CHECKLISTS, ai: await providerStatus(ctx.orgId) } };
});
route.patch("/org", { perm: "settings:manage" }, async ({ req, ctx, db }) => {
  const b = await body(req, z.object({ name: z.string().min(2).max(120).optional(), retentionDays: z.number().int().min(30).max(3650).nullable().optional(), checklists: z.record(z.string(), z.array(z.object({ key: z.string(), label: z.string(), anyOf: z.array(z.string()), required: z.boolean(), verify: z.boolean().optional() }))).optional() }));
  const [org] = await db.select().from(schema.organizations).where(eq(schema.organizations.id, ctx.orgId));
  const settings = { ...(org.settings as Record<string, unknown>), ...(b.checklists ? { checklists: b.checklists } : {}) };
  await db.update(schema.organizations).set({ name: b.name ?? org.name, retentionDays: b.retentionDays === undefined ? org.retentionDays : b.retentionDays, settings }).where(eq(schema.organizations.id, ctx.orgId));
  await audit(ctx, "organization.updated", "organization", ctx.orgId, { fields: Object.keys(b) });
  return { data: { ok: true } };
});
route.post("/org/workspaces", { perm: "settings:manage" }, async ({ req, ctx, db }) => {
  const b = await body(req, z.object({ industry, name: z.string().min(2).max(100).optional() }));
  const [w] = await db.insert(schema.workspaces).values({ orgId: ctx.orgId, industry: b.industry, name: b.name ?? `${INDUSTRY_LABEL[b.industry]} Workspace` }).returning();
  await audit(ctx, "workspace.created", "workspace", w.id);
  return { data: w };
});

/* ---- members / invitations / permissions */
route.get("/org/members", { perm: "team:read" }, async ({ ctx, db }) => {
  const rows = await db.select({ userId: schema.users.id, name: schema.users.name, email: schema.users.email, role: schema.memberships.role, joined: schema.memberships.createdAt, mfa: schema.users.mfaEnabled })
    .from(schema.memberships).innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId)).where(eq(schema.memberships.orgId, ctx.orgId)).orderBy(schema.memberships.createdAt);
  return { data: rows, roles: ROLES };
});
route.patch("/org/members/:userId", { perm: "team:manage" }, async ({ req, ctx, db, params }) => {
  const { role } = await body(req, z.object({ role: z.string() }));
  if (!isRole(role) || role === "super_admin") throw new HttpError(400, "bad_role", "Invalid role");
  if (role === "owner" && ctx.role !== "owner" && !ctx.isSuperAdmin) throw forbidden("Only an owner can grant the owner role");
  const [m] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), eq(schema.memberships.userId, params.userId)));
  if (!m) throw notFound("Member");
  if (m.role === "owner" && role !== "owner") { const owners = await db.select().from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), eq(schema.memberships.role, "owner"))); if (owners.length <= 1) throw new HttpError(400, "last_owner", "An organization must keep at least one owner"); if (ctx.role !== "owner" && !ctx.isSuperAdmin) throw forbidden(); }
  await db.update(schema.memberships).set({ role: role as Role }).where(eq(schema.memberships.id, m.id));
  await audit(ctx, "member.role_changed", "user", params.userId, { from: m.role, to: role });
  return { data: { ok: true } };
});
route.delete("/org/members/:userId", { perm: "team:manage" }, async ({ ctx, db, params }) => {
  const [m] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), eq(schema.memberships.userId, params.userId)));
  if (!m) throw notFound("Member");
  if (m.role === "owner") { const owners = await db.select().from(schema.memberships).where(and(eq(schema.memberships.orgId, ctx.orgId), eq(schema.memberships.role, "owner"))); if (owners.length <= 1) throw new HttpError(400, "last_owner", "An organization must keep at least one owner"); }
  await db.delete(schema.memberships).where(eq(schema.memberships.id, m.id));
  await db.delete(schema.sessions).where(and(eq(schema.sessions.userId, params.userId), eq(schema.sessions.orgId, ctx.orgId)));
  await audit(ctx, "member.removed", "user", params.userId);
  return { data: { ok: true } };
});
route.get("/org/invitations", { perm: "team:manage" }, async ({ ctx, db }) => ({ data: await db.select({ id: schema.invitations.id, email: schema.invitations.email, role: schema.invitations.role, status: schema.invitations.status, expiresAt: schema.invitations.expiresAt, createdAt: schema.invitations.createdAt }).from(schema.invitations).where(eq(schema.invitations.orgId, ctx.orgId)).orderBy(desc(schema.invitations.createdAt)) }));
route.post("/org/invitations", { perm: "team:manage" }, async ({ req, ctx }) => {
  const b = await body(req, z.object({ email: z.string().email(), role: z.string() }));
  if (!isRole(b.role) || b.role === "super_admin" || (b.role === "owner" && ctx.role !== "owner")) throw new HttpError(400, "bad_role", "Invalid role");
  const token = await createInvitation(ctx.orgId, b.email, b.role, ctx.userId);
  await audit(ctx, "invitation.created", "invitation", null, { email: b.email, role: b.role });
  // No email provider is bundled; the inviter shares this link. Wire your mail integration to send it automatically.
  return { data: { inviteUrl: `/accept-invite?token=${token}`, token, note: "Email delivery is not configured. Share this link with the invitee." } };
});
route.delete("/org/invitations/:id", { perm: "team:manage" }, async ({ ctx, db, params }) => {
  await db.update(schema.invitations).set({ status: "revoked" }).where(and(eq(schema.invitations.id, params.id), eq(schema.invitations.orgId, ctx.orgId)));
  await audit(ctx, "invitation.revoked", "invitation", params.id); return { data: { ok: true } };
});
route.get("/org/permissions", { perm: "team:read" }, async ({ ctx, db }) => {
  const overrides = await db.select().from(schema.permissionOverrides).where(eq(schema.permissionOverrides.orgId, ctx.orgId));
  return { data: { permissions: PERMISSIONS, defaults: ROLE_PERMISSIONS, overrides, roles: ROLES } };
});
route.put("/org/permissions", { perm: "settings:manage" }, async ({ req, ctx, db }) => {
  const b = await body(req, z.object({ role: z.string(), permission: z.string(), granted: z.boolean().nullable() }));
  if (!isRole(b.role) || ["owner", "super_admin"].includes(b.role)) throw new HttpError(400, "bad_role", "That role's permissions cannot be changed");
  if (!(PERMISSIONS as readonly string[]).includes(b.permission)) throw new HttpError(400, "bad_permission", "Unknown permission");
  await db.delete(schema.permissionOverrides).where(and(eq(schema.permissionOverrides.orgId, ctx.orgId), eq(schema.permissionOverrides.role, b.role as Role), eq(schema.permissionOverrides.permission, b.permission)));
  if (b.granted !== null) await db.insert(schema.permissionOverrides).values({ orgId: ctx.orgId, role: b.role as Role, permission: b.permission, granted: b.granted });
  await audit(ctx, "permissions.changed", "role", b.role, b); return { data: { ok: true } };
});

/* ---- audit, usage, AI settings */
route.get("/org/audit", { perm: "audit:read" }, async ({ ctx, db, url }) => {
  const { p, limit, offset, q } = query(url);
  const conds = [eq(schema.auditLogs.orgId, ctx.orgId)];
  if (p.get("action")) conds.push(sql`${schema.auditLogs.action} LIKE ${p.get("action") + "%"}`);
  if (p.get("entityType")) conds.push(eq(schema.auditLogs.entityType, p.get("entityType")!));
  if (p.get("entityId")) conds.push(eq(schema.auditLogs.entityId, p.get("entityId")!));
  if (p.get("from")) conds.push(sql`${schema.auditLogs.createdAt} >= ${p.get("from")}`);
  if (p.get("to")) conds.push(sql`${schema.auditLogs.createdAt} < ${p.get("to")}::date + 1`);
  if (q) conds.push(sql`(${schema.auditLogs.action} ILIKE ${"%" + q + "%"} OR ${schema.auditLogs.actorLabel} ILIKE ${"%" + q + "%"})`);
  const rows = await db.select().from(schema.auditLogs).where(and(...conds)).orderBy(desc(schema.auditLogs.createdAt)).limit(limit).offset(offset);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.auditLogs).where(and(...conds));
  return { data: rows, page: { total: n, limit, offset } };
});
route.get("/org/usage", { perm: "settings:manage" }, async ({ ctx, db }) => {
  const ai = await db.select({ provider: schema.aiUsage.provider, task: schema.aiUsage.task, calls: sql<number>`count(*)::int`, inTok: sql<number>`coalesce(sum(input_tokens),0)::int`, outTok: sql<number>`coalesce(sum(output_tokens),0)::int`, cost: sql<string>`coalesce(sum(cost_usd),0)::text`, failures: sql<number>`count(*) filter (where ok = false)::int`, avgMs: sql<number>`coalesce(avg(latency_ms),0)::int` }).from(schema.aiUsage).where(eq(schema.aiUsage.orgId, ctx.orgId)).groupBy(schema.aiUsage.provider, schema.aiUsage.task);
  const [docs] = await db.select({ n: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(size_bytes),0)::float` }).from(schema.documents).where(eq(schema.documents.orgId, ctx.orgId));
  return { data: { ai, documents: docs, jobs: await queueStats(ctx.orgId), costNote: "Cost is an estimate from public list prices; verify with your provider invoice." } };
});
route.get("/org/ai", { perm: "ai:use" }, async ({ ctx }) => ({ data: await providerStatus(ctx.orgId) }));
route.put("/org/ai-keys", { perm: "settings:manage" }, async ({ req, ctx, db }) => {
  const b = await body(req, z.object({ provider: z.enum(["anthropic", "openai", "gemini"]), key: z.string().max(400).nullable() }));
  const [org] = await db.select().from(schema.organizations).where(eq(schema.organizations.id, ctx.orgId));
  const s = org.settings as { aiKeys?: Record<string, string> }; const keys = { ...(s.aiKeys ?? {}) };
  if (b.key) keys[b.provider] = encryptSecret(b.key.trim()); else delete keys[b.provider];
  await db.update(schema.organizations).set({ settings: { ...s, aiKeys: keys } }).where(eq(schema.organizations.id, ctx.orgId));
  await audit(ctx, "settings.ai_key_changed", "organization", ctx.orgId, { provider: b.provider, set: !!b.key }); // never log the key
  return { data: await providerStatus(ctx.orgId) };
});
route.get("/org/review-policies", { perm: "documents:read" }, async ({ ctx, db }) => ({ data: await db.select().from(schema.reviewPolicies).where(eq(schema.reviewPolicies.orgId, ctx.orgId)) }));
route.put("/org/review-policies/:id", { perm: "settings:manage" }, async ({ req, ctx, db, params }) => {
  const b = await body(req, z.object({ requiredClauses: z.record(z.string(), z.array(z.string())).optional(), disabledRules: z.array(z.string()).optional(), levelOverrides: z.record(z.string(), z.enum(["critical", "high", "medium", "low", "info"])).optional(), thresholds: z.record(z.string(), z.number()).optional() }));
  const [p] = await db.select().from(schema.reviewPolicies).where(and(eq(schema.reviewPolicies.id, params.id), eq(schema.reviewPolicies.orgId, ctx.orgId)));
  if (!p) throw notFound("Policy");
  const rules = { ...(p.rules as Record<string, unknown>), ...b, thresholds: { ...((p.rules as { thresholds?: object }).thresholds ?? {}), ...(b.thresholds ?? {}) } };
  await db.update(schema.reviewPolicies).set({ rules }).where(eq(schema.reviewPolicies.id, p.id));
  await audit(ctx, "policy.updated", "review_policy", p.id, { fields: Object.keys(b) }); return { data: { ok: true } };
});
