# Architecture

## Shape

One Next.js 15 application (App Router, React 19, TypeScript) with:

- **UI** in `src/app` and `src/components`. Client components call the API with TanStack Query. Server components are used only for the layout shell.
- **API** in `src/app/api/[...path]/route.ts`, a single catch-all that dispatches to a route table (`src/lib/router.ts`). Routes are declared in `src/lib/routes/*.ts`. Each route runs through one wrapper (`src/lib/http.ts`) that applies, in order: same-origin check, rate limit, session lookup, permission check, input validation (zod), and consistent error mapping.
- **Data** through Drizzle ORM on Postgres (embedded PGlite locally). Tenant scoping is applied in every query by `organization_id`, and document visibility by a shared predicate.
- **Background work** through a database-backed queue (`jobs` table). Workers claim jobs with `FOR UPDATE SKIP LOCKED`, retry with exponential backoff, and move exhausted jobs to a dead state where the UI shows the failure.

## Document pipeline

```
upload ─▶ validation ─▶ security ─▶ extraction/OCR ─▶ layout ─▶ classification
  ─▶ entities ─▶ clauses ─▶ financial ─▶ risk ─▶ verification ─▶ indexing ─▶ search
```

Each stage has its own row in `processing_stages` with status, attempts, error and a detail line. A stage that fails stops the pipeline and the document is marked `failed` or `needs_review` with the reason. Derived data (pages, entities, clauses, findings) is rebuilt on every run, but findings a person has already acted on are kept.

The verification stage checks that each extracted value appears in the page it cites. Values that do not are downgraded to uncertain.

## Engines and where the AI sits

| Layer | Engine | Deterministic? |
|---|---|---|
| Parsing and classification | rules, keyword scoring | yes |
| Clause and entity extraction | pattern rules with page and character offsets | yes |
| Risk | 34 rules, fortiv-risk-v1 | yes |
| Financial figures and ratios | label matching, tested formulas | yes |
| Retrieval | PostgreSQL full-text search, optional embedding rerank | yes (lexical), optional semantic |
| Language model | summaries, explanations, alternative wording, copilot narrative | no; it only explains results the engines produced |

The provider layer (`src/lib/ai/provider.ts`) routes each task to a configured provider in a fixed order, retries once, falls back to the next provider, validates structured output against a schema with one corrective retry, and records tokens, cost estimate, latency and prompt version per call.

## Copilot

The assistant plans which read-only tools to run from the question, runs them with the caller's permissions, retrieves passages from authorized sources, and only then (if a provider is configured) asks a model to write an answer grounded in those results. Write actions are returned as proposals. Nothing changes until the user confirms, and the confirmed action runs through the same backend operation the UI uses.

## Workflows

A workflow is a graph of typed nodes stored as JSON, validated before activation (one trigger, reachable nodes, valid conditions and actions). Executions are recorded node by node. An approval node pauses an execution in `waiting` state; the execution resumes on the correct branch when the approval is decided.

## Known structural limits

- The job worker runs inside the web process.
- Rate-limit state is in memory.
- File storage is local disk.
- The database schema is one shared schema with `org_id` on tenant rows. This is the simplest model that works, but it relies on every query including the tenant filter. The tests check this for each resource family; a new query should be tested the same way.
