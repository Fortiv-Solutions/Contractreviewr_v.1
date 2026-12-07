# Deployment

## Environment

Copy `.env.example` to `.env` (never commit it). Variables:

| Variable | Required | Purpose |
|---|---|---|
| `APP_SECRET` | **yes in production** (32+ chars) | Signs OAuth state and encrypts stored secrets. Losing it makes stored integration credentials and AI keys unreadable. Back it up with your secrets manager. |
| `DATABASE_URL` | recommended | `postgres://…` for production. Unset uses embedded PGlite under `storage/pgdata` (single machine only). `memory://` is for tests. |
| `STORAGE_DIR` | local driver | Where uploaded files are kept. Replace the local driver with object storage before multi-instance use. |
| `APP_URL` | for integrations | Public origin, used to build the OAuth redirect URI `${APP_URL}/api/integrations/oauth/callback`. |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | optional | Enable generative features. Keys can also be stored per organization in Settings (encrypted). Without any key, the deterministic engines still work. |
| `AI_MODEL_ANTHROPIC`, `AI_MODEL_OPENAI`, `AI_MODEL_GEMINI` | optional | Model overrides. Defaults are in `src/lib/ai/provider.ts`. |
| `GOOGLE_CLIENT_ID` / `_SECRET`, `MICROSOFT_CLIENT_ID` / `_SECRET`, `DROPBOX_CLIENT_ID` / `_SECRET` | optional | Enable the OAuth connectors. Without them the connector shows "Server not configured". |
| `OCR_LANG_PATH` | optional | Offline tesseract language data for image OCR. |
| `SCHEDULER_MS` | optional | Interval for expiry and scheduled-report checks (default 10 minutes). |

## Database

Migrations are SQL files in `drizzle/`, generated from `src/lib/db/schema.ts`. The application applies pending migrations when it first connects. For a managed Postgres:

1. Create the database and a role with rights on it. The application needs `CREATE EXTENSION` only if you enable pgvector (optional, not required).
2. Set `DATABASE_URL`. Start the app once. Migrations run and the full-text index is created.
3. Check the logs for migration errors before routing traffic.

To change the schema: edit `schema.ts`, run `npm run db:generate`, review the new SQL, and commit both. Do not edit applied migration files.

## Processes

The app runs background jobs (document processing, workflow runs, reminders, expiry checks) in the same Node process as the web server. This is simple and correct for one instance. For higher load, run a separate worker process: the job queue (`jobs` table, `FOR UPDATE SKIP LOCKED` claims) is already safe for multiple workers, but a separate worker entry point is not yet provided.

## Build and run

```bash
npm ci
npm run build
NODE_ENV=production APP_SECRET=… DATABASE_URL=… npm start
```

Put the app behind TLS. Cookies are `Secure` in production, so the site must be served over HTTPS.

## Checklist before production use

- [ ] `APP_SECRET` set, long and stored in a secrets manager
- [ ] HTTPS in front of the app; `APP_URL` matches the public URL
- [ ] Managed Postgres with backups and encryption at rest
- [ ] Object storage replaces the local `STORAGE_DIR` (not yet implemented; see report)
- [ ] Mail provider wired to invitations and password resets (not yet implemented; the link is currently shown to the inviter)
- [ ] Shared rate-limit store if running more than one instance (not yet implemented)
- [ ] Antivirus scanning of uploads (not yet implemented; heuristic checks only)
- [ ] Retention job enabled if your policy requires deletion (not yet implemented)
- [ ] Demo organization removed or left disabled (`npm run db:reset` is for local development only; it deletes data)
- [ ] An independent security review (none has been performed)
