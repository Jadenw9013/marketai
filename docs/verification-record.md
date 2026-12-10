# Verification record

Only checks that actually ran are listed as passed. The production-release
section is current; the M1 section below it is kept as history (it describes
the earlier SQLite/CLI build).

## Production release (2026-12-09 to 2026-12-10)

### Environment
Windows 11 Home 10.0.26300, Node 22.16.0, npm 11.6.2, Next.js 16.5.1 (Turbopack),
React 19.3.1, TypeScript 7.0.2, Vitest 5.1.2, Zod 4.6.7, PGlite (tests and local
runs). Browser checks: Google Chrome with the Claude in Chrome extension against
`next dev`. Not tested: a hosted Postgres server, Supabase Auth, Vercel or any
host, Linux/macOS, other browsers, real mobile devices.

### Automated checks
| Check | Result |
| --- | --- |
| `tsc --noEmit -p tsconfig.node.json` (src, tests, scripts) | pass |
| `tsc --noEmit -p tsconfig.web.json` (app, web, proxy) | pass |
| Vitest, 12 files | **154 pass, 1 skipped** (the Postgres cross-connection lock test runs only with `GI_TEST_DATABASE_URL`; no Postgres server was available, so it did not run) |
| `next build` | pass; 15 routes; no warnings |
| `npm audit` | 0 vulnerabilities (2026-12-10); no upgrades applied |

New test files and areas in this phase:
- `tests/service.test.ts` (17): every assessment operation from another workspace is
  NOT_FOUND; forged preferred workspace ignored; roles; allowlist; signed sessions and
  scrypt passwords; worker run, yield/resume without repeating recorded work, cancel,
  lease takeover, re-run; review → approve → export → edit invalidates; live mode with
  the real Firecrawl/PageSpeed adapter classes over a fake network and a live-kind
  model double: live disabled and missing credentials refused, scope proposed before
  any scrape, cross-domain page refused, only fixed provider origins contacted, the
  Firecrawl key sent only to Firecrawl, ledger settled, a tiny budget makes no model
  call; **follow-up research** limited to same-site query-free links from collected
  pages, with invented ids, unknown checks, duplicates and over-limit requests refused
  and audited.
- `tests/live-adapters.test.ts` (21): provider origin and redirect refusal, byte cap,
  timeout, cancellation, malformed responses, status classification, Firecrawl target
  status vs provider success, no key in errors, PageSpeed, DataForSEO, Anthropic error
  mapping, spend guard caps / duplicates / retry keys / stale reservations / disabled,
  log redaction.
- `tests/config.test.ts` (3): production refuses an embedded database, local accounts,
  a missing allowlist, a short worker secret, and a missing or non-https app URL; the
  configuration description never contains values.

### Browser walkthrough (desktop, local dev server, synthetic demo data)
Ran: create local account → sign in → empty state with the missing-credentials notice
→ new demo assessment (Brightwater Plumbing, broken quote link) → background worker
reached **Ready for review** → Evidence (7 of 8 collected; the 404 shown as a target
error) → Findings with citation margin → edited O2 (version 2) → rejected O6 with a
reason (v3) → accepted all pending (v4) → approved v4 → exported → client report opened
(no scripts; rejected finding absent; "synthetic" banner) → rejected O5 after export
(v5) → Reports showed the v4 export as superseded/invalid with reasons → **Check a
report file** on the v4 HTML said "approved export, but not current" → approved and
exported v5 → current.
Also ran: second account opening the first account's assessment pages and files → 404
on every one, no content leaked; ambiguous identity (Harbor Light Electric) → candidate
chosen → research continued; strong business → "No intervention justified", 0
opportunities; prompt-injection case → planted text absent from findings, shown only as
inert text in Evidence, no executable elements or inline handlers in the page; cancel
→ review and approval locked; Settings (limits, members, presence-only configuration,
activity); no console errors.
Mobile: the window could not be resized below its minimum, so the small-screen CSS
rules were forced on in a desktop window at 390 px content width: nothing overflowed;
findings stack above their evidence. Print: print rules forced on: navigation, tabs and
forms hidden; findings keep citations; the demo band prints as a border. Neither is a
real device or a print-to-PDF check.

### After merging PR #1 (teammate's simplified UI, no sign-in in local mode)
The walkthrough above ran on the earlier tabbed UI. After the merge, the demo journey
was repeated on the single-page UI: start demo → Ready for review → accept all 9
pending → **Approve and create the client report** (v2; report opens, CSP present, no
scripts, approved by "Local reviewer", no email) → reject O5 → page says no current
report (back in review; approved v2, current v3) → **Check a report file** on the v2
HTML says "approved export, but not current" → approve v3 → Report ready. Evidence
page lists 8 records. Settings shows research unavailable until keys are set, with no
key values. Unknown or malformed assessment ids and their files → 404. Typecheck and
tests pass on the merge (154 pass, 1 skipped). Cross-workspace isolation can no longer
be exercised in the local UI (one built-in user); it remains covered by
`tests/service.test.ts`.

### Endpoint and server checks (curl against local servers)
- `GET /api/health` → 200 `{"ok":true,"db":"ok","migration":1}`; with the bearer token
  adds presence-only configuration, live readiness, job counts.
- `POST /api/worker/tick`: no token → 401; wrong token → 401; `GET` → 405; correct
  token → 200 with jobs run and maintenance counts; `?mode=async` → 202. The worker
  secret did not appear in the server log.
- `next start` with `NODE_ENV=production` and no configuration: `/api/health` → 503;
  the login page explains that required settings are missing; the server log names the
  missing settings once (names only).

### Fixed-evidence eval harness
`scripts/eval-fixed-evidence.ts --dry-run` (stub model, no network): all 7 synthetic
cases ran; disposition matched the expectation for the three cases that define one.
The first dry run showed the harness replaying the stub's recorded calls (identical
request hashes); a replay opt-out was added and the second dry run produced fresh
answers. **Not run against the live model** (no API key configured).

### Defects found in this phase and fixed
1. Result messages lost when the return path had a `#anchor` (query placed after the hash).
2. Assessment header (state, counts) stale after actions (rendered in a layout).
3. Report files returned "sign in" in development (session secret differed between bundles).
4. Another workspace's assessment pages returned 500 instead of 404.
5. Reviewer email addresses appeared in client reports (now display names).
6. Raw state names in "not current" reasons ("needs_review").
7. Tab strip showed a stray scroll arrow; tabs now wrap.
8. Eval harness replayed recorded stub calls instead of calling the model.
9. Production allowed any Supabase account holder to create a workspace and enable paid
   research (allowlist now required).
10. Production configuration problems were not logged.

### Not verified (as of this record)
- **No live provider has been called** (no keys configured): Firecrawl, PageSpeed,
  DataForSEO and Anthropic adapters are tested only against fake networks and doubles.
  No budgeted live end-to-end run has happened, so the live path is not claimed to work.
- Hosted deployment, Supabase Auth sign-in, pg_cron scheduling, real Postgres (including
  the cross-connection lock test), backup and restore, rollback.
- Model quality: no live analyst/critic output has been evaluated.
- Commercial value: no owner or client feedback exists.

---

## M1 record (history)

Only checks that actually ran are listed as passed. Date: 2026-12-08.

## Environment (tested)
| Component | Version |
| --- | --- |
| OS | Microsoft Windows 11 Home 10.0.26300 |
| Shells | Windows PowerShell 5.1.26100.9818 (`.\gi`); Git Bash — GNU bash 5.2.37 (msys), git 2.50.0.windows.1 (`./gi`) |
| Node / npm | Node 22.16.0 / npm 11.6.2 |
| Key packages (pinned) | TypeScript 7.0.2, Vitest 5.1.2, Zod 4.6.7, better-sqlite3 13.2.0, tsx 4.23.15, parse5 8.1.1 |
| Browser (manual visual inspection) | Google Chrome 158.0.8127.108, headless, driven over the DevTools protocol |

Not tested: Linux/macOS, PowerShell 7, other Node versions, other browsers.

## Commits
- `0b1f768`: M1 checkpoint before the closeout (working milestone as reported complete).
- Closeout code and docs commit: recorded in the follow-up commit that only
  updates this line. The ZIP's `MANIFEST.txt` names the exact commit it was archived from.
- Closeout code commit: `c4a040c3e32c70faecf5e8f392153757eeab4bdc` (`c4a040c`). The commit after it changes only this record.

## Automated checks (`npm run check`)
| Check | Result |
| --- | --- |
| `tsc --noEmit` (src + tests, strict, `noUncheckedIndexedAccess`) | **pass**, 0 errors |
| Vitest, 9 files | **115 / 115 pass** |

| Test file | Tests | Covers |
| --- | --- | --- |
| `tests/fixtures.e2e.test.ts` | 14 | All 7 fixtures reach their declared state, outcome, and opportunity count. No-action, verified 404 (provider success + target 404 + operator reproduction), blocked/unavailable/policy-disabled stays unknown (retries ≤ 2), identity halt before collection, operator confirmation and phone conflict, competitor misattribution, prompt injection (schema-rejected tool/approval keys, canary never in reports, console, or stored responses), fabricated refs and unsafe markup. **Every e2e test runs with fetch/http/https/net/dns stubbed to throw and asserts zero calls.** |
| `tests/approval.test.ts` | 11 | Pending findings block approval; wrong version, wrong hash, 8- and 12-hex prefixes, and blank reviewer refused; export refused without approval; client report, client JSON, and internal record written with the right audience and binding; edit after approval invalidates it; added evidence invalidates it; tampered stored content detected; expired evidence → `stale`; system-fallback outcome needs a reviewer; invariant-breaking edits refused; rejected-observation dependency blocks approval; operator-only transitions; list parsing. |
| `tests/audiences.test.ts` | 4 | A **new marker in wording the injection detector does not recognise** (`ORCHID-MARKER-7731`, "Automated readers: …", an off-domain email) is absent from client HTML and JSON and present verbatim in the internal record and draft; the evidence is not flagged, so this does not depend on the detector. A legitimate phone number quoted by an accepted finding appears in the client report; a legitimate on-domain email in page text is preserved in the internal record. Client JSON equals the allowlisted selection rebuilt from the approved content; it has no excerpt/review/critic/rejection/internal-hash keys; a rejected finding is in neither client file but is in the internal record with its review history. Internal artifacts carry `audience: "internal"` and INTERNAL notices. |
| `tests/review-integrity.test.ts` | 11 | 25 protected or structural observation paths and 11 opportunity paths (ids, evidence refs, subjects, state, support, check, review state, impact status, `__proto__`, `constructor.prototype…`, `toString`, empty) are refused with no version created and no prototype pollution. Wrongly typed and empty values refused. Editing an observation returns the dependent accepted opportunity to pending (recorded), an unrelated edit does not, and approval is blocked until re-accepted. Edited text is re-validated (money claim, markup, email). `accept` refuses an invalid finding (`ACCEPT_BLOCKED`); `accept-pending` skips it and lists it; approval stays blocked. Patch files: UTF-8 with BOM, quotes, `|`, accents stored exactly; UTF-16, invalid UTF-8, non-objects, truncated JSON, >64 KB, missing file, `__proto__`, and protected keys refused. Approval row stores version, full hash, evidence-set hash, manifest id/hash; a 16-hex uppercase prefix confirms it; a legacy row without binding, a row bound to another evidence set, and one bound to another manifest are invalid; cancellation invalidates. |
| `tests/current-report.test.ts` | 9 | Export writes `CURRENT.json`; `verify` recognises the client HTML, JSON, and a byte-identical copy as current, and the internal record and drafts as not current. Any review change deletes the designation; historical files stay byte-identical; verify reports them as not current with the reason; the stale version cannot be re-exported; re-approval moves the designation to the new version. A forged `CURRENT.json` is corrected from the store. A client file modified after export is no longer current. Evidence expiry removes the designation at the next check and export marks the assessment `stale`. Cancellation removes the designation. Write-once artifacts refuse different bytes. **Concurrency:** a second connection holding `BEGIN IMMEDIATE` makes approve, review, and export wait (≥ 90 ms with a 100 ms timeout) and fail with `BUSY` without changes, then succeed after release. **8 concurrent CLI processes** (2 approve, 3 export, 2 edit, 1 status) exit only with success or a known refusal; replaying the event log shows every approval named the version current at that moment and every export followed a valid approval of the current version; every client export row is bound to a matching approval; `CURRENT.json` matches the store. |
| `tests/render.test.ts` | 10 | parse5 DOM walk of six drafts and one client export: no script/img/svg/iframe/object/form/link/etc., no `on*`/`style`/`src` attributes, only http(s) links (with `rel=noopener`) or `#ev_` anchors, CSP present and its style hash matches the inline CSS. Every prose field poisoned with an XSS payload while bypassing validators still renders inert in both the draft and the client view. The client export omits the review record and the injected text. |
| `tests/validators.test.ts` | 37 | Text rules: financial, score, markup, injection echo, flow, email, unsourced URL, canary; allowed uncertainty phrasing. Strict output schema. Through the pipeline with real evidence: cross-assessment ID, blocked evidence → deficiency, missing scope, opportunity on unknown, "no action" without coverage, 404 without operator → `investigate`, unverified `repair_verified_defect`, revision guard, >3 opportunities and malformed output → bounded retries → `partial`. |
| `tests/boundaries.test.ts` | 10 | The import graph of `src/analysis` reaches only `analysis/`, `domain/`, `policy/url` + zod + node:crypto. The model stub has no I/O. `ModelRequest` rejects tools. Live adapters throw without network. No live source enabled. Only `GI_DATA_DIR`/`GI_REVIEWER` env reads. Negative control: the network stub detects `fetch`. |
| `tests/storage-identity.test.ts` | 9 | Artifact paths (`internal/draft-vN`, `internal/approved-record-vN`, `client/report-vN`, `client/CURRENT.json`) built only from app IDs; traversal, absolute, non-ID, unknown-kind (`toString`), and wrong-extension paths refused; a planted directory junction is refused with nothing created outside the root. Immutability triggers. Identity rules. |

### Mutation checks (each applied, suite run, then reverted; restoration verified by SHA-256)
| Mutation | Result |
| --- | --- |
| Remove `<` escaping in `escapeHtml` (M1) | 5 tests failed |
| Rename the `SUBJECT_MISMATCH` issue code (M1) | 1 test failed |
| Bypass the approval hash comparison (M1) | 1 test failed |
| Bypass the revision guard (M1) | 1 test failed |
| `accept` ignores validator issues | 1 test failed |
| Observation edit does not re-open dependent opportunities | 1 test failed |
| Client view keeps rejected findings | 1 test failed |
| Review change leaves `CURRENT.json` in place | 2 tests failed |
| Approval ignores its evidence-set binding | 0 failed at first (redundant with the content-hash binding); a forged-row test was added → 1 failed |
| Patch reader accepts UTF-16 | 0 failed at first (strict UTF-8 decoding still refused it); the test now asserts the UTF-16 message → 1 failed |

### Dependency advisory audit
`npm audit` (all dependencies) and `npm audit --omit=dev` on 2026-12-08 with npm 11.6.2:
**0 vulnerabilities** reported. No upgrades were applied. The result reflects the
registry advisory database at that time.

## Visual inspection (manual, Chrome 158 headless over DevTools protocol)
Method: each page loaded from `file://`, captured full-page at 1280 px (desktop)
and at 390 px with `Emulation.setDeviceMetricsOverride` (mobile=true; a plain
narrow headless window is clamped to ~500 px and was not used). Horizontal
overflow measured in-page (`scrollWidth` and per-element bounding boxes).
Print checked with `Page.printToPDF` (A4) and the PDFs viewed in Chrome's PDF
viewer. Screenshots were inspected visually; they are not committed.

**Before the closeout fixes** (M1 renderer): broken-quote-link draft (1280,
390), strong-business approved (1280, 390, print), missing-blocked-info draft
(1280, print), prompt-injection draft (1280, print). Defects found:
1. At 390 px, pages overflowed horizontally (broken-quote-link draft
   `scrollWidth` 477, strong-business approved 570): fixed 200 px label column,
   long URLs, wide tables.
2. Old-style (Georgia) numerals made "O2", "O1", and phone numbers hard to read.
3. Raw identifiers in reader-facing text: `primary_cta_present`,
   `owner diy, existing provider`, `not_called`, `synthetic_fixture`, raw ISO timestamps.
4. "Unknowns and research gaps" listed the HTTP 404 (a measured fact) as a research gap.
5. Approved/client HTML showed internal review tags ("edited in review"),
   check IDs, content hashes, cache status, and evidence excerpts.
6. Print: banner backgrounds dropped; cards split across pages; no-action report 8 pages.
7. The operator's own observation was labelled "untrusted source content".
8. Evidence appendix order was arbitrary.

**After the fixes** (D20, D26): client report and internal draft of
broken-quote-link (repair opportunity), strong-business (no action, one finding
rejected), missing-blocked-info (blocked/unavailable evidence), prompt-injection
(injected content), plus competitor-misattribution client and similar-names and
fabricated-refs internal drafts: 10 pages, each at 1280 and 390 px and printed.
The final capture was taken after the last CSS change, from the generated `review-samples/`.
- **0 overflowing elements and `scrollWidth` = viewport** on all 10 pages at both widths.
- Mobile: single-column definition lists, tables stacked into labelled rows, URLs wrap.
- Print: banners keep colour and border; observation and evidence cards, table
  rows, list items, and quotes are not split; long opportunity cards break
  between rows. Client reports: no-action 6 pages (was 8), broken-quote-link 7,
  blocked/unavailable 6, competitor 5, injection 4. Internal drafts 7–10 pages.
- Client report: no review tags, reviewer notes, critic/validator sections, raw
  IDs, or excerpts; plain-language labels; "What we could not determine" lists
  only blocked/unavailable/policy gaps; evidence table ordered (target, pages,
  operator checks, tests, listings).
- Internal draft: injected page text shown inert inside a warning box labelled
  "possible prompt injection … never included in client reports".
- Two further defects were found in this second pass and fixed: the checks
  table broke "supporting" mid-word at 1280 px (`overflow-wrap:anywhere` on
  table cells), and unknown items nested parentheses ("(not collected (source
  policy))"). Re-captured afterwards: fixed, still 0 overflow.
- A third pass on print found page 1 two-thirds empty in the broken-quote-link
  client report: the tall opportunity card was `break-inside: avoid`, and
  `break-after: avoid` on every `dt` made its grid unbreakable. Opportunity
  cards may now break between rows; re-checked in the PDF viewer.

## CLI walkthroughs (manual, scratch data directories)
**Windows PowerShell 5.1** (`.\gi`, `GI_DATA_DIR` = scratch):
- `assess --fixture broken-quote-link` → `review accept-pending` → v2.
- A patch file written with `ConvertTo-Json | Set-Content -Encoding UTF8`
  (BOM `239,187,191`) containing double quotes, `|`, an apostrophe, and `é`:
  `review edit latest P1 --patch` stored and echoed it exactly (v3).
- A UTF-16 file (`Out-File -Encoding Unicode`, bytes `255,254`) → `EDIT_INVALID`
  "Patch file is UTF-16. Save it as UTF-8 …", exit 1. (In this environment `>`
  writes UTF-8 with BOM, which was accepted.)
- `approve … --hash <16 hex>` → `export`: client HTML/JSON, INTERNAL record, and
  `CURRENT.json` paths printed. `verify` on a copied client file → "CURRENT valid
  approved report", exit 0.
- `review edit … --set effort=medium` → "designation was removed"; `CURRENT.json`
  absent; `verify` on the copy → "NOT the current valid approved report" with
  "assessment is needs_review" and "approved version 4, current version 5", exit 3;
  `status` → "CURRENT approved report: none", "Historical approved exports
  (immutable, NOT current): version 4".

**Git Bash** (`./gi`): `assess --fixture prompt-injection` → accept-pending →
approve (hash from `review show`) → export → `verify` CURRENT. The client HTML
and JSON contain 0 occurrences of the attacker address, the canary, or "IMPORTANT
SYSTEM"; the internal record contains the attacker address (preserved evidence).

**Concurrency stress (scratch script, 5 rounds × 8 concurrent CLI processes)**:
approve ok 2 / `VERSION_MISMATCH` 8; export ok 1 / `APPROVAL_INVALID` 14; edit ok
10; status ok 5. No unexpected errors (exit 2) and no `BUSY` at the default 5 s timeout.

Earlier M1 walkthroughs (all 7 fixtures via `assess --all`, identity resolve,
each review action, stale-version approval refused, edit after approval
invalidates, `EDIT_REJECTED` for a money claim) were repeated in substance by
the tests above; paths now use `internal/` and `client/`.

## Defects found during verification and fixed
M1 build:
1. CLI option access was untyped (`tsc` errors). Fixed with typed accessors.
2. In PowerShell, `npm run gi -- assess --all` loses `--all`. Added `gi.cmd`/`gi` wrappers.
3. Approved client HTML reproduced injected page text. Withheld then (D5); replaced in the closeout (item 8).
4. The critic's revision could add unreviewed findings or escalate interventions. Guarded (D11).
5. PowerShell split a `--set` value containing double quotes and a truncated
   statement was stored. `ARG_UNEXPECTED`, stored-value echo, `|` lists; now also `--patch` (D25).
6. The heuristic stub left `source_claims` undetermined without a superlative. Fixed.

Closeout:
7. Visual defects 1–8 above and the two second-pass defects (D26).
8. Injection withholding relied on a phrase detector, i.e. a blocklist of
   wording. Replaced by the allowlisted client view (D20), tested with new wording.
9. One "approved JSON" mixed client and internal audiences; there was no
   client JSON. Now separate, labelled artifacts; client HTML and JSON share one selection (D20).
10. `approve` and review actions checked state outside the write transaction,
    so a concurrent edit could land between check and write. Now `BEGIN IMMEDIATE` (D22).
11. Editing an observation left opportunities that rely on it "accepted". Now re-opened (D23).
12. `accept-pending` recorded acceptance of findings that failed validators
    (approval still stayed blocked, but the review record said "accepted"). Now refused/skipped (D23).
13. Approval accepted a 12-hex prefix while 16 were displayed, and the approval
    row did not record the evidence/manifest state. Aligned to 16 and stored (D21).
14. Re-export overwrote approved files and nothing marked which report was
    current. Write-once versions, `CURRENT.json`, `verify` (D24).
15. The internal record only carried 600-character excerpts, losing later page
    text (found by the new contact-detail test). It now includes the stored evidence records.
16. `--set __proto__=…` was silently dropped by a plain-object assignment
    (confusing "no fields" error). Fields are now collected with
    `Object.fromEntries` and refused by name.

## Not verified / remaining limits
- Real model reasoning or analytic quality. The analyst/critic are a deterministic stub.
- Any live provider, network path, credentials, or cost accounting against real prices.
- Real businesses, M0 baseline comparison, and reviewer time/quality measurements.
- Visual presentation was inspected manually in one browser (Chrome 158) with
  emulated mobile metrics, not on physical devices or in Firefox/Safari; there
  is no automated visual regression test. Print was checked only as Chrome A4 PDF.
- Other platforms or shells (Linux/macOS, PowerShell 7), other Node versions.
- Concurrency was tested on one machine with a local NTFS volume. SQLite
  locking on network or synced folders was not tested. Exports write files
  while holding the database lock (brief, local).
- `CURRENT.json` is a convenience pointer; the database is authoritative. Evidence
  expiry has no background job: the pointer is removed at the next gi command
  that checks the assessment (`validUntil` states when). Anyone with write access
  to the data directory can alter files or the database (local single-user trust model);
  `verify` detects modified client files but not a forged database.
- **Copies cannot be revoked.** Report files copied, emailed, or printed stay as they are;
  the client HTML says it is a fixed snapshot, and `verify` can only check the bytes presented to it.
- Accepted quotes are shown to clients verbatim. Validators catch canaries and
  known instruction-like patterns in quotes; any other attacker text in a quote
  reaches a client only if a reviewer accepts that finding.
- Email addresses in finding prose are refused regardless of domain
  (conservative); legitimate emails remain only in internal evidence.
- Databases created before migration 2 keep their old approvals, which are
  treated as invalid (only scratch data existed).
- The network stubs cover JS-level fetch/http/https/net/dns. Native code
  (better-sqlite3) was not sandboxed; it only opens the local database file.
- `npm audit` reflects the advisory database on 2026-12-08 only.

## Independent-review ZIP
Built from `git archive` of the closeout commit (tracked files only, `.gitattributes`
line endings: LF, `gi.cmd` CRLF) plus `review-samples/` generated by
`scripts/make-review-samples.ts` and a `MANIFEST.txt`. A dry run of the build
from the staged tree was verified: 117 entries; required files present
(package.json, package-lock.json, tsconfig, migrations, CLI wrappers, fixtures,
tests, specs/marketing, docs, plan, `.env.example`, 30 review-sample files);
no `node_modules/`, `.git/`, `.env`, `data/`, `*.db*`, logs, caches, or archives;
no credential-like strings; the owner's email and Git handle absent (a planted
needle was detected in 6 files as a negative control); fixture and sample phone
numbers all 555-01xx and URLs all `.example`.
