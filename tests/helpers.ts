import path from "node:path";
import os from "node:os";
import fs from "node:fs";

process.env.DATABASE_URL = "memory://";
process.env.STORAGE_DIR = path.join(os.tmpdir(), `fortiv-test-${process.pid}`);
process.env.JOB_BACKOFF_MS = "1";
process.env.APP_SECRET = "test-secret-test-secret-test-secret-123456";
fs.mkdirSync(process.env.STORAGE_DIR, { recursive: true });

import { getDb, schema } from "../src/lib/db";
import { registerUser, createOrganization } from "../src/lib/services/auth";
import { createSession, authFromToken, type Ctx } from "../src/lib/auth/session";
import type { Role } from "../src/lib/auth/permissions";
import { eq, and } from "drizzle-orm";

let n = 0;
export async function makeUser(name: string) {
  const email = `${name.toLowerCase().replace(/\W/g, "")}${++n}@test.example`;
  return registerUser({ name, email, password: "Passw0rdPassw0rd" });
}

export async function makeOrg(ownerName: string, industry: "legal" | "real_estate" | "finance" = "legal", extra: ("legal" | "real_estate" | "finance")[] = []) {
  const user = await makeUser(ownerName);
  const { org, workspaces } = await createOrganization(user.id, { name: `${ownerName} Org ${n}`, industry, extraIndustries: extra });
  const token = await createSession(user.id, org.id, workspaces[0].id);
  const ctx = (await authFromToken(token))!;
  return { user, org, workspaces, token, ctx };
}

export async function addMember(orgId: string, name: string, role: Role, workspaceId: string | null) {
  const user = await makeUser(name);
  const db = await getDb();
  await db.insert(schema.memberships).values({ orgId, userId: user.id, role });
  const token = await createSession(user.id, orgId, workspaceId);
  return { user, token, ctx: (await authFromToken(token)) as Ctx };
}

export async function docStatus(id: string) {
  const db = await getDb();
  const [d] = await db.select().from(schema.documents).where(eq(schema.documents.id, id));
  const stages = await db.select().from(schema.processingStages).where(eq(schema.processingStages.documentId, id)).orderBy(schema.processingStages.position);
  return { doc: d, stages };
}
export { getDb, schema, eq, and };
