# Runbook

Growth Intelligence is a Next.js app over a Postgres database and a durable
job queue. A reviewer signs in, creates an assessment of one business,
confirms its identity and pages, lets bounded research run in the background,
reviews the drafted findings against their evidence, approves one exact report
version, and exports the client report. The synthetic-fixture CLI is described
in `docs/cli-reference.md`.

## 1. Run it locally (no keys, no spending)

Requires Node 22.12+.

```
npm ci
npm run dev                 # http://127.0.0.1:3000
```

With no `.env.local`, the app uses an embedded database under `./data`
(gitignored). Locally there is no sign-in: everyone who can reach the server is
the one built-in local reviewer, so `npm run dev` listens on 127.0.0.1 only.
Do not expose a local-mode server to a network; hosted mode requires Supabase
Auth and refuses to start without it. On the home page, pick a demo business
and choose **Start demo**. Demo runs call no providers and cost nothing. Background jobs run after each
action in the dev server; `npm run worker` runs a separate polling worker if
you want one.

Checks: `npm run check` (both typechecks and the test suite), `npm run build`
(production build).

## 2. First use (the reviewer's path)

| Step | Where |
| --- | --- |
| Sign in | Hosted: `/login` (Supabase email/password or sign-in link). Local: no sign-in. |
| Create an assessment: business name, website, location, journey (quote or consultation, or appointment booking), objective | **Assessments** (home page) once live research is available; otherwise pick a demo business. Unsupported business models are refused. |
| Confirm identity and scope | The assessment page: choose the business that matches, confirm or edit the pages (and optional comparators). Nothing is fetched from the business's website before this. |
| Watch research | The assessment page shows progress, collection steps with provider and target results, usage and cost, and history; it refreshes while work runs. **Cancel** stops the run; failed or stuck runs show **Resume now**. |
| Inspect evidence | **Evidence** (linked from each finding and from the assessment page): every record with its collector-issued ID, URL, provider status, target status, time, device, and captured text (internal only). Target and comparators are listed separately. |
| Review findings | Each finding sits beside the evidence it cites. **Accept**, **Reject** (with a reason), or **Edit wording**; each change creates a new version. **Accept the N I have not decided** accepts every valid pending finding. |
| Approve and export | **Approve and create the client report** at the bottom approves exactly the current version and content hash and writes the client report in the same step. Client files contain accepted findings only, never raw page text. |
| Stale and invalid reports | Any later change, or expired evidence, cancels the approval; the page says why and the previous report is marked not current. **Check a report file** (in Settings) tells whether a file someone sends you is the current approved report. |
| Internal records | Drafts and the approved assessment record are listed on the assessment page, separately from the client report. For the agency only. |
| History and re-runs | The home page lists every assessment; **Run again** creates a new assessment and keeps the old one. |

## 3. Configuration and secrets

Every variable is listed with its purpose in `.env.example`.

- **Locally:** copy `.env.example` to `.env.local` and fill in values in your
  editor. `next dev`, `npm run worker`, `npm run migrate`, and the eval script
  all read it. It is gitignored.
- **Hosted:** set the same names in the hosting platform's environment
  settings. Never put secrets in Git, chat, tickets, screenshots, or logs.
- The app never shows secret values. **Settings → Server configuration** and
  `/api/health` (with the worker bearer token) report presence only.
- The app reads `ANTHROPIC_API_KEY` directly (it is a server process).

Production refuses to start unless `DATABASE_URL`, Supabase Auth
(`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`),
`GI_ALLOWED_EMAILS`, `GI_WORKER_SECRET` (32+ characters), and `GI_APP_URL`
(https origin) are set. Local development accounts are refused in production.

## 4. Live research

1. Put `ANTHROPIC_API_KEY` and `FIRECRAWL_API_KEY` in `.env.local` (or the
   hosting settings). `PAGESPEED_API_KEY` and `DATAFORSEO_LOGIN`/`_PASSWORD`
   are optional.
2. Restart the server. A workspace **owner** opens **Settings → Research on
   real businesses**, sets the per-run limit (0–5 USD) and monthly limit, and
   turns research on. New
   workspaces start with live research off.
3. Create an assessment from the home page. Identity candidates and proposed pages appear
   before any page is fetched; confirm them to start research.

What a live run does, all through fixed provider origins with the keys sent
only to their own provider:
- Firecrawl `map` of the declared domain to propose pages (one call), then a
  scrape of each confirmed page (mobile). Requests ask Firecrawl not to cache.
- PageSpeed Insights (mobile) on the home page.
- Optional DataForSEO organic search for "name + location" to propose
  identity candidates (not sent to the model, not used as marketing
  evidence).
- One follow-up planning call: the model may pick up to two more pages, only
  from same-site links found on collected pages; code validates them.
- Analyst, critic, and at most one revision (at most six analysis calls),
  with no tools.

Every paid call reserves its worst-case cost before it starts and settles
from the provider's reported usage afterwards. A run stops dispatching when
its limit would be exceeded; analysis then shows as unavailable rather than
overspending. Interrupted calls are settled at worst case. Stale reservations
(older than 30 minutes) are settled at worst case by the worker.

## 5. Costs and limits

| Item | Price basis (`config/prices.json`) | Per run |
| --- | --- | --- |
| Anthropic `claude-opus-5-5` | $4 / M input tokens, $20 / M output tokens (list price; re-check before relying on it) | Up to 7 calls (1 follow-up planner + up to 6 analysis). Actual cost is shown per call in the usage ledger. |
| Firecrawl | Free plan: 1,000 credits per month, about 1 credit per scrape or map | At most 1 map + 6 target pages + 6 comparator pages + 2 follow-ups, each page with up to 2 attempts: about 15 credits normally, 29 at worst |
| PageSpeed Insights | Free (shared quota without a key) | 1 call |
| DataForSEO (optional) | Pay as you go; price not verified, $0.01 reserved per lookup and the reported cost settled | 1 call |
| Supabase | Free plan: small database; inactive free projects are paused | — |
| Hosting | See section 6 | — |

No typical per-run cost is stated yet: it will be measured on the first
budgeted live run and shown in the run's usage ledger and in **Settings**
(month to date). Hard limits: per-run limit 0–5 USD, monthly limit
0–1,000 USD per workspace (defaults $3 and $40).

## 6. Deploy (Supabase + a Next.js host)

Deployment needs the owner's approval of the specific accounts, URL, costs,
and migration (the app is never deployed without it).

1. **Supabase project.** Create a project. Under **Connect**, copy the
   *Transaction pooler* connection string (`DATABASE_URL`). Under **Project
   Settings → Database → SSL**, download the CA certificate
   (`DATABASE_CA_CERT`, optional but recommended). Under **Project Settings →
   API**, copy the URL and publishable key.
2. **Supabase Auth.** Enable email sign-in. Turn **off** public sign-ups (Auth
   → Providers / settings) and invite each reviewer under **Authentication →
   Users**. Set the Site URL to `GI_APP_URL` and add
   `GI_APP_URL/auth/callback` to the redirect URLs. `GI_ALLOWED_EMAILS` is a
   second, server-side gate.
3. **Migrate** from a trusted machine before the new version takes traffic
   (production does not migrate at startup):
   `DATABASE_URL=… npm run migrate` (serialized by an advisory lock;
   idempotent; prints the applied migrations).
4. **Host.** Create a project from the Git repository (build `next build`,
   Node 22). Set every production variable from section 3, including
   `GI_TICK_BUDGET_MS` below the host's function time limit (default 240 s
   with `maxDuration` 300 s). Note: Vercel's free Hobby plan is limited to
   personal, non-commercial use; an agency tool needs a plan whose terms
   allow commercial use.
5. **Schedule the worker.** Store the worker secret in Supabase Vault and
   run `db/supabase/worker-schedule.sql` with your app origin. pg_cron then
   calls `POST /api/worker/tick?mode=async` every minute.
6. **Smoke test** (section 7). Then create the first workspace by signing in
   as an allowed user, and set limits in **Settings**.

## 7. Health checks and smoke tests

- `GET /api/health` → `200 {"ok":true,"db":"ok","migration":N}`; `503` if the
  database is unreachable.
- With `Authorization: Bearer <GI_WORKER_SECRET>` the same endpoint adds
  configuration presence, live readiness, and job counts by status.
- `POST /api/worker/tick` with the bearer token → `200` with the jobs run;
  `?mode=async` → `202`. Without the token → `401`. `GET` → `405`.
- Smoke path after each deploy: sign in → demo assessment (Brightwater
  Plumbing) reaches **Ready for review** within a minute → accept all →
  approve and create the client report → the report opens → **Check a
  report file** reports it current.

## 8. Operations

- **Logs** are JSON lines on stdout (host log viewer). Secrets, bearer
  tokens, JWTs, provider keys, and database passwords are redacted before
  logging. No third-party error-monitoring service is configured; failed jobs
  are visible on each assessment (failure reason, **Resume now**) and as job
  counts in **Settings** and `/api/health`.
- **Stuck run:** job leases expire after the tick budget plus two minutes and
  another tick takes over. **Resume now** re-queues a run in a resumable state.
  Transient provider or database errors retry with backoff (up to 30
  attempts).
- **Cancel:** stops new provider calls at once; an in-flight call is aborted
  and settled at worst case.
- **Expiry:** evidence is valid for 30 days. The worker moves approved or
  exported assessments whose evidence expired to **stale**; re-run to refresh.
- **Pause everything:** `select cron.unschedule('gi-worker-tick');` in
  Supabase, or turn off live research per workspace.

## 9. Backup and restore

All state (workspaces, assessments, evidence, versions, approvals, report
files, ledger, audit) is in the `gi` schema of one Postgres database.

- **Backup:** `pg_dump --schema=gi --format=custom --file=gi-YYYYMMDD.dump "$DATABASE_URL"`
  from a trusted machine (use the direct or session connection string, not
  the transaction pooler). Store dumps privately; they contain client data.
- **Restore:** into an empty database, `pg_restore --no-owner --dbname="$NEW_DATABASE_URL" gi-YYYYMMDD.dump`,
  point `DATABASE_URL` at it, then check `/api/health` and open a known
  report and run **Check a report file** on its export.
- This procedure has **not yet been exercised** against a hosted database;
  run one restore into a scratch project before relying on it.

## 10. Rollback

- **App:** promote the previous deployment in the host (instant rollback).
  Migrations are append-only, so the previous app version keeps working on a
  migrated schema unless a release note says otherwise.
- **Database:** there are no down-migrations. If a migration itself must be
  undone, restore the latest backup into a new database and point
  `DATABASE_URL` at it.
- **Provider problem:** remove the provider key or disable live research in
  **Settings**; demo assessments keep working.

## 11. Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| Login page shows a configuration error | A production variable is missing; the message names it. |
| "Live research is not available" | `ANTHROPIC_API_KEY` or `FIRECRAWL_API_KEY` missing, or the workspace owner has not enabled live research. |
| Run sits at "Waiting" | No worker is running: locally the dev server runs jobs after actions (or use `npm run worker`); hosted, check the pg_cron schedule and `net._http_response`. |
| "Analysis stopped: … budget" | The per-run or monthly limit was reached; raise it in **Settings** and use **Resume now** or re-run. |
| A page is "blocked by the target" | The site refused automated collection. It stays unknown; it is not reported as a problem with the business. |
| Approval disappeared | Something changed after approval (an edit, rejection, or expired evidence). The assessment page lists the reason; approve the new version. |
