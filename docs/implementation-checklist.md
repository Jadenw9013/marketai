# Implementation checklist

Status key: `[ ]` not started · `[~]` partial · `[x]` done and tested · `[-]` deliberately deferred
Evidence for `[x]` items: `docs/verification-record.md`.

## M0 — baseline and data contract (business validation; not blocking M1 code)
- [ ] Five manually researched real examples in a fixed report format (needs Jaden)
- [ ] Baseline time/quality from existing audit output + manual judgment (needs Jaden)
- [ ] List of valuable findings the baseline misses (needs Jaden)
- [~] Business, evidence, opportunity, report schemas: implemented and tested for M1;
      **not yet checked against real examples**
- [~] Source-policy manifest (`config/source-policies.json`): every live source disabled,
      terms/retention/prices unreviewed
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

## Next (M2 prerequisites, all need Jaden)
- [ ] Review provider terms, retention, and prices; then enable sources one at a time
- [ ] Supply credentials outside Git; set run budgets
- [ ] Pick the first real business and journey (after M0)
