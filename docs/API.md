# API reference

All endpoints live under `/api`. Responses are `{ data, page? }` on success and `{ error: { code, message, details? } }` on failure. Every authenticated route enforces: session cookie, the listed permission, same-origin check for writes, and a per-IP rate limit. Authorization is enforced on the server, never only in the UI.

This inventory is generated from the live router (`listRoutes()`), so it cannot drift from the code.

## /agreement

| Method | Path |
|---|---|
| GET | `/agreement/analysis` |
| GET | `/agreement/checklist` |
| GET | `/agreement/graph` |
| GET | `/agreement/subjects` |
| POST | `/agreement/issues-to-findings` |
| POST | `/agreement/link` |

## /ai

| Method | Path |
|---|---|
| DELETE | `/ai/sessions/:id` |
| GET | `/ai/sessions` |
| GET | `/ai/sessions/:id` |
| GET | `/ai/status` |
| POST | `/ai/actions/:id/confirm` |
| POST | `/ai/actions/:id/reject` |
| POST | `/ai/chat` |

## /approvals

| Method | Path |
|---|---|
| GET | `/approvals` |
| POST | `/approvals` |
| POST | `/approvals/:id/decide` |

## /auth

| Method | Path |
|---|---|
| GET | `/auth/me` |
| POST | `/auth/invitations/accept` |
| POST | `/auth/login` |
| POST | `/auth/logout` |
| POST | `/auth/mfa/disable` |
| POST | `/auth/mfa/enable` |
| POST | `/auth/mfa/setup` |
| POST | `/auth/password-reset/confirm` |
| POST | `/auth/password-reset/request` |
| POST | `/auth/register` |
| POST | `/auth/switch-org` |
| POST | `/auth/switch-workspace` |

## /clause-library

| Method | Path |
|---|---|
| DELETE | `/clause-library/:id` |
| GET | `/clause-library` |
| PATCH | `/clause-library/:id` |
| POST | `/clause-library` |

## /compare

| Method | Path |
|---|---|
| POST | `/compare` |
| POST | `/compare/export` |

## /contracts

| Method | Path |
|---|---|
| GET | `/contracts` |

## /dashboard

| Method | Path |
|---|---|
| GET | `/dashboard` |

## /documents

| Method | Path |
|---|---|
| DELETE | `/documents/:id` |
| DELETE | `/documents/:id/comments/:cid` |
| DELETE | `/documents/:id/shares/:userId` |
| GET | `/documents` |
| GET | `/documents/:id` |
| GET | `/documents/:id/clauses` |
| GET | `/documents/:id/clauses/:cid/template-compare` |
| GET | `/documents/:id/comments` |
| GET | `/documents/:id/entities` |
| GET | `/documents/:id/file` |
| GET | `/documents/:id/pages` |
| GET | `/documents/:id/review` |
| GET | `/documents/:id/shares` |
| GET | `/documents/meta` |
| PATCH | `/documents/:id` |
| POST | `/documents` |
| POST | `/documents/:id/comments` |
| POST | `/documents/:id/entities/:eid/verify` |
| POST | `/documents/:id/reprocess` |
| POST | `/documents/:id/review` |
| POST | `/documents/:id/shares` |
| POST | `/documents/:id/versions` |
| POST | `/documents/bulk` |

## /entities

| Method | Path |
|---|---|
| DELETE | `/entities/:type/:id` |
| GET | `/entities/:type` |
| GET | `/entities/:type/:id` |
| PATCH | `/entities/:type/:id` |
| POST | `/entities/:type` |
| POST | `/entities/:type/:id/notes` |

## /executions

| Method | Path |
|---|---|
| POST | `/executions/:id/retry` |

## /finance

| Method | Path |
|---|---|
| GET | `/finance/covenants` |
| GET | `/finance/loans` |
| GET | `/finance/loans/:id/credit-memo` |
| GET | `/finance/overview` |
| GET | `/finance/ratios` |
| GET | `/finance/reconciliation` |
| GET | `/finance/records` |
| GET | `/finance/records/:id` |
| GET | `/finance/transactions` |
| GET | `/finance/trends` |
| PATCH | `/finance/reconciliation/:id` |
| PATCH | `/finance/transactions/:id` |
| POST | `/finance/covenants` |
| POST | `/finance/covenants/evaluate` |
| POST | `/finance/loans` |
| POST | `/finance/loans/:id/decision` |
| POST | `/finance/reconciliation` |
| POST | `/finance/reconciliation/auto` |

## /findings

| Method | Path |
|---|---|
| GET | `/findings` |
| GET | `/findings/:id` |
| GET | `/findings/overview` |
| PATCH | `/findings/:id` |
| POST | `/findings` |
| POST | `/findings/:id/alternative` |
| POST | `/findings/:id/comments` |
| POST | `/findings/:id/explain` |

## /folders

| Method | Path |
|---|---|
| DELETE | `/folders/:id` |
| GET | `/folders` |
| PATCH | `/folders/:id` |
| POST | `/folders` |

## /integrations

| Method | Path |
|---|---|
| GET | `/integrations` |
| GET | `/integrations/:id/logs` |
| GET | `/integrations/oauth/callback` |
| POST | `/integrations/:id/connect` |
| POST | `/integrations/:id/disconnect` |
| POST | `/integrations/:id/sync` |

## /jobs

| Method | Path |
|---|---|
| GET | `/jobs` |
| POST | `/jobs/:id/retry` |

## /knowledge

| Method | Path |
|---|---|
| DELETE | `/knowledge/collections/:id` |
| DELETE | `/knowledge/items/:id` |
| GET | `/knowledge/collections` |
| GET | `/knowledge/items` |
| GET | `/knowledge/search` |
| POST | `/knowledge/collections` |
| POST | `/knowledge/items` |
| POST | `/knowledge/items/:id/versions` |

## /notifications

| Method | Path |
|---|---|
| GET | `/notifications` |
| POST | `/notifications/read` |

## /onboarding

| Method | Path |
|---|---|
| POST | `/onboarding/organization` |

## /org

| Method | Path |
|---|---|
| DELETE | `/org/invitations/:id` |
| DELETE | `/org/members/:userId` |
| GET | `/org` |
| GET | `/org/ai` |
| GET | `/org/audit` |
| GET | `/org/invitations` |
| GET | `/org/members` |
| GET | `/org/permissions` |
| GET | `/org/review-policies` |
| GET | `/org/usage` |
| PATCH | `/org` |
| PATCH | `/org/members/:userId` |
| POST | `/org/invitations` |
| POST | `/org/workspaces` |
| PUT | `/org/ai-keys` |
| PUT | `/org/permissions` |
| PUT | `/org/review-policies/:id` |

## /reports

| Method | Path |
|---|---|
| DELETE | `/reports/saved/:id` |
| GET | `/reports/catalog` |
| GET | `/reports/saved` |
| PATCH | `/reports/saved/:id` |
| POST | `/reports/narrative` |
| POST | `/reports/run` |
| POST | `/reports/saved` |
| POST | `/reports/saved/:id/run` |

## /risk

| Method | Path |
|---|---|
| GET | `/risk/deadlines` |

## /search

| Method | Path |
|---|---|
| GET | `/search` |

## /tasks

| Method | Path |
|---|---|
| DELETE | `/tasks/:id` |
| GET | `/tasks` |
| GET | `/tasks/:id` |
| PATCH | `/tasks/:id` |
| POST | `/tasks` |
| POST | `/tasks/:id/comments` |
| POST | `/tasks/:id/escalate` |
| POST | `/tasks/suggest` |

## /workflows

| Method | Path |
|---|---|
| DELETE | `/workflows/:id` |
| GET | `/workflows` |
| GET | `/workflows/:id` |
| GET | `/workflows/:id/executions` |
| GET | `/workflows/meta` |
| POST | `/workflows` |
| POST | `/workflows/:id/activate` |
| POST | `/workflows/:id/deactivate` |
| POST | `/workflows/:id/run` |
| POST | `/workflows/generate` |
| PUT | `/workflows/:id` |

