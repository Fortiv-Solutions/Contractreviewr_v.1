# Security

## Implemented controls

| Area | Control | Where |
|---|---|---|
| Tenant isolation | Every query is scoped to the caller's organization. Document visibility uses one predicate (`docVisible` / `docVisibleAs`). A document outside the caller's tenant returns 404, not 403, so its existence is not revealed. | `src/lib/access.ts` |
| Authorization | Permission checks run in the API wrapper before the handler. The UI hides controls for convenience only. | `src/lib/http.ts`, `src/lib/auth/permissions.ts` |
| Role model | 11 roles and 26 permissions. Per-organization overrides can grant or revoke a permission for a role (not for the owner role). | `src/lib/auth/permissions.ts`, `/org/permissions` |
| Document-level access | Documents can be restricted to the owner, admins and explicit shares. Restricted documents are excluded from lists, search, AI retrieval and reports. | `docVisible`, `/documents/:id/shares` |
| Passwords | scrypt (N=16384, r=8, p=1) with a random 16-byte salt. Minimum 10 characters with mixed case and a digit. | `src/lib/auth/password.ts` |
| Lockout | Five failed logins lock the account for 15 minutes. | `src/lib/services/auth.ts` |
| Sessions | Random 32-byte tokens, stored hashed (SHA-256). HttpOnly, SameSite=Lax cookies, Secure in production. Seven-day expiry. Removing a member or resetting a password ends their sessions. | `src/lib/auth/session.ts` |
| MFA | TOTP (RFC 6238, SHA-1, 6 digits, ±1 step) required at login once enabled. | `src/lib/auth/totp.ts` |
| Password reset | Single-use token, 30-minute expiry, identical response whether or not the account exists. In production the token must be delivered by your mail integration; it is shown in the response only outside production. | `/auth/password-reset/*` |
| CSRF | State-changing requests with an `Origin` header must match the `Host`. OAuth state is HMAC-signed and expires after 15 minutes. | `src/lib/http.ts`, `src/lib/integrations/connectors.ts` |
| Rate limiting | Per-IP limits on sensitive routes (login, register, uploads, AI, reports, integrations). In-memory: see limits below. | `src/lib/http.ts` |
| File upload | Allowed extension list **and** content signature (magic bytes) checked. Size limit 25 MB. Binary data rejected for text formats. Duplicate detection by SHA-256. | `src/lib/documents/parse.ts` |
| Active content | PDFs containing JavaScript, launch actions or embedded files are blocked in the security stage. Office macros are blocked. | `securityScan` |
| Filenames and storage | Filenames are sanitized. Storage keys are checked to stay inside the storage root. | `src/lib/storage.ts`, `safeFileName` |
| Downloads | Served with `Content-Disposition`, `X-Content-Type-Options: nosniff` and `Cache-Control: private, no-store`. | `/documents/:id/file` |
| Secrets at rest | Integration credentials and AI provider keys are encrypted with AES-256-GCM using a key derived from `APP_SECRET`. Keys are never returned to the browser and never written to logs. | `src/lib/env.ts` |
| Audit trail | Creates, updates, decisions, exports, AI actions, permission changes, logins and failures are recorded with actor and time. The application has no update or delete path for audit rows. This is a code-level guarantee only: it is not enforced by database triggers or a separate write-once store. | `src/lib/audit.ts`, `/org/audit` |
| AI safety | The assistant can only read through authorized tools. Any change requires an explicit confirmation. Each confirmed action is executed by the same authorized backend operation and audited. The model has no database access. | `src/lib/ai/tools.ts`, `src/lib/ai/copilot.ts` |
| Headers | `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, restrictive `Permissions-Policy`. | `next.config.mjs` |

## Known limits

- **Rate limiting is in memory.** It is correct for one process. Run several instances and each keeps its own counters, so use a shared store (Redis) before scaling out.
- **No antivirus engine is bundled.** The security stage uses heuristics. A ClamAV hook point exists (`CLAMAV_HOST`) but is not implemented. Treat uploads from untrusted sources accordingly.
- **Email is not configured.** Invitations and password resets are issued as links. Connect a mail provider before production use.
- **Encryption at rest for the database and object storage** depends on the deployment (managed Postgres encryption, encrypted volumes). The application encrypts only the secrets it stores.
- **Retention:** the retention setting is stored, but the scheduled deletion job is not implemented.
- **No penetration test has been performed.** The automated tests cover the controls above, but they are not a substitute for an independent review.

## Reporting

Do not put real personal or client data into a demo environment. The demo organization contains synthetic data only and is labelled as such.
