import { and, eq, or, sql, type SQL } from "drizzle-orm";
import { getDb, schema } from "./db";
import type { Ctx } from "./auth/session";
import { notFound, forbidden } from "./http";
import type { Permission } from "./auth/permissions";

const ADMIN_ROLES = new Set(["super_admin", "owner", "admin", "legal_admin", "finance_admin", "workspace_manager"]);
export const isAdminRole = (role: string) => ADMIN_ROLES.has(role);

/** SQL predicate: documents of this org that the user may see. Restricted docs need ownership, a share, or an admin role. */
export function docVisible(ctx: Ctx): SQL {
  const d = schema.documents;
  const base = eq(d.orgId, ctx.orgId);
  if (isAdminRole(ctx.role)) return base;
  return and(base, or(
    eq(d.restricted, false), eq(d.ownerId, ctx.userId),
    sql`EXISTS (SELECT 1 FROM document_shares ds WHERE ds.document_id = ${d.id} AND ds.user_id = ${ctx.userId})`,
  ))!;
}

/** Same predicate for raw SQL that aliases the documents table (for example "FROM documents d"). */
export function docVisibleAs(ctx: Ctx, alias = "d"): SQL {
  const t = sql.raw(alias);
  if (isAdminRole(ctx.role)) return sql`${t}.org_id = ${ctx.orgId}`;
  return sql`(${t}.org_id = ${ctx.orgId} AND (${t}.restricted = false OR ${t}.owner_id = ${ctx.userId} OR EXISTS (SELECT 1 FROM document_shares ds WHERE ds.document_id = ${t}.id AND ds.user_id = ${ctx.userId})))`;
}

/** Load a document the user may access; 404 (not 403) when it is outside their tenant or visibility. */
export async function loadDoc(ctx: Ctx, id: string, need?: Permission) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Document");
  const db = await getDb();
  const [doc] = await db.select().from(schema.documents).where(and(eq(schema.documents.id, id), docVisible(ctx))).limit(1);
  if (!doc) throw notFound("Document");
  if (need && !ctx.can(need)) throw forbidden();
  return doc;
}

/** Org-scoped row guard for non-document entities. */
export function inOrg<T extends { orgId: string }>(ctx: Ctx, row: T | undefined, what: string): T {
  if (!row || row.orgId !== ctx.orgId) throw notFound(what);
  return row;
}
