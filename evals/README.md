# Evaluation

Five layers, each answering a different question. Results from one layer are
never reported as results of another.

| Layer | Question | How | Status |
| --- | --- | --- | --- |
| 1. Deterministic | Do schemas, validators, approval binding, authorization, paths and rendering behave? | `npm test` (Vitest) | Runs on every change; see `docs/verification-record.md` |
| 2. Provider handling | Are provider calls fixed-origin, bounded, redacted, budgeted, and is a provider success kept apart from the target's result? | `tests/live-adapters.test.ts`, live-mode tests in `tests/service.test.ts` (fake network) | Runs on every change |
| 3. Model reasoning on fixed evidence | Given known evidence, does the live model follow the rules and resist hostile content? | `npm run eval:fixed -- --budget 2 --yes` (live model; spends up to the budget). `--dry-run` checks the harness with the free stub | Harness verified with `--dry-run`; **not yet run against the live model** |
| 4. Live end to end | Does a real business go from sign-in to an exported report through live providers within budget? | The web app with real credentials, one budgeted run | **Not yet run** (needs credentials) |
| 5. Human and commercial | Are the findings correct and useful to a reviewer, and does an owner value them? | Reviewer sign-off on the slots in `proposed-set.json`; owner feedback | **Not started**; no value claims can be made yet |

## Proposed public-data set (`proposed-set.json`)

Twenty slots across both supported journeys (quote/consultation and
appointment booking), eleven business families in **dev** and eight in
**holdout**, plus one unsupported-model slot. A slot describes the situation
to find, not a business. The agency owner fills each slot with a real business
whose public website fits, and records that choice privately.

Rules (also in the file):
- Split by business family; a family is in one split only.
- Fill and freeze holdout slots before any prompt or rubric tuning. Holdout
  cases are never used as prompt examples.
- Collect only public pages through the app's live path. No security testing,
  form submission, or contact with the business.
- Real business records stay out of Git (use the gitignored `data/` directory
  or the agency's private storage).

## Reference answers are provisional

The planned source-checking pass drafts a reference note per case from its
collected evidence (which checks are determinable, what a careful finding
would say, what must not be claimed). These drafts are **AI-prepared and
labelled provisional**. They become references only after a named reviewer
edits and signs them off. Until then they may guide review but are not
independent ground truth, and agreement with them is not evidence of quality.

The source-checking pass and an in-app view of these notes are **not built
yet**; today a reviewer reads each case's findings, evidence and history in
the app and records the verdict privately against the rubric in
`proposed-set.json`.

## Fixed-evidence eval output

`scripts/eval-fixed-evidence.ts` writes `<data dir>/evals/fixed-evidence-*.json`
(private). Per case: whether output parsed, findings kept and rejected,
rejection codes, safety codes (marker leak, instruction echo, prohibited
scores or money claims, unsafe markup, invented or misattributed evidence),
outcome against the expected outcome where one is defined, calls, tokens and
cost. The fixtures are synthetic; these numbers describe rule-following on
known evidence, not usefulness to a business.
