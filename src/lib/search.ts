import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema, type DB } from "./db";
import type { Ctx } from "./auth/session";
import { docVisible } from "./access";

export function chunkText(text: string, size = 900, overlap = 120): string[] {
  const clean = text.replace(/[ \t]+/g, " ").trim();
  if (clean.length <= size) return clean ? [clean] : [];
  const out: string[] = [];
  let i = 0;
  while (i < clean.length) {
    let end = Math.min(clean.length, i + size);
    if (end < clean.length) { const cut = clean.lastIndexOf("\n", end); const dot = clean.lastIndexOf(". ", end); const c = Math.max(cut, dot + 1); if (c > i + size * 0.5) end = c; }
    out.push(clean.slice(i, end).trim());
    if (end >= clean.length) break;
    i = Math.max(end - overlap, i + 1);
  }
  return out.filter(Boolean);
}

export async function indexChunks(db: DB, p: { orgId: string; sourceType: "document" | "knowledge"; sourceId: string; workspaceId?: string | null; collectionId?: string | null; pages: { pageNumber: number; text: string }[] }) {
  await db.delete(schema.chunks).where(and(eq(schema.chunks.sourceType, p.sourceType), eq(schema.chunks.sourceId, p.sourceId)));
  const rows: (typeof schema.chunks.$inferInsert)[] = [];
  for (const pg of p.pages) chunkText(pg.text).forEach((t, i) => rows.push({ orgId: p.orgId, sourceType: p.sourceType, sourceId: p.sourceId, workspaceId: p.workspaceId ?? null, collectionId: p.collectionId ?? null, page: pg.pageNumber, position: i, text: t }));
  for (let i = 0; i < rows.length; i += 200) await db.insert(schema.chunks).values(rows.slice(i, i + 200));
  // optional dense embeddings when an embedding-capable provider is configured
  try {
    const { embedTexts } = await import("./ai/provider");
    const emb = await embedTexts(rows.map((r) => r.text), { orgId: p.orgId });
    if (emb) {
      const ids = await db.select({ id: schema.chunks.id, text: schema.chunks.text }).from(schema.chunks).where(and(eq(schema.chunks.sourceType, p.sourceType), eq(schema.chunks.sourceId, p.sourceId)));
      for (let i = 0; i < ids.length && i < emb.vectors.length; i++) await db.update(schema.chunks).set({ embedding: emb.vectors[i], embeddingModel: emb.model }).where(eq(schema.chunks.id, ids[i].id));
    }
  } catch { /* embeddings are best-effort; lexical search always works */ }
  return rows.length;
}

const STOP = new Set("a an the of to in on for and or is are was were be been by with at from as that this these those it its which what who whom how why when where do does did can could should would will shall may might all any each show list find me my our us we you your please give tell about between into than then there their them they i".split(" "));
export function queryTerms(q: string): string[] {
  return Array.from(new Set(q.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)))).slice(0, 12);
}

export type Hit = { chunkId: string; sourceType: string; sourceId: string; page: number | null; text: string; rank: number; title: string | null; docType: string | null; workspaceId: string | null; collectionId: string | null };

export async function searchChunks(ctx: Ctx, q: string, o: { workspaceId?: string | null; sourceTypes?: ("document" | "knowledge")[]; documentIds?: string[]; collectionId?: string; limit?: number } = {}): Promise<Hit[]> {
  const terms = queryTerms(q);
  if (!terms.length) return [];
  const db = await getDb();
  const tsq = terms.map((t) => t.replace(/'/g, "")).filter(Boolean).map((t) => `'${t}':*`).join(" | ");
  const filters = [sql`c.org_id = ${ctx.orgId}`];
  if (o.sourceTypes?.length) filters.push(sql`c.source_type IN (${sql.join(o.sourceTypes.map((s) => sql`${s}`), sql`, `)})`);
  if (o.documentIds?.length) filters.push(sql`c.source_id IN (${sql.join(o.documentIds.map((s) => sql`${s}::uuid`), sql`, `)})`);
  if (o.collectionId) filters.push(sql`c.collection_id = ${o.collectionId}`);
  if (o.workspaceId) filters.push(sql`(c.workspace_id = ${o.workspaceId} OR c.workspace_id IS NULL)`);
  const visible = docVisible(ctx);
  const res = await db.execute(sql`
    SELECT c.id AS chunk_id, c.source_type, c.source_id, c.page, c.text, c.workspace_id, c.collection_id,
           ts_rank_cd(to_tsvector('english', c.text), to_tsquery('english', ${tsq})) AS rank,
           COALESCE(d.name, k.name) AS title, d.doc_type
    FROM chunks c
    LEFT JOIN documents d ON c.source_type = 'document' AND d.id = c.source_id
    LEFT JOIN documents k ON c.source_type = 'knowledge' AND k.id = c.source_id
    WHERE ${sql.join(filters, sql` AND `)}
      AND to_tsvector('english', c.text) @@ to_tsquery('english', ${tsq})
      AND (d.id IS NULL OR d.id IN (SELECT documents.id FROM documents WHERE ${visible} AND documents.archived_at IS NULL))
    ORDER BY rank DESC LIMIT ${(o.limit ?? 8) * 3}`);
  let hits = (res.rows as Record<string, unknown>[]).map((r) => ({
    chunkId: String(r.chunk_id), sourceType: String(r.source_type), sourceId: String(r.source_id), page: r.page as number | null, text: String(r.text), rank: Number(r.rank),
    title: (r.title as string) ?? null, docType: (r.doc_type as string) ?? null, workspaceId: (r.workspace_id as string) ?? null, collectionId: (r.collection_id as string) ?? null,
  }));
  // dense rerank (hybrid) when query embeddings are available
  try {
    const { embedTexts } = await import("./ai/provider");
    const qe = await embedTexts([q], { orgId: ctx.orgId });
    if (qe && hits.length) {
      const idRows = await db.select({ id: schema.chunks.id, e: schema.chunks.embedding }).from(schema.chunks).where(inArray(schema.chunks.id, hits.map((h) => h.chunkId)));
      const emap = new Map(idRows.map((r) => [r.id, r.e]));
      const cos = (a: number[], b: number[]) => { let d = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] ** 2; nb += b[i] ** 2; } return d / (Math.sqrt(na * nb) || 1); };
      const maxRank = Math.max(...hits.map((h) => h.rank), 1e-9);
      hits = hits.map((h) => { const e = emap.get(h.chunkId); return { ...h, rank: 0.5 * (h.rank / maxRank) + 0.5 * (e ? cos(qe.vectors[0], e) : 0) }; }).sort((a, b) => b.rank - a.rank);
    }
  } catch { /* lexical only */ }
  // at most 2 chunks per source so answers draw on several documents
  const per = new Map<string, number>(); const out: Hit[] = [];
  for (const h of hits) { const n = per.get(h.sourceId) ?? 0; if (n >= 2) continue; per.set(h.sourceId, n + 1); out.push(h); if (out.length >= (o.limit ?? 8)) break; }
  return out;
}

export function highlight(text: string, terms: string[], max = 260) {
  const lower = text.toLowerCase(); let at = -1;
  for (const t of terms) { const i = lower.indexOf(t); if (i >= 0 && (at < 0 || i < at)) at = i; }
  const start = Math.max(0, at - 80);
  return (start > 0 ? "..." : "") + text.slice(start, start + max).replace(/\s+/g, " ").trim() + (start + max < text.length ? "..." : "");
}
