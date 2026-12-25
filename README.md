# LendLoop

*Borrow what you need. Lend what you don't.* A neighborhood tool-lending board built with
**Next.js (App Router) + Clerk + Convex + n8n**, all TypeScript.

## What it does
- **Public page:** tagline, read-only list of available tools (name and category only), "Sign in to lend or borrow" (Clerk).
- **Signed-in users:** list/edit/delete own tools, request to borrow for a date range, approve/decline requests on own tools, mark loans returned. Views: All tools (category filter + availability), My listings, My requests, Incoming requests.
- **Admin:** remove any listing, see all loans, mark a lender "Trusted Lender".
- **Automation (n8n):** request notifications on every status change, daily overdue reminders, error workflow. Recent automation activity shows on each loan ("Reminder sent 2 days ago").

## Architecture
```mermaid
flowchart LR
  B[Browser / Next.js] -- Clerk JWT --> C[(Convex: data + functions)]
  C -- "signed webhook (HMAC)" --> W[n8n: request notification]
  S[n8n: daily schedule] -- "signed GET /api/overdue" --> C
  S -- "signed POST /api/reminders (idempotent)" --> C
  W -. failure .-> E[n8n error workflow]
  S -. failure .-> E
```
- `convex/schema.ts` data model: users, tools, loans, automationEvents.
- `convex/lib.ts` auth guards (`requireUser`, `requireAdmin`) and HMAC helpers.
- `convex/tools.ts`, `convex/loans.ts`, `convex/users.ts` queries and mutations. **Every rule is enforced here**, not in the UI.
- `convex/notify.ts` signed webhook to n8n with retry and backoff. `convex/http.ts` signed endpoints for n8n.
- `n8n/*.json` exported workflows (no secrets inside).

## Roles and access control
| Action | user | admin |
|---|---|---|
| Create / edit / delete **own** tools | yes | yes |
| Delete any tool | no | yes |
| Request to borrow (not own tool, no overlapping approved loan) | yes | yes |
| Approve / decline / mark returned | only on own tools | only on own tools |
| View all loans, mark Trusted Lender | no | yes |

Roles live in the Convex `users` table. Clients can never set a role: new users are always `user`. Bootstrap the first admin from your machine:
```bash
npx convex run users:setRole '{"userId":"<id from the Convex dashboard>","role":"admin"}'
```
`setRole` is an `internalMutation`, so it cannot be called from the browser.

## Local setup
1. `npm install`
2. **Clerk:** create an app, then create a JWT template named `convex` (Clerk docs: Convex integration). Copy the publishable and secret keys.
3. **Convex:** `npx convex dev` (log in, create a project). It writes `NEXT_PUBLIC_CONVEX_URL` to `.env.local`.
4. Copy `.env.example` to `.env.local` and fill in the Clerk keys.
5. Set Convex env vars:
   ```bash
   npx convex env set CLERK_JWT_ISSUER_DOMAIN https://<instance>.clerk.accounts.dev
   npx convex env set LENDLOOP_SHARED_SECRET "$(openssl rand -hex 32)"   # note it, n8n needs the same value
   npx convex env set N8N_WEBHOOK_URL http://localhost:5678/webhook/lendloop-loan-event
   ```
   If Convex runs in the cloud and n8n is local, expose n8n with a tunnel (e.g. `ngrok http 5678`) and use that URL.
6. **n8n:** create a `.env` next to `docker-compose.yml` with `N8N_ENCRYPTION_KEY`, `LENDLOOP_SHARED_SECRET` (same as Convex) and `CONVEX_SITE_URL` (the `.convex.site` URL). Then `docker compose up -d` and open http://localhost:5678.
7. In n8n, import `n8n/error-handler.json` first, note its workflow ID, put it in the *Settings > Error workflow* of the other two, import `n8n/request-notification.json` and `n8n/overdue-reminders.json`, and **activate** both.
8. `npm run dev` and open http://localhost:3000.

## Environment variables
| Where | Name | Purpose |
|---|---|---|
| Next.js | `NEXT_PUBLIC_CONVEX_URL`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | app config |
| Convex | `CLERK_JWT_ISSUER_DOMAIN` | verify Clerk tokens |
| Convex | `LENDLOOP_SHARED_SECRET`, `N8N_WEBHOOK_URL` | sign and send webhooks, verify n8n calls |
| n8n | `LENDLOOP_SHARED_SECRET`, `CONVEX_SITE_URL`, `N8N_ENCRYPTION_KEY` | sign calls, reach Convex, encrypt credentials |

## Security and data-minimization decisions
- **Server-side authorization only:** identity comes from the verified Clerk JWT inside each Convex function; ids sent by the client are checked against the caller (`loan.lenderId === me._id`).
- **Public query exposes only `name` and `category`.** No owner, no description, no ids that link to people.
- **Webhook payloads contain only what n8n needs:** event key, status, tool name, dates, and the single recipient's name and email. Not the other party, not user ids beyond the loan id.
- **HMAC-SHA256 in both directions:** signature over `timestamp.body`, 5-minute window against replay, constant-time comparison. Convex signs webhooks to n8n; n8n signs `GET /api/overdue` and `POST /api/reminders`.
- **Secrets only in env vars / n8n credentials:** none in code or exported workflow JSON (the workflows read `$env.*`).
- **Idempotency:** write-backs use a unique `key` (`loanId:status:notify`, `loanId:reminder:YYYY-MM-DD`); a retry cannot create a second record. n8n also dedupes webhook events by `eventKey`.
- **Input validation:** length limits, date format and range checks, overlap checks, no self-borrowing.
- **Reliability:** Convex retries failed webhooks 5 times with exponential backoff, then records a visible `failed` event. n8n HTTP nodes retry 4 times; both n8n workflows point to an error workflow, so nothing fails silently.

## Production notes (what I would change)
- Use real delivery nodes (email via SES/Postmark, Slack) instead of the logged mock; template messages and add unsubscribe.
- Move n8n to a managed or HA setup (queue mode, Postgres, backups), behind HTTPS with IP allow-listing or a private link to Convex.
- Rotate the shared secret on a schedule and support two active secrets during rotation; store it in a secrets manager.
- Replace workflow static-data dedupe with a durable store (the Convex `automationEvents` table via an endpoint) so dedupe survives n8n restarts and scaling.
- Add rate limiting on mutations and the HTTP endpoints, an audit log for admin actions, and Sentry/Datadog for errors and latency.
- Add automated tests for the Convex functions (`convex-test`) covering the permission matrix, and Playwright smoke tests.
- Notification emails are personal data: add retention rules, a deletion path when a user leaves, and consent text.
- Time zones: dates are plain `YYYY-MM-DD`; store the neighborhood's time zone for "overdue".
