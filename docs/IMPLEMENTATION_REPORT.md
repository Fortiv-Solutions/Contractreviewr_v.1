# Fortiv Intelligence: implementation report

**Status:** the platform builds, runs against an embedded database, and passes its test suites. It is a working foundation for pilots with synthetic or low-stakes documents. It is not yet ready for production use with real client data: see sections 7 to 9.

**Repository:** `d:\Downloads\AI Contract & reviewer` (not a git repository; nothing has been committed).

## 1. Completed modules

| Module | Status | Notes |
|---|---|---|
| Authentication and onboarding | Complete | Register, login with lockout, MFA (TOTP), password reset, invitations, onboarding wizard (industry, organization, team, first upload, first analysis) |
| Tenancy, RBAC, administration | Complete | 11 roles, 26 permissions, overrides, members, invitations, audit log, org settings, checklists, review policies, AI keys |
| Document intelligence | Complete for text-based files | Upload, validation, security heuristics, 13-stage pipeline, classification, extraction, search, viewer with source highlighting |
| Document viewer | Complete | Page navigation, zoom, in-document search, highlight of cited source text, original PDF view, comments, annotations, versions, sharing, restriction |
| Contract review | Complete (rules-based) | 34 rules, risk register, clause table, clause actions, comparison to approved templates, clause library |
| Agreement intelligence | Complete (rules-based) | Checklists with completeness, cross-document conflicts, relationship graph, findings from conflicts |
| Document comparison | Complete | Clause diff, amounts and dates, risk delta, PDF and Excel export; financial comparison |
| Financial analysis | Complete (deterministic) | Statements, ratios with formulas, bank statements with reconciliation and flags, invoices, covenants, credit memo, period comparison |
| Risk and compliance | Complete | Register, owners, due dates, status, escalation, resolution notes, deadlines, policies, methodology |
| AI copilot | Complete with optional LLM | Read tools always work; write actions need confirmation; narrative generation needs a provider key |
| Workflows | Complete | Graph builder, validation, activation, test runs, execution history, retry, approval pause and resume |
| Tasks and approvals | Complete | Tasks with reminders and escalation; multi-level approvals with identity and timestamps; no self-approval |
| Knowledge base | Complete | Collections, versioned items, hybrid search, grounded assistant answers labelled as knowledge |
| Reports and analytics | Complete | 10 report types; XLSX, PDF, CSV; saved and scheduled reports (notification only) |
| Integrations | Partial | 7 connectors implemented; not tested against live services (see 7) |
| Demo data | Complete | Synthetic organization with three workspaces, sample files and records, all labelled synthetic |

## 2. Implemented capabilities

- Upload of PDF, DOCX, XLSX, XLS, CSV, TXT and images, with content-signature validation, duplicate detection and per-file results. Up to 20 files at once, 25 MB each.
- Extraction of parties, dates, term and computed expiry, values, payment terms, governing law, jurisdiction, clause types with page and character positions.
- Classification into 48 document types using title, keyword and ledger-structure rules, with alternatives and confidence.
- Risk scoring with a documented formula and a floor rule (`docs/RISK_METHODOLOGY.md`).
- Ratios: current, quick, debt-to-equity, gross, net and operating margin, ROA, ROE, interest coverage, working capital; each with formula, inputs, assumption and "insufficient data" handling.
- Bank statements: parsing from PDF text, CSV and Excel; running-balance check; duplicates, recurring payments, unusual transactions with reasons; monthly cash flow; recategorisation.
- Covenant extraction from loan agreements, evaluation against computed ratios, and status (pass, breach, warning, unknown).
- Workflows that run triggers, conditions, AI summaries, approvals, actions and notifications, each recorded per node.
- Exports: CSV, XLSX (multi-sheet with a sources sheet), and PDF for reports, comparisons and credit memos.

## 3. Database entities

51 tables, defined in `src/lib/db/schema.ts` and migrated from `drizzle/0000_spotty_scorpion.sql`:

- **Identity and tenancy:** organizations, users, memberships, sessions, password_resets, invitations, permission_overrides, workspaces
- **Business records:** parties, properties, matters, loan_applications, entity_notes, folders
- **Documents:** documents, document_versions, document_pages, document_links, document_shares, document_comments, processing_stages, chunks, knowledge_collections
- **Extraction and review:** extracted_entities, extracted_clauses, review_policies, contract_reviews, risk_findings, finding_comments, clause_library
- **Finance:** financial_records, bank_transactions, financial_ratios, covenants, reconciliation_records
- **Work management:** tasks, task_comments, approvals, approval_steps, workflows, workflow_executions, jobs, notifications
- **Integrations and governance:** integrations, integration_sync_logs, audit_logs, saved_reports
- **AI:** ai_sessions, ai_messages, ai_tool_executions, ai_usage

Extraction metadata is stored as JSON only where the shape varies by document type (for example bank statement summaries). Core entities, relationships and constraints are relational, with foreign keys and indexes on tenant and lookup columns.

## 4. AI providers and integrations

**AI.** Provider abstraction for Anthropic (default model `claude-sonnet-5-5`), OpenAI (`gpt-4o`) and Google Gemini (`gemini-1.5-pro`), with task routing, fallback, one retry, schema-validated structured output, and per-call usage logging (tokens, estimated cost, latency, prompt version). Embeddings use OpenAI or Gemini if configured. **None of these providers has been called in testing**: no keys were available.

**Integrations.** Implemented: Google Drive, Microsoft OneDrive, Dropbox (OAuth with signed state, token refresh, file import of allowed types); HubSpot (private app token, contact import); Salesforce, SAP, Tally (connection checks only). Planned and shown as unavailable: SharePoint, Google Workspace, Microsoft 365, email, other accounting systems.

## 5. API endpoints

161 routes across 25 groups. The full inventory is in [docs/API.md](API.md), generated from the live router.

## 6. Tests executed and results

| Suite | Command | Result |
|---|---|---|
| Unit and integration (vitest, 5 files) | `npm test` | **70 of 70 passing** |
| Browser journeys (Playwright) | `npm run test:e2e` | **5 of 5 passing** (4 journeys and a route sweep across 31 routes × 3 workspaces) |
| Type check | `tsc --noEmit` | Clean |
| Production build | `npm run build` | Succeeds; 25 pages and the API route |
| Lint | not run | No lint configuration in the project |

**Bugs found by these tests and fixed** (all are covered by a test that now passes):

1. Onboarding navigation raced with a refresh and returned users to step 1. Replaced with full navigation after sign-in, sign-up and onboarding.
2. Choosing files in the upload dialog produced an empty list. The FileList was read after the input had been cleared. A user would have seen "Upload files" disabled after picking files.
3. The finance Overview returned a 500 error. A SQL column alias was a reserved word in Postgres.
4. Entity detail showed "Invalid Date" for status fields, because a key-name check matched "status".
5. The document list did not refresh while processing if the active filter hid the processing documents. The server now reports a workspace-wide processing count.
6. Financial ratios from the assistant could combine statements from two different companies. Figures are now merged only within one entity, and the assistant reports each entity separately.
7. Smaller UI issues: a workspace label wrapped, sidebar sub-items highlighted incorrectly, a category dropdown truncated, page-level exports broke the production build.

## 7. Deployment requirements

See [docs/DEPLOYMENT.md](DEPLOYMENT.md). Minimum: Node.js 20+, a strong `APP_SECRET`, HTTPS, and a Postgres database for anything beyond a single machine. Optional: AI provider keys and OAuth credentials for the connectors.

## 8. Remaining limitations

**Product gaps**

- Scanned PDFs without a text layer are marked "needs manual attention". PDF page OCR is not implemented; images are OCR'd with tesseract.js.
- Legacy `.doc` files are rejected with an explanation.
- Document classification, clause segmentation and entity extraction are rule-based. They work on the layouts the synthetic generators produce and on common patterns, but accuracy on real, varied contracts is unmeasured.
- Legal and financial analysis is assistive. Rules check for specific wording; they do not understand the contract.
- Scheduled reports notify the owner when a run is due; they do not email the file.
- Retention settings are stored but nothing deletes documents on schedule.
- Workflow nodes can be dragged and connected with the mouse, but cannot be moved with the keyboard.
- Integration sync imports the most recent files (Google Drive and OneDrive: up to 30 and 50 items at the root). There is no folder picker or delta sync.

**Engineering gaps**

- Rate limiting is in memory; it does not work across several instances.
- Uploaded files are stored on local disk. There is no object-storage driver yet.
- The job worker runs inside the web process.
- Email delivery is not implemented: invitations and resets are issued as links.
- No antivirus engine is bundled; the scan is heuristic.
- The audit log is written by application code only; it is not protected by database triggers.
- Lint is not configured.
- There is no mobile layout and no accessibility audit.

## 9. Known bugs

No known open functional bugs are recorded from the test runs. These are the areas where the tests are weakest, so treat them as suspect until checked:

- **AI generative output** has never been produced by a live provider in this environment. Prompts, structured-output handling and retry paths are untested against real responses.
- **Live integrations** have never connected to a real account. The OAuth callback and the file download paths are unverified end to end.
- **Real-document accuracy.** Extraction and risk results on real contracts or real bank exports may be wrong in ways the synthetic tests cannot show.
- **Browser console.** The route sweep fails on uncaught page errors and on error text shown in the UI. It does not fail on `console.error` messages, so some warnings may be present unseen.
- **Refero reference A** was not inspected (login required). The design note says so.

## 10. Recommended next steps

1. **Real-document trial.** Run 30 to 50 real contracts and bank statements from a pilot customer under NDA, with a reviewer checking each extracted field and finding. Record precision and recall per rule and per field before trusting any score.
2. **Connect the AI providers** with real keys in a staging environment. Test the copilot's grounded answers, the narrative and the alternative-wording paths, and check the cost log against the provider invoice.
3. **Production infrastructure:** managed Postgres, object storage for files, a shared rate-limit store, a mail provider, and a separate worker process.
4. **Security review** by someone independent, focused on tenant isolation and the file pipeline. Add ClamAV or an equivalent scanner.
5. **Calibrate risk scores** against labelled outcomes and publish the change as a new methodology version.
6. **Lint and accessibility:** add an ESLint configuration, run axe on every page, fix contrast and keyboard issues, and test at tablet width.
7. **Complete the connectors** that are planned (SharePoint and Microsoft 365 first, since they are the most requested in enterprise legal teams), each with a live integration test in staging.
