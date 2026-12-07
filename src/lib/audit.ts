import { getDb, schema } from "./db";
import type { Ctx } from "./auth/session";

export async function audit(
  ctx: Pick<Ctx, "orgId" | "userId" | "name"> | { orgId: string | null; userId?: string | null; name?: string },
  action: string, entityType?: string, entityId?: string | null, meta: Record<string, unknown> = {}, ip?: string,
) {
  const db = await getDb();
  await db.insert(schema.auditLogs).values({
    orgId: ctx.orgId, userId: ctx.userId ?? null, actorLabel: ctx.name ?? null, action, entityType, entityId: entityId ?? undefined, meta, ip,
  });
}

export async function notify(orgId: string, userId: string, title: string, body?: string, href?: string) {
  const db = await getDb();
  await db.insert(schema.notifications).values({ orgId, userId, title, body, href });
}
