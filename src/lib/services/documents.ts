import { and, eq } from "drizzle-orm";
import { getDb, schema } from "../db";
import type { Ctx } from "../auth/session";
import { storage, safeFileName } from "../storage";
import { env, sha256 } from "../env";
import { validateFile, ValidationError } from "../documents/parse";
import { initStages } from "../documents/pipeline";
import { enqueue } from "../jobs/queue";
import { audit } from "../audit";
import { emit } from "../events";
import { HttpError } from "../http";

export type UploadInput = {
  name: string; data: Buffer; workspaceId?: string | null; folderId?: string | null; partyId?: string | null; propertyId?: string | null; matterId?: string | null; loanId?: string | null;
  docType?: string | null; tags?: string[]; isKnowledge?: boolean; collectionId?: string | null; isDemo?: boolean; ownerId?: string | null; restricted?: boolean; allowDuplicate?: boolean;
};

export async function uploadDocument(ctx: Pick<Ctx, "orgId" | "userId" | "name" | "workspaceId">, input: UploadInput) {
  const db = await getDb();
  let kind;
  try { kind = validateFile(input.name, input.data, env.maxUploadBytes); } catch (e) { if (e instanceof ValidationError) throw new HttpError(400, "invalid_file", e.message); throw e; }
  if (kind === "doc") throw new HttpError(400, "unsupported_doc", "Legacy .doc files are not supported. Please save the file as .docx or PDF and upload again.");
  const hash = sha256(input.data);
  const [dup] = await db.select({ id: schema.documents.id, name: schema.documents.name }).from(schema.documents).where(and(eq(schema.documents.orgId, ctx.orgId), eq(schema.documents.sha256, hash))).limit(1);
  if (dup && !input.allowDuplicate) throw new HttpError(409, "duplicate", `This file was already uploaded as "${dup.name}"`, { documentId: dup.id });
  const workspaceId = input.workspaceId ?? ctx.workspaceId ?? null;
  if (workspaceId) { const [w] = await db.select({ id: schema.workspaces.id }).from(schema.workspaces).where(and(eq(schema.workspaces.id, workspaceId), eq(schema.workspaces.orgId, ctx.orgId))).limit(1); if (!w) throw new HttpError(404, "not_found", "Workspace not found"); }
  const fileName = safeFileName(input.name);
  const [doc] = await db.insert(schema.documents).values({
    orgId: ctx.orgId, workspaceId, folderId: input.folderId ?? null, partyId: input.partyId ?? null, propertyId: input.propertyId ?? null, matterId: input.matterId ?? null, loanId: input.loanId ?? null,
    name: input.name.replace(/\.[^.]+$/, ""), docType: input.docType ?? null, docTypeConfidence: input.docType ? 1 : null, status: "uploaded", ownerId: input.ownerId ?? ctx.userId, tags: input.tags ?? [],
    mimeType: kind, sizeBytes: input.data.length, sha256: hash, isKnowledge: !!input.isKnowledge, collectionId: input.collectionId ?? null, isDemo: !!input.isDemo, restricted: !!input.restricted,
  }).returning();
  const key = `${ctx.orgId}/${doc.id}/v1/${fileName}`;
  await storage.put(key, input.data);
  await db.insert(schema.documentVersions).values({ orgId: ctx.orgId, documentId: doc.id, version: 1, storageKey: key, sha256: hash, sizeBytes: input.data.length, mimeType: kind, fileName, uploadedBy: ctx.userId });
  await initStages(db, ctx.orgId, doc.id);
  const job = await enqueue("document.process", { documentId: doc.id }, { orgId: ctx.orgId });
  await audit(ctx, "document.uploaded", "document", doc.id, { name: input.name, size: input.data.length, duplicateOf: dup?.id ?? null });
  await emit(ctx.orgId, "document.uploaded", { documentId: doc.id, name: input.name });
  return { document: doc, jobId: job.id, duplicateOf: dup?.id ?? null };
}

export async function addVersion(ctx: Pick<Ctx, "orgId" | "userId" | "name">, documentId: string, file: { name: string; data: Buffer }) {
  const db = await getDb();
  const [doc] = await db.select().from(schema.documents).where(and(eq(schema.documents.id, documentId), eq(schema.documents.orgId, ctx.orgId))).limit(1);
  if (!doc) throw new HttpError(404, "not_found", "Document not found");
  let kind;
  try { kind = validateFile(file.name, file.data, env.maxUploadBytes); } catch (e) { if (e instanceof ValidationError) throw new HttpError(400, "invalid_file", e.message); throw e; }
  if (kind === "doc") throw new HttpError(400, "unsupported_doc", "Legacy .doc files are not supported.");
  const version = doc.currentVersion + 1, hash = sha256(file.data), key = `${ctx.orgId}/${doc.id}/v${version}/${safeFileName(file.name)}`;
  await storage.put(key, file.data);
  await db.insert(schema.documentVersions).values({ orgId: ctx.orgId, documentId, version, storageKey: key, sha256: hash, sizeBytes: file.data.length, mimeType: kind, fileName: safeFileName(file.name), uploadedBy: ctx.userId });
  await db.update(schema.documents).set({ currentVersion: version, sha256: hash, sizeBytes: file.data.length, status: "uploaded", updatedAt: new Date() }).where(eq(schema.documents.id, documentId));
  await initStages(db, ctx.orgId, documentId);
  const job = await enqueue("document.process", { documentId }, { orgId: ctx.orgId });
  await audit(ctx, "document.version_added", "document", documentId, { version });
  return { version, jobId: job.id };
}

export async function reprocess(ctx: Pick<Ctx, "orgId" | "userId" | "name">, documentId: string) {
  const db = await getDb();
  await db.update(schema.documents).set({ status: "uploaded", updatedAt: new Date() }).where(and(eq(schema.documents.id, documentId), eq(schema.documents.orgId, ctx.orgId)));
  await initStages(db, ctx.orgId, documentId);
  const job = await enqueue("document.process", { documentId }, { orgId: ctx.orgId });
  await audit(ctx, "document.reprocess", "document", documentId);
  return job;
}

export async function deleteDocument(ctx: Pick<Ctx, "orgId" | "userId" | "name">, documentId: string) {
  const db = await getDb();
  const versions = await db.select().from(schema.documentVersions).where(and(eq(schema.documentVersions.documentId, documentId), eq(schema.documentVersions.orgId, ctx.orgId)));
  await db.delete(schema.chunks).where(eq(schema.chunks.sourceId, documentId));
  await db.delete(schema.documents).where(and(eq(schema.documents.id, documentId), eq(schema.documents.orgId, ctx.orgId)));
  for (const v of versions) await storage.delete(v.storageKey).catch(() => {});
  await audit(ctx, "document.deleted", "document", documentId);
}
