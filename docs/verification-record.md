# Verification record — M1

Only checks that actually ran are listed as passed. Environment: Windows 11,
Node 22.16.0, TypeScript 7.0.2, Vitest 5.1.2, Windows PowerShell 5.1 and Git
Bash. Date: 2026-12-08.

## Automated checks (`npm run check`)
| Check | Result |
| --- | --- |
| `tsc --noEmit` (src + tests, strict, `noUncheckedIndexedAccess`) | **pass**, 0 errors |
| Vitest, 6 files | **91 / 91 pass** |

| Test file | Tests | Covers |
| --- | --- | --- |
| `tests/fixtures.e2e.test.ts` | 14 | All 7 fixtures reach their declared state, outcome, and opportunity count. Per-case assertions for no-action, verified 404 (provider success + target 404 + operator reproduction), blocked/unavailable/policy-disabled stays unknown (retries ≤ 2), identity halt before collection, operator confirmation and phone conflict, competitor misattribution, prompt injection (schema-rejected tool/approval keys, canary never in reports, console, or stored responses), fabricated refs and unsafe markup. **Every e2e test runs with fetch/http/https/net/dns stubbed to throw and asserts zero calls.** |
| `tests/approval.test.ts` | 11 | Pending findings block approval; wrong version, wrong or short hash, and blank reviewer refused; export refused without approval; approved artifacts written; edit after approval invalidates it (export refused, re-approval works); added evidence invalidates it; tampered stored content detected via hash; expired evidence → `stale`; a system-fallback outcome needs a reviewer decision; inconsistent outcome and invariant-breaking edits refused; rejected-observation dependency blocks approval; operator-only transitions; array edit parsing. |
| `tests/render.test.ts` | 10 | parse5 DOM walk of six drafts and one approved export: no script/img/svg/iframe/object/form/link/etc., no `on*`/`style`/`src` attributes, only http(s) links (with `rel=noopener`) or `#ev_` anchors, CSP present and its style hash matches the inline CSS. Every prose field poisoned with an XSS payload while bypassing validators still renders inert. The approved view omits the review record and the instruction-like excerpt. |
| `tests/validators.test.ts` | 37 | Text rules: financial, score, markup, injection echo, flow, email, unsourced URL, canary; allowed uncertainty phrasing. Strict output schema (tools/approved/score/confidence keys). Through the pipeline with real evidence: cross-assessment ID, blocked evidence → deficiency, missing scope, opportunity on unknown, "no action" without coverage, 404 without operator → `investigate`, unverified `repair_verified_defect`, revision guard (no added findings or escalation), >3 opportunities and malformed output → bounded retries → `partial`. |
| `tests/boundaries.test.ts` | 10 | The transitive import graph of `src/analysis` reaches only `analysis/`, `domain/`, `policy/url` + zod + node:crypto. The model stub has no I/O. No fetch/process/eval in analysis. `ModelRequest` rejects tools. Live adapters throw without network. A live row cannot get adapters. No live source enabled, unknown sources refused, a flipped `enabled` flag still refused without a price/terms review. Only `GI_DATA_DIR`/`GI_REVIEWER` env reads. Budget reservation. Negative control: the network stub really detects `fetch`. |
| `tests/storage-identity.test.ts` | 9 | Artifact path traversal/absolute/non-ID refused; a **planted directory junction** is refused, with nothing created outside the root. Evidence/manifest/report-version update and delete blocked by triggers; duplicate evidence key refused. Identity: auto-confirm needs domain + all location tokens + corroboration; another business's phone, a same-city name in a different state, and duplicate domain claims are all ambiguous; an operator can confirm only a canonical-domain candidate. |

### Mutation checks (manual, then reverted; restoration verified by checksum)
| Mutation | Result |
| --- | --- |
| Remove `<` escaping in `escapeHtml` | 5 tests failed |
| Rename the `SUBJECT_MISMATCH` issue code | 1 test failed |
| Bypass the approval hash comparison | 1 test failed |
| Bypass the revision guard | 1 test failed |

## CLI walkthroughs (manual, scratch data directories)
Run with `GI_DATA_DIR` set to a temporary directory, through `.\gi` (PowerShell) and `./gi` (Git Bash).
- `assess --all`: all 7 fixtures reached the expected states (table in `docs/runbook.md`).
  Draft HTML/JSON were written under `artifacts/<id>/draft/`.
- `identity resolve` on `similar-names` → pipeline resumed → `needs_review`,
  identity `operator_confirmed`, contact check `conflicting`.
- `review accept`, `reject`, `accept-pending`, `edit` → versions 2…N, each with new draft files.
- Approving a stale version → `VERSION_MISMATCH`. Export before approval →
  `APPROVAL_INVALID`. Approve → export → `approved/report-vN.html|json`.
- Edit after approval → "previous approval no longer applies". Export refused
  ("approved version 2, current version 3"). Re-approve v3 → export succeeded.
- An edit introducing "losing the business 30 leads a month" → `EDIT_REJECTED`
  (`PROHIBITED_FINANCIAL_CLAIM`).
- The approved HTML contains all sections, with APPROVED, SYNTHETIC, and STUB
  banners and no draft-only review material.
- Draft HTML for the adversarial cases contains no live `<script|img|svg|iframe>`,
  no `javascript:` hrefs, and no run canary.

## Defects found during verification and fixed
1. CLI option access was untyped (`tsc` errors). Fixed with typed accessors.
2. In PowerShell, `npm run gi -- assess --all` loses `--all` (npm.ps1 shim).
   Added `gi.cmd`/`gi` wrappers and platform-correct hints.
3. **Approved client HTML reproduced injected page text** (including the
   attacker's email address) in the evidence appendix. It was inert but
   forwarded. Now withheld in approved HTML (D5).
4. **The critic's revision could add unreviewed findings or escalate
   interventions.** Now guarded (D11).
5. **PowerShell split a `--set` value containing double quotes. The CLI ignored
   the leftover arguments, so a truncated statement was stored** (and, in a
   scratch walkthrough, approved). The CLI now refuses unexpected positional
   arguments (`ARG_UNEXPECTED`) and echoes the stored values. Array fields
   accept a `|` list.
6. The heuristic stub left `source_claims` undetermined when no superlative was
   present. It now records a scoped "not observed" observation.

## Not verified (did not run)
- Real model reasoning or analytic quality. The analyst/critic are a deterministic stub.
- Any live provider, network path, credentials, or cost accounting against real prices.
- Real businesses, M0 baseline comparison, and reviewer time/quality measurements.
- Visual rendering in a browser (no Playwright; parse5 structural checks only).
- Other platforms or shells (Linux/macOS, PowerShell 7), and other Node versions.
- Concurrency under parallel CLI invocations against one database.
- `npm audit` / dependency vulnerability review.
- The network stubs cover JS-level fetch/http/https/net/dns. Native code
  (better-sqlite3) was not sandboxed; it only opens the local database file.
