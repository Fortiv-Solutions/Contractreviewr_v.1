import {
  pgTable, pgEnum, uuid, text, timestamp, integer, boolean, jsonb, numeric, date, real, index, uniqueIndex, primaryKey, type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/* ---------- enums ---------- */
export const roleEnum = pgEnum("role", [
  "super_admin", "owner", "admin", "legal_admin", "finance_admin", "workspace_manager",
  "reviewer", "analyst", "approver", "standard", "read_only",
]);
export const industryEnum = pgEnum("industry", ["real_estate", "legal", "finance"]);
export const riskLevelEnum = pgEnum("risk_level", ["critical", "high", "medium", "low", "info"]);
export const docStatusEnum = pgEnum("doc_status", ["uploaded", "processing", "processed", "failed", "needs_review"]);
export const reviewStatusEnum = pgEnum("review_status", ["not_started", "in_review", "approved", "rejected", "changes_requested"]);
export const findingStatusEnum = pgEnum("finding_status", ["open", "accepted", "rejected", "legal_review", "escalated", "resolved"]);
export const taskStatusEnum = pgEnum("task_status", ["todo", "in_progress", "blocked", "done", "cancelled"]);
export const approvalStatusEnum = pgEnum("approval_status", ["pending", "approved", "rejected", "changes_requested", "escalated"]);
export const jobStatusEnum = pgEnum("job_status", ["queued", "running", "succeeded", "failed", "dead"]);
export const stageStatusEnum = pgEnum("stage_status", ["pending", "running", "succeeded", "failed", "skipped"]);
export const workflowStatusEnum = pgEnum("workflow_status", ["draft", "active", "inactive"]);

const id = () => uuid("id").primaryKey().default(sql`gen_random_uuid()`);
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const orgRef = () => uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" });

/* ---------- identity & tenancy ---------- */
export const organizations = pgTable("organizations", {
  id: id(), name: text("name").notNull(), slug: text("slug").notNull().unique(),
  industry: industryEnum("industry").notNull(), isDemo: boolean("is_demo").notNull().default(false),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  retentionDays: integer("retention_days"), createdAt: createdAt(),
});

export const users = pgTable("users", {
  id: id(), email: text("email").notNull().unique(), name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(), isSuperAdmin: boolean("is_super_admin").notNull().default(false),
  mfaSecret: text("mfa_secret"), mfaEnabled: boolean("mfa_enabled").notNull().default(false),
  failedLogins: integer("failed_logins").notNull().default(0), lockedUntil: timestamp("locked_until", { withTimezone: true }),
  createdAt: createdAt(),
});

export const memberships = pgTable("memberships", {
  id: id(), orgId: orgRef(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: roleEnum("role").notNull().default("standard"), createdAt: createdAt(),
}, (t) => [uniqueIndex("memberships_org_user").on(t.orgId, t.userId)]);

export const sessions = pgTable("sessions", {
  id: id(), tokenHash: text("token_hash").notNull().unique(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }), workspaceId: uuid("workspace_id"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(), userAgent: text("user_agent"), createdAt: createdAt(),
});

export const passwordResets = pgTable("password_resets", {
  id: id(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(), expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }), createdAt: createdAt(),
});

export const invitations = pgTable("invitations", {
  id: id(), orgId: orgRef(), email: text("email").notNull(), role: roleEnum("role").notNull().default("standard"),
  tokenHash: text("token_hash").notNull().unique(), status: text("status").notNull().default("pending"),
  invitedBy: uuid("invited_by").references(() => users.id), expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(), createdAt: createdAt(),
});

export const permissionOverrides = pgTable("permission_overrides", {
  id: id(), orgId: orgRef(), role: roleEnum("role").notNull(), permission: text("permission").notNull(), granted: boolean("granted").notNull(),
}, (t) => [uniqueIndex("perm_override_unique").on(t.orgId, t.role, t.permission)]);

export const workspaces = pgTable("workspaces", {
  id: id(), orgId: orgRef(), industry: industryEnum("industry").notNull(), name: text("name").notNull(),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}), isDemo: boolean("is_demo").notNull().default(false), createdAt: createdAt(),
});

/* ---------- business entities ---------- */
export const parties = pgTable("parties", {
  id: id(), orgId: orgRef(), workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
  kind: text("kind").notNull(), // client | developer | buyer | seller | tenant | broker | borrower | lender | opposing_party | vendor
  name: text("name").notNull(), email: text("email"), phone: text("phone"), notes: text("notes"),
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}), isDemo: boolean("is_demo").notNull().default(false), createdAt: createdAt(),
}, (t) => [index("parties_org_idx").on(t.orgId, t.kind)]);

export const properties = pgTable("properties", {
  id: id(), orgId: orgRef(), workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
  name: text("name").notNull(), address: text("address").notNull(), city: text("city"), propertyType: text("property_type"),
  areaSqft: integer("area_sqft"), developerId: uuid("developer_id").references(() => parties.id, { onDelete: "set null" }),
  status: text("status").notNull().default("active"), valueInr: numeric("value_inr", { precision: 18, scale: 2 }),
  isDemo: boolean("is_demo").notNull().default(false), createdAt: createdAt(),
}, (t) => [index("properties_org_idx").on(t.orgId)]);

export const matters = pgTable("matters", {
  id: id(), orgId: orgRef(), workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
  clientId: uuid("client_id").references(() => parties.id, { onDelete: "set null" }), title: text("title").notNull(),
  matterType: text("matter_type"), status: text("status").notNull().default("open"), leadId: uuid("lead_id").references(() => users.id),
  openedOn: date("opened_on"), isDemo: boolean("is_demo").notNull().default(false), createdAt: createdAt(),
}, (t) => [index("matters_org_idx").on(t.orgId)]);

export const loanApplications = pgTable("loan_applications", {
  id: id(), orgId: orgRef(), workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
  borrowerId: uuid("borrower_id").references(() => parties.id, { onDelete: "set null" }), productType: text("product_type"),
  amountInr: numeric("amount_inr", { precision: 18, scale: 2 }), tenorMonths: integer("tenor_months"),
  status: text("status").notNull().default("under_review"), decision: text("decision"), decidedBy: uuid("decided_by").references(() => users.id),
  isDemo: boolean("is_demo").notNull().default(false), createdAt: createdAt(),
}, (t) => [index("loans_org_idx").on(t.orgId)]);

export const entityNotes = pgTable("entity_notes", {
  id: id(), orgId: orgRef(), entityType: text("entity_type").notNull(), entityId: uuid("entity_id").notNull(),
  userId: uuid("user_id").references(() => users.id), body: text("body").notNull(), createdAt: createdAt(),
}, (t) => [index("entity_notes_idx").on(t.entityType, t.entityId)]);

/* ---------- documents ---------- */
export const folders = pgTable("folders", {
  id: id(), orgId: orgRef(), workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  parentId: uuid("parent_id"), name: text("name").notNull(), createdAt: createdAt(),
});

export const documents = pgTable("documents", {
  id: id(), orgId: orgRef(), workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
  folderId: uuid("folder_id").references(() => folders.id, { onDelete: "set null" }),
  partyId: uuid("party_id").references(() => parties.id, { onDelete: "set null" }),
  propertyId: uuid("property_id").references(() => properties.id, { onDelete: "set null" }),
  matterId: uuid("matter_id").references(() => matters.id, { onDelete: "set null" }),
  loanId: uuid("loan_id").references(() => loanApplications.id, { onDelete: "set null" }),
  name: text("name").notNull(), docType: text("doc_type"), docTypeConfidence: real("doc_type_confidence"),
  status: docStatusEnum("status").notNull().default("uploaded"), reviewStatus: reviewStatusEnum("review_status").notNull().default("not_started"),
  riskScore: integer("risk_score"), riskLevel: riskLevelEnum("risk_level"),
  ownerId: uuid("owner_id").references(() => users.id), expiryDate: date("expiry_date"),
  tags: text("tags").array().notNull().default(sql`'{}'::text[]`), mimeType: text("mime_type"), sizeBytes: integer("size_bytes").notNull().default(0),
  sha256: text("sha256"), pageCount: integer("page_count"), currentVersion: integer("current_version").notNull().default(1),
  isKnowledge: boolean("is_knowledge").notNull().default(false), collectionId: uuid("collection_id").references((): AnyPgColumn => knowledgeCollections.id, { onDelete: "set null" }), restricted: boolean("restricted").notNull().default(false), isDemo: boolean("is_demo").notNull().default(false),
  archivedAt: timestamp("archived_at", { withTimezone: true }), createdAt: createdAt(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("documents_org_idx").on(t.orgId, t.workspaceId), index("documents_hash_idx").on(t.orgId, t.sha256)]);

export const documentVersions = pgTable("document_versions", {
  id: id(), orgId: orgRef(), documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  version: integer("version").notNull(), storageKey: text("storage_key").notNull(), sha256: text("sha256").notNull(),
  sizeBytes: integer("size_bytes").notNull(), mimeType: text("mime_type"), fileName: text("file_name").notNull(),
  uploadedBy: uuid("uploaded_by").references(() => users.id), createdAt: createdAt(),
}, (t) => [uniqueIndex("docver_unique").on(t.documentId, t.version)]);

export const documentPages = pgTable("document_pages", {
  id: id(), orgId: orgRef(), documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  version: integer("version").notNull().default(1), pageNumber: integer("page_number").notNull(), text: text("text").notNull(),
  extraction: text("extraction").notNull().default("native"), // native | ocr
  confidence: real("confidence"),
}, (t) => [uniqueIndex("docpage_unique").on(t.documentId, t.version, t.pageNumber)]);

export const processingStages = pgTable("processing_stages", {
  id: id(), orgId: orgRef(), documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  stage: text("stage").notNull(), position: integer("position").notNull(), status: stageStatusEnum("status").notNull().default("pending"),
  error: text("error"), detail: text("detail"), attempts: integer("attempts").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }), finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [uniqueIndex("stage_unique").on(t.documentId, t.stage)]);

export const documentLinks = pgTable("document_links", {
  id: id(), orgId: orgRef(), fromId: uuid("from_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  toId: uuid("to_id").notNull().references(() => documents.id, { onDelete: "cascade" }), relation: text("relation").notNull(), createdAt: createdAt(),
});

export const documentShares = pgTable("document_shares", {
  documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }), permission: text("permission").notNull().default("view"),
  orgId: orgRef(), createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.documentId, t.userId] })]);

export const documentComments = pgTable("document_comments", {
  id: id(), orgId: orgRef(), documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  userId: uuid("user_id").references(() => users.id), page: integer("page"), quote: text("quote"), kind: text("kind").notNull().default("comment"),
  body: text("body").notNull(), createdAt: createdAt(),
});

/* ---------- search index ---------- */
export const chunks = pgTable("chunks", {
  id: id(), orgId: orgRef(), sourceType: text("source_type").notNull(), // document | knowledge
  sourceId: uuid("source_id").notNull(), workspaceId: uuid("workspace_id"), collectionId: uuid("collection_id"),
  page: integer("page"), position: integer("position").notNull().default(0), text: text("text").notNull(),
  embedding: real("embedding").array(), embeddingModel: text("embedding_model"),
}, (t) => [index("chunks_org_idx").on(t.orgId, t.sourceType, t.sourceId)]);

/* ---------- extraction & review ---------- */
export const extractedEntities = pgTable("extracted_entities", {
  id: id(), orgId: orgRef(), documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), label: text("label").notNull(), value: text("value"), normalized: text("normalized"),
  page: integer("page"), excerpt: text("excerpt"), charStart: integer("char_start"), charEnd: integer("char_end"),
  confidence: real("confidence").notNull().default(0), verification: text("verification").notNull().default("uncertain"), // verified | uncertain | missing
  method: text("method").notNull().default("rules"), schemaVersion: integer("schema_version").notNull().default(1),
  userVerified: boolean("user_verified").notNull().default(false), createdAt: createdAt(),
}, (t) => [index("entities_doc_idx").on(t.documentId)]);

export const extractedClauses = pgTable("extracted_clauses", {
  id: id(), orgId: orgRef(), documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  clauseType: text("clause_type").notNull(), heading: text("heading"), text: text("text").notNull(), page: integer("page"),
  charStart: integer("char_start"), charEnd: integer("char_end"), confidence: real("confidence").notNull().default(0), createdAt: createdAt(),
}, (t) => [index("clauses_doc_idx").on(t.documentId)]);

export const reviewPolicies = pgTable("review_policies", {
  id: id(), orgId: orgRef(), industry: industryEnum("industry"), name: text("name").notNull(),
  rules: jsonb("rules").$type<Record<string, unknown>>().notNull().default({}), isDefault: boolean("is_default").notNull().default(false), createdAt: createdAt(),
});

export const contractReviews = pgTable("contract_reviews", {
  id: id(), orgId: orgRef(), documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  policyId: uuid("policy_id").references(() => reviewPolicies.id, { onDelete: "set null" }), status: text("status").notNull().default("completed"),
  summary: text("summary"), riskScore: integer("risk_score"), riskLevel: riskLevelEnum("risk_level"),
  methodology: text("methodology").notNull().default("fortiv-risk-v1"), engine: text("engine").notNull().default("rules"),
  details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}), createdBy: uuid("created_by").references(() => users.id), createdAt: createdAt(),
}, (t) => [index("reviews_doc_idx").on(t.documentId)]);

export const riskFindings = pgTable("risk_findings", {
  id: id(), orgId: orgRef(), workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
  documentId: uuid("document_id").references(() => documents.id, { onDelete: "cascade" }),
  reviewId: uuid("review_id").references(() => contractReviews.id, { onDelete: "cascade" }), clauseId: uuid("clause_id").references(() => extractedClauses.id, { onDelete: "set null" }),
  category: text("category").notNull(), clauseType: text("clause_type"), level: riskLevelEnum("level").notNull(), title: text("title").notNull(),
  explanation: text("explanation").notNull(), excerpt: text("excerpt"), page: integer("page"), businessImpact: text("business_impact"), suggestedAction: text("suggested_action"),
  confidence: real("confidence").notNull().default(0.5), status: findingStatusEnum("status").notNull().default("open"),
  ownerId: uuid("owner_id").references(() => users.id), dueDate: date("due_date"), source: text("source").notNull().default("rules"), ruleId: text("rule_id"),
  resolution: text("resolution"), isDemo: boolean("is_demo").notNull().default(false), createdAt: createdAt(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("findings_org_idx").on(t.orgId, t.status, t.level), index("findings_doc_idx").on(t.documentId)]);

export const findingComments = pgTable("finding_comments", {
  id: id(), orgId: orgRef(), findingId: uuid("finding_id").notNull().references(() => riskFindings.id, { onDelete: "cascade" }),
  userId: uuid("user_id").references(() => users.id), body: text("body").notNull(), createdAt: createdAt(),
});

export const clauseLibrary = pgTable("clause_library", {
  id: id(), orgId: orgRef(), industry: industryEnum("industry"), clauseType: text("clause_type").notNull(), title: text("title").notNull(),
  text: text("text").notNull(), approved: boolean("approved").notNull().default(true), createdAt: createdAt(),
});

/* ---------- finance ---------- */
export const financialRecords = pgTable("financial_records", {
  id: id(), orgId: orgRef(), documentId: uuid("document_id").references(() => documents.id, { onDelete: "cascade" }),
  partyId: uuid("party_id").references(() => parties.id, { onDelete: "set null" }), loanId: uuid("loan_id").references(() => loanApplications.id, { onDelete: "set null" }),
  kind: text("kind").notNull(), periodLabel: text("period_label"), periodStart: date("period_start"), periodEnd: date("period_end"),
  currency: text("currency").notNull().default("INR"), data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  schemaVersion: integer("schema_version").notNull().default(1), isDemo: boolean("is_demo").notNull().default(false), createdAt: createdAt(),
}, (t) => [index("finrec_org_idx").on(t.orgId, t.kind)]);

export const bankTransactions = pgTable("bank_transactions", {
  id: id(), orgId: orgRef(), recordId: uuid("record_id").notNull().references(() => financialRecords.id, { onDelete: "cascade" }),
  txnDate: date("txn_date").notNull(), description: text("description").notNull(), debit: numeric("debit", { precision: 18, scale: 2 }).notNull().default("0"),
  credit: numeric("credit", { precision: 18, scale: 2 }).notNull().default("0"), balance: numeric("balance", { precision: 18, scale: 2 }),
  category: text("category"), isRecurring: boolean("is_recurring").notNull().default(false), isDuplicate: boolean("is_duplicate").notNull().default(false),
  isAnomaly: boolean("is_anomaly").notNull().default(false), anomalyReason: text("anomaly_reason"), rowIndex: integer("row_index"),
}, (t) => [index("txn_record_idx").on(t.recordId, t.txnDate)]);

export const financialRatios = pgTable("financial_ratios", {
  id: id(), orgId: orgRef(), recordId: uuid("record_id").notNull().references(() => financialRecords.id, { onDelete: "cascade" }),
  name: text("name").notNull(), value: numeric("value", { precision: 20, scale: 6 }), status: text("status").notNull().default("ok"),
  formula: text("formula").notNull(), inputs: jsonb("inputs").$type<Record<string, unknown>>().notNull().default({}), createdAt: createdAt(),
});

export const covenants = pgTable("covenants", {
  id: id(), orgId: orgRef(), loanId: uuid("loan_id").references(() => loanApplications.id, { onDelete: "cascade" }),
  documentId: uuid("document_id").references(() => documents.id, { onDelete: "set null" }), name: text("name").notNull(), metric: text("metric").notNull(),
  operator: text("operator").notNull(), threshold: numeric("threshold", { precision: 20, scale: 6 }).notNull(), lastValue: numeric("last_value", { precision: 20, scale: 6 }),
  status: text("status").notNull().default("unknown"), isDemo: boolean("is_demo").notNull().default(false), createdAt: createdAt(),
});

export const reconciliationRecords = pgTable("reconciliation_records", {
  id: id(), orgId: orgRef(), workspaceId: uuid("workspace_id"), kind: text("kind").notNull(), reference: text("reference"),
  leftLabel: text("left_label"), rightLabel: text("right_label"), leftAmount: numeric("left_amount", { precision: 18, scale: 2 }), rightAmount: numeric("right_amount", { precision: 18, scale: 2 }),
  status: text("status").notNull().default("exception"), note: text("note"), resolvedBy: uuid("resolved_by").references(() => users.id), isDemo: boolean("is_demo").notNull().default(false), createdAt: createdAt(),
});

/* ---------- knowledge ---------- */
export const knowledgeCollections = pgTable("knowledge_collections", {
  id: id(), orgId: orgRef(), industry: industryEnum("industry"), name: text("name").notNull(), description: text("description"), createdAt: createdAt(),
});

/* ---------- tasks & approvals ---------- */
export const tasks = pgTable("tasks", {
  id: id(), orgId: orgRef(), workspaceId: uuid("workspace_id"), title: text("title").notNull(), description: text("description"),
  status: taskStatusEnum("status").notNull().default("todo"), priority: text("priority").notNull().default("medium"),
  assigneeId: uuid("assignee_id").references(() => users.id), createdBy: uuid("created_by").references(() => users.id), dueDate: date("due_date"), remindAt: timestamp("remind_at", { withTimezone: true }),
  escalatedAt: timestamp("escalated_at", { withTimezone: true }), subjectType: text("subject_type"), subjectId: uuid("subject_id"), source: text("source").notNull().default("manual"),
  isDemo: boolean("is_demo").notNull().default(false), createdAt: createdAt(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("tasks_org_idx").on(t.orgId, t.status)]);

export const taskComments = pgTable("task_comments", {
  id: id(), orgId: orgRef(), taskId: uuid("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
  userId: uuid("user_id").references(() => users.id), body: text("body").notNull(), createdAt: createdAt(),
});

export const approvals = pgTable("approvals", {
  id: id(), orgId: orgRef(), workspaceId: uuid("workspace_id"), kind: text("kind").notNull(), title: text("title").notNull(), subjectType: text("subject_type"), subjectId: uuid("subject_id"),
  status: approvalStatusEnum("status").notNull().default("pending"), currentLevel: integer("current_level").notNull().default(1), requestedBy: uuid("requested_by").references(() => users.id),
  isDemo: boolean("is_demo").notNull().default(false), createdAt: createdAt(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("approvals_org_idx").on(t.orgId, t.status)]);

export const approvalSteps = pgTable("approval_steps", {
  id: id(), orgId: orgRef(), approvalId: uuid("approval_id").notNull().references(() => approvals.id, { onDelete: "cascade" }),
  level: integer("level").notNull(), approverRole: roleEnum("approver_role"), approverId: uuid("approver_id").references(() => users.id),
  status: approvalStatusEnum("status").notNull().default("pending"), decidedBy: uuid("decided_by").references(() => users.id), decidedAt: timestamp("decided_at", { withTimezone: true }), comment: text("comment"),
});

/* ---------- workflows & jobs ---------- */
export const workflows = pgTable("workflows", {
  id: id(), orgId: orgRef(), name: text("name").notNull(), description: text("description"), status: workflowStatusEnum("status").notNull().default("draft"),
  triggerType: text("trigger_type").notNull(), graph: jsonb("graph").$type<{ nodes: unknown[]; edges: unknown[] }>().notNull(), version: integer("version").notNull().default(1),
  createdBy: uuid("created_by").references(() => users.id), isDemo: boolean("is_demo").notNull().default(false), createdAt: createdAt(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const workflowExecutions = pgTable("workflow_executions", {
  id: id(), orgId: orgRef(), workflowId: uuid("workflow_id").notNull().references(() => workflows.id, { onDelete: "cascade" }), status: text("status").notNull().default("running"),
  trigger: jsonb("trigger").$type<Record<string, unknown>>().notNull().default({}), log: jsonb("log").$type<unknown[]>().notNull().default([]), error: text("error"),
  retryOf: uuid("retry_of"), startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(), finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [index("wfexec_idx").on(t.workflowId, t.startedAt)]);

export const jobs = pgTable("jobs", {
  id: id(), orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }), type: text("type").notNull(), payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  status: jobStatusEnum("status").notNull().default("queued"), attempts: integer("attempts").notNull().default(0), maxAttempts: integer("max_attempts").notNull().default(3),
  runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(), lockedAt: timestamp("locked_at", { withTimezone: true }), lastError: text("last_error"),
  result: jsonb("result").$type<Record<string, unknown>>(), createdAt: createdAt(), finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [index("jobs_poll_idx").on(t.status, t.runAt)]);

/* ---------- notifications, integrations, audit ---------- */
export const notifications = pgTable("notifications", {
  id: id(), orgId: orgRef(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }), title: text("title").notNull(), body: text("body"),
  href: text("href"), readAt: timestamp("read_at", { withTimezone: true }), createdAt: createdAt(),
}, (t) => [index("notif_user_idx").on(t.userId, t.readAt)]);

export const integrations = pgTable("integrations", {
  id: id(), orgId: orgRef(), provider: text("provider").notNull(), status: text("status").notNull().default("disconnected"), account: text("account"),
  scopes: text("scopes").array().notNull().default(sql`'{}'::text[]`), config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  secretCipher: text("secret_cipher"), lastSyncAt: timestamp("last_sync_at", { withTimezone: true }), lastError: text("last_error"), createdAt: createdAt(),
}, (t) => [uniqueIndex("integration_unique").on(t.orgId, t.provider)]);

export const integrationSyncLogs = pgTable("integration_sync_logs", {
  id: id(), orgId: orgRef(), integrationId: uuid("integration_id").notNull().references(() => integrations.id, { onDelete: "cascade" }), status: text("status").notNull(),
  message: text("message"), itemsSynced: integer("items_synced").notNull().default(0), createdAt: createdAt(),
});

export const auditLogs = pgTable("audit_logs", {
  id: id(), orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }), userId: uuid("user_id"), actorLabel: text("actor_label"), action: text("action").notNull(),
  entityType: text("entity_type"), entityId: text("entity_id"), meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}), ip: text("ip"), createdAt: createdAt(),
}, (t) => [index("audit_org_idx").on(t.orgId, t.createdAt)]);

/* ---------- AI ---------- */
export const aiSessions = pgTable("ai_sessions", {
  id: id(), orgId: orgRef(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }), workspaceId: uuid("workspace_id"),
  title: text("title"), context: jsonb("context").$type<Record<string, unknown>>().notNull().default({}), createdAt: createdAt(),
});

export const aiMessages = pgTable("ai_messages", {
  id: id(), orgId: orgRef(), sessionId: uuid("session_id").notNull().references(() => aiSessions.id, { onDelete: "cascade" }), role: text("role").notNull(), content: text("content").notNull(),
  citations: jsonb("citations").$type<unknown[]>().notNull().default([]), meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}), createdAt: createdAt(),
});

export const aiToolExecutions = pgTable("ai_tool_executions", {
  id: id(), orgId: orgRef(), sessionId: uuid("session_id").references(() => aiSessions.id, { onDelete: "cascade" }), userId: uuid("user_id").references(() => users.id), tool: text("tool").notNull(),
  args: jsonb("args").$type<Record<string, unknown>>().notNull().default({}), status: text("status").notNull().default("proposed"), // proposed | confirmed | executed | rejected | failed
  result: jsonb("result").$type<Record<string, unknown>>(), createdAt: createdAt(), executedAt: timestamp("executed_at", { withTimezone: true }),
});

export const aiUsage = pgTable("ai_usage", {
  id: id(), orgId: orgRef(), userId: uuid("user_id"), task: text("task").notNull(), provider: text("provider").notNull(), model: text("model"), promptVersion: text("prompt_version"),
  inputTokens: integer("input_tokens").notNull().default(0), outputTokens: integer("output_tokens").notNull().default(0), costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
  latencyMs: integer("latency_ms"), ok: boolean("ok").notNull().default(true), error: text("error"), createdAt: createdAt(),
});

/* ---------- reports ---------- */
export const savedReports = pgTable("saved_reports", {
  id: id(), orgId: orgRef(), workspaceId: uuid("workspace_id"), kind: text("kind").notNull(), name: text("name").notNull(), params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
  schedule: text("schedule"), createdBy: uuid("created_by").references(() => users.id), lastRunAt: timestamp("last_run_at", { withTimezone: true }), createdAt: createdAt(),
});
