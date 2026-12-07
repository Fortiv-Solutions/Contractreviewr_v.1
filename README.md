# Fortiv Intelligence

AI contract and financial intelligence for real estate, legal and banking/finance teams. One multi-tenant platform with three industry workspaces.

## Quick start (local, no external services)

Requirements: Node.js 20 or later. No Docker or Postgres is needed locally: the app runs on an embedded Postgres (PGlite) stored under `storage/pgdata`.

```bash
npm install
npm run build
npm run db:seed      # creates the synthetic demo organization (about 25 seconds)
npm start            # http://localhost:3000
```

Sign in with **demo@fortiv.example** / **DemoPassw0rd!**. The demo organization has three synthetic workspaces (legal, real estate, finance). All data is labelled as synthetic.

Developer mode: `npm run dev` (hot reload). Use `npm run build` before `npm run test:e2e`.

## What is in the box

- **Document intelligence:** upload (PDF, DOCX, XLSX/XLS, CSV, TXT, images), 13-stage processing with per-stage status and errors, classification into 48 document types, entity and clause extraction, OCR for images, full-text search with page-level citations.
- **Contract review:** 34 deterministic risk rules, missing-clause checks, a risk register with ownership, due dates and resolution notes, a clause library, template comparison, and the documented scoring methodology (`docs/RISK_METHODOLOGY.md`).
- **Agreement intelligence:** checklist completeness per property, matter or loan; cross-document conflicts (values, dates, parties, payment terms, unit details, signatures, annexures); a relationship graph.
- **Document comparison:** clause-level diff with amount and date changes, risk delta, PDF and Excel export; numeric comparison for financial statements.
- **Financial analysis:** bank statement parsing with reconciliation, duplicate and unusual-transaction flags, recurring payments, ratios with formulas and inputs (`docs/FINANCE_METHODOLOGY.md`), covenant monitoring, invoice reconciliation, credit memorandum PDF. Calculations are deterministic; no model produces numbers.
- **AI assistant:** answers from authorized documents and the knowledge base with citations. Actions (create task, assign, report, reminder, workflow start) are proposed and run only after confirmation, and each is audited.
- **Workflows, tasks and approvals:** condition/AI/approval/action/notification graph, execution history with retry, multi-level approval chains with decider identity and timestamp.
- **Reports:** 10 report types exported to XLSX, PDF or CSV; saved reports with schedule notifications.
- **Administration:** RBAC with per-organization overrides, invitations, MFA, audit log, AI provider keys (encrypted), agreement checklists, review policies.
- **Integrations:** connector architecture with honest states. 7 connectors are built (Google Drive, OneDrive, Dropbox, HubSpot, Salesforce, SAP, Tally); 5 are listed as planned and marked unavailable.

## Project layout

```
src/app/            Next.js pages (App Router) and the onboarding flow
src/components/     UI kit, app shell, assistant panel, upload
src/lib/
  db/               Drizzle schema (51 tables) and database connection
  auth/             passwords, sessions, permissions, TOTP
  documents/        parsing, validation, classification, extraction, pipeline
  contracts/        policies, rules, scoring, review
  finance/          ratios, statements, bank analysis, covenants, ingestion
  ai/               provider layer, retrieval tools, copilot
  workflow/         graph engine and scheduler
  routes/           API endpoints, grouped by domain
  services/         business logic shared by routes
  integrations/     connector definitions and OAuth
  demo/             synthetic data generators and the demo seed
tests/              unit, integration and API tests (vitest)
tests/e2e/          browser journeys (Playwright)
docs/               API, architecture, security, deployment, testing, methodology, report
drizzle/            generated SQL migrations
```

## Documentation

- [docs/IMPLEMENTATION_REPORT.md](docs/IMPLEMENTATION_REPORT.md): what is built, what was tested, what is not done
- [docs/API.md](docs/API.md): all 161 endpoints
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the parts fit together
- [docs/SECURITY.md](docs/SECURITY.md): controls and their limits
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): production setup
- [docs/TESTING.md](docs/TESTING.md): how to run and what each suite covers
- [docs/RISK_METHODOLOGY.md](docs/RISK_METHODOLOGY.md), [docs/FINANCE_METHODOLOGY.md](docs/FINANCE_METHODOLOGY.md)
- [docs/DESIGN.md](docs/DESIGN.md): design references and the visual system

## Important

AI-assisted analysis is not legal, tax or credit advice. Findings must be confirmed by a qualified reviewer, and credit or legal decisions must be made by an authorised person. Presence of a document is not proof of its authenticity or validity.
# Contractreviewr_v.1
