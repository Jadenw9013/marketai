# Implementation checklist

Status key: `[ ]` not started · `[~]` partial · `[x]` done and tested · `[-]` deliberately deferred
Evidence for `[x]` items: `docs/verification-record.md`. The M0/M1 sections are history;
the production release section is current.

## M0 — baseline and data contract (business validation; not blocking M1 code)
- [ ] Five manually researched real examples in a fixed report format (needs Jaden)
- [ ] Baseline time/quality from existing audit output + manual judgment (needs Jaden)
- [ ] List of valuable findings the baseline misses (needs Jaden)
- [~] Business, evidence, opportunity, report schemas: implemented and tested for M1;
      **not yet checked against real examples**
- [~] Source-policy manifest (`config/source-policies.json`): Firecrawl, PageSpeed, DataForSEO and
      Anthropic enabled after a provisional review of public provider documentation; the owner
      must confirm terms and prices for their own plans
- [ ] Evaluation split by business family (`evals/` placeholders only)
- [~] `specs/marketing/*` exist as 0.1-draft descriptions of the enforced rules, not reviewed methods

## M1 — fixture-to-report vertical slice
- [x] Scaffold: TypeScript (NodeNext), Zod strict schemas, SQLite migrations, CLI (`.\gi` / `./gi`)
- [x] Assessment state machine with audited, guarded, operator-only transitions
- [x] Immutable manifests with hash; collector-issued evidence IDs; DB immutability triggers
- [x] Fixture adapters (identity, website, PageSpeed, operator observations)
- [x] Live adapters behind interfaces, disabled (throw; no HTTP code)
- [x] Model stub (heuristic + scripted adversarial modes), labeled in every report
- [x] Analyst → critic → ≤ 1 revision, ≤ 6 model calls; the revision cannot add or escalate findings
- [x] Deterministic validators (provenance, subject, states, scope, claims, markup, flow, outcome)
- [x] Safe HTML (escaped, CSP, no remote assets/scripts) + canonical JSON
- [x] Human review: accept / accept-pending / reject / edit / outcome, each a new version
- [x] Approval bound to version + hash; invalidation on any change; expiry → stale; approved export
- [x] Synthetic fixtures: strong/no-action, broken quote link, missing/blocked,
      similar names, competitor misattribution, prompt injection,
      fabricated refs + unsafe markup
- [x] Negative tests: cross-run evidence, unsafe markup, financial claims,
      unauthorized transitions, path containment (incl. junction), no network in fixture mode
- [x] Docs: runbook, decisions, verification record

## M1 closeout (independent-review preparation)
- [x] Local Git checkpoint; credentials, databases, artifacts, node_modules excluded
- [x] Visual inspection in Chrome: desktop 1280, mobile 390 (emulated), print-to-PDF; defects fixed (D26)
- [x] Export audiences: internal draft + internal assessment record vs client report HTML/JSON from one allowlisted selection (D20)
- [x] Injection handling is allowlist-based, tested with a new marker in undetected wording; legitimate contact data kept
- [x] Review integrity: protected fields refused (`--set` and `--patch`), observation edits re-open dependent opportunities, accept cannot override validators (D23)
- [x] Approval binding documented and stored: version + full hash + evidence set + manifest; 16-hex confirmation prefix (D21)
- [x] Competing edit/approve/export serialized with `BEGIN IMMEDIATE`; lock and multi-process tests (D22)
- [x] UTF-8 patch-file edits for PowerShell (D25)
- [x] Immutable historical exports, `CURRENT.json` designation, `gi verify` (D24)
- [x] `npm audit`: 0 advisories
- [x] Review ZIP with synthetic review samples
- [-] Automated browser (Playwright) render test, deferred (D16); manual Chrome inspection recorded instead
- [-] CLI to add operator observations / declare a non-fixture assessment, deferred to M2
      (in M1, operator observations come from fixtures)
- [-] Search/SERP adapter, deferred to M2 (no interface yet)

## Production release (current)

### Product (browser app)
- [x] Next.js app: sign-in, assessment list/history, new assessment (live/demo), identity and
      scope confirmation, progress with collection steps, usage ledger, cancel, resume, re-run
- [x] Evidence view with provenance; findings beside cited evidence; accept / reject / edit;
      outcome change; approve exact version + hash; export; current / superseded / invalid
      reports with reasons; internal records separate; "Check a report file"
- [x] Settings: per-run and monthly limits, live on/off, members and roles, presence-only
      server configuration, activity audit
- [x] States: empty, missing credentials, live disabled, running (auto-refresh), stuck job,
      failed, partial, cancelled, identity ambiguous, no-action, insufficient evidence,
      invalid findings (validator notes), approval invalidated, stale
- [x] Unsupported business models refused at creation ("other" journey)
- [x] Browser walkthrough of the demo journey, mobile-width and print styles (see record);
      repeated on the merged single-page UI
- [~] Mobile checked by forcing small-screen CSS in a desktop window; not on a real device

### Platform
- [x] Postgres storage (PGlite locally), append-only migrations with advisory lock
- [x] Server-side authorization from session + membership; roles; cross-workspace = not found
- [x] Supabase Auth (password, sign-in link) in hosted mode; local mode has one built-in
      reviewer and no sign-in (refused in production; dev server bound to 127.0.0.1)
- [x] Production config refusal (database, Supabase Auth, allowlist, worker secret, app URL),
      logged by name once
- [x] Durable job queue: leases, heartbeats, yield/resume, backoff, cancel, maintenance
      (stale reservations, evidence expiry → stale)
- [x] Worker triggers: after() from actions, `/api/worker/tick` (sync or async, bearer),
      `npm run worker`; Supabase pg_cron schedule template
- [x] Health endpoint (DB, migration; presence-only config with bearer)
- [x] Redacted JSON logs
- [ ] Error-monitoring service (none configured; logs and in-app job state only)
- [ ] Backup/restore exercised against a hosted database (procedure documented, not run)

### Live research
- [x] Firecrawl (map + scrape), PageSpeed, DataForSEO identity lookup, Anthropic analyst /
      critic / reviser: fixed origins, manual redirects, byte caps, timeouts, retries,
      cancellation, key isolation, schema-validated responses
- [x] Spend ledger: reserve worst case → settle reported cost; per-run and monthly caps;
      interrupted calls settled at worst case
- [x] Bounded follow-up research: one planner call, ≤ 2 same-site links from collected pages,
      validated by code, no second round
- [x] Live model instructions carry the validator rules; specs 0.2-draft
- [-] Search-visibility evidence (ranking for a service phrase) deferred: DataForSEO is used
      for identity candidates only
- [ ] **Budgeted live end-to-end run** (needs the owner's provider keys)
- [ ] Fixed-evidence model eval against the live model (`npm run eval:fixed`; needs a key)

### Evaluation
- [x] Five evaluation layers defined (`evals/README.md`)
- [x] Proposed public-data set: 20 dev/holdout slots by business family (`evals/proposed-set.json`)
- [x] Fixed-evidence eval harness (dry run verified with the stub)
- [ ] Owner fills dev and holdout slots with real businesses (private records)
- [ ] Source-checking pass that drafts provisional references, and an in-app view of them
- [ ] Human review of results; any commercial-value evidence

### Release
- [x] Reproducible build (`npm ci`, `npm run build`), env template, runbook (deploy,
      migrate, worker schedule, health, smoke test, backup/restore, rollback, costs)
- [x] `npm audit`: 0 advisories (no forced upgrades)
- [ ] Owner approval of the specific deployment (accounts, URL, plan terms and costs,
      migration), then deploy, migrate, schedule the worker, and run the smoke test
