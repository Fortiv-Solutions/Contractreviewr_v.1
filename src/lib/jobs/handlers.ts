import { registerHandler, onDead } from "./queue";
import { processDocument, markDocumentFailed } from "../documents/pipeline";

registerHandler("document.process", async (p) => {
  const r = await processDocument(String(p.documentId));
  return r as unknown as Record<string, unknown>;
});
onDead("document.process", async (p, err) => markDocumentFailed(String(p.documentId), err));

registerHandler("workflow.run", async (p) => {
  const { runWorkflow } = await import("../workflow/engine");
  const r = await runWorkflow(String(p.workflowId), (p.trigger as Record<string, unknown>) ?? {}, { retryOf: (p.retryOf as string) ?? null });
  return { executionId: r.id, status: r.status };
});
