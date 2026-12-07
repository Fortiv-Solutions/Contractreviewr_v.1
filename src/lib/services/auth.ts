import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db";
import { hashPassword, passwordProblems, verifyPassword } from "../auth/password";
import { HttpError } from "../http";
import { audit } from "../audit";
import { randomToken, sha256 } from "../env";
import { DEFAULT_POLICIES } from "../contracts/policies";

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(100), email: z.string().trim().toLowerCase().email().max(200), password: z.string().min(1).max(200),
});
export const orgSchema = z.object({
  name: z.string().trim().min(2).max(120), industry: z.enum(["real_estate", "legal", "finance"]),
  extraIndustries: z.array(z.enum(["real_estate", "legal", "finance"])).optional(),
});
export const INDUSTRY_LABEL = { real_estate: "Real Estate", legal: "Legal", finance: "Banking & Finance" } as const;

export async function registerUser(input: z.infer<typeof registerSchema>) {
  const db = await getDb();
  const problems = passwordProblems(input.password);
  if (problems.length) throw new HttpError(400, "weak_password", `Password needs ${problems.join(", ")}`);
  const [existing] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, input.email)).limit(1);
  if (existing) throw new HttpError(409, "email_taken", "An account with this email already exists");
  const [user] = await db.insert(schema.users).values({ name: input.name, email: input.email, passwordHash: hashPassword(input.password) }).returning();
  await audit({ orgId: null, userId: user.id, name: user.name }, "user.registered", "user", user.id);
  return user;
}

const MAX_FAILS = 5;
export async function verifyLogin(email: string, password: string) {
  const db = await getDb();
  const [u] = await db.select().from(schema.users).where(eq(schema.users.email, email.trim().toLowerCase())).limit(1);
  // run a hash even when the user is missing to keep timing uniform
  const fake = "scrypt$16384$AAAAAAAAAAAAAAAAAAAAAA==$" + Buffer.alloc(64).toString("base64");
  if (!u) { verifyPassword(password, fake); throw new HttpError(401, "invalid_credentials", "Incorrect email or password"); }
  if (u.lockedUntil && u.lockedUntil > new Date()) throw new HttpError(423, "locked", "Account temporarily locked after repeated failures. Try again in 15 minutes.");
  if (!verifyPassword(password, u.passwordHash)) {
    const fails = u.failedLogins + 1;
    await db.update(schema.users).set({ failedLogins: fails, lockedUntil: fails >= MAX_FAILS ? new Date(Date.now() + 15 * 60_000) : null }).where(eq(schema.users.id, u.id));
    await audit({ orgId: null, userId: u.id, name: u.name }, "auth.login_failed", "user", u.id, { fails });
    throw new HttpError(401, "invalid_credentials", "Incorrect email or password");
  }
  await db.update(schema.users).set({ failedLogins: 0, lockedUntil: null }).where(eq(schema.users.id, u.id));
  return u;
}

/** First org membership (and its first workspace) for a user: used to pick the initial session context. */
export async function defaultContext(userId: string) {
  const db = await getDb();
  const [m] = await db.select({ orgId: schema.memberships.orgId }).from(schema.memberships).where(eq(schema.memberships.userId, userId)).orderBy(schema.memberships.createdAt).limit(1);
  if (!m) return { orgId: null as string | null, workspaceId: null as string | null };
  const [w] = await db.select({ id: schema.workspaces.id }).from(schema.workspaces).where(eq(schema.workspaces.orgId, m.orgId)).orderBy(schema.workspaces.createdAt).limit(1);
  return { orgId: m.orgId, workspaceId: w?.id ?? null };
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "org";

export async function createOrganization(userId: string, input: z.infer<typeof orgSchema>, opts: { isDemo?: boolean } = {}) {
  const db = await getDb();
  let slug = slugify(input.name);
  const [clash] = await db.select({ id: schema.organizations.id }).from(schema.organizations).where(eq(schema.organizations.slug, slug)).limit(1);
  if (clash) slug = `${slug}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
  const industries = Array.from(new Set([input.industry, ...(input.extraIndustries ?? [])]));
  return db.transaction(async (tx) => {
    const [org] = await tx.insert(schema.organizations).values({ name: input.name, slug, industry: input.industry, isDemo: !!opts.isDemo }).returning();
    await tx.insert(schema.memberships).values({ orgId: org.id, userId, role: "owner" });
    const wss = await tx.insert(schema.workspaces).values(industries.map((i) => ({ orgId: org.id, industry: i, name: `${INDUSTRY_LABEL[i]} Workspace`, isDemo: !!opts.isDemo }))).returning();
    await tx.insert(schema.reviewPolicies).values(DEFAULT_POLICIES.map((p) => ({ orgId: org.id, industry: p.industry, name: p.name, rules: p.rules as Record<string, unknown>, isDefault: true })));
    await tx.insert(schema.knowledgeCollections).values(industries.flatMap((i) => defaultCollections(i).map((c) => ({ orgId: org.id, industry: i, name: c.name, description: c.description }))));
    return { org, workspaces: wss };
  });
}

function defaultCollections(i: "real_estate" | "legal" | "finance") {
  if (i === "legal") return [{ name: "Contract Templates", description: "Approved templates and fallback positions" }, { name: "Legal Policies", description: "Internal legal playbooks and policies" }];
  if (i === "finance") return [{ name: "Credit Policies", description: "Lending criteria, covenants and credit policy" }, { name: "Finance SOPs", description: "Standard operating procedures" }];
  return [{ name: "Transaction Playbooks", description: "Due-diligence checklists and transaction SOPs" }, { name: "Approved Templates", description: "Approved agreement templates" }];
}

export async function membershipFor(userId: string, orgId: string) {
  const db = await getDb();
  const [m] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.orgId, orgId))).limit(1);
  return m ?? null;
}

export async function createInvitation(orgId: string, email: string, role: schema_Role, invitedBy: string) {
  const db = await getDb();
  const token = randomToken(24);
  await db.insert(schema.invitations).values({ orgId, email: email.toLowerCase(), role, tokenHash: sha256(token), invitedBy, expiresAt: new Date(Date.now() + 7 * 86400_000) });
  return token;
}
type schema_Role = (typeof schema.roleEnum.enumValues)[number];

export async function acceptInvitation(token: string, userId: string, userEmail: string) {
  const db = await getDb();
  const [inv] = await db.select().from(schema.invitations).where(and(eq(schema.invitations.tokenHash, sha256(token)), eq(schema.invitations.status, "pending"))).limit(1);
  if (!inv || inv.expiresAt < new Date()) throw new HttpError(400, "invalid_invitation", "This invitation is invalid or has expired");
  if (inv.email !== userEmail.toLowerCase()) throw new HttpError(403, "wrong_account", "This invitation was sent to a different email address");
  await db.insert(schema.memberships).values({ orgId: inv.orgId, userId, role: inv.role }).onConflictDoNothing();
  await db.update(schema.invitations).set({ status: "accepted" }).where(eq(schema.invitations.id, inv.id));
  return inv;
}
