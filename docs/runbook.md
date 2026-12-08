# Runbook (M1, fixture mode)

Everything runs locally with no API keys, network, or paid services. Live mode
is disabled in code.

## Setup
```powershell
npm ci            # Node 22.12+ (see .nvmrc)
npm run check     # typecheck + tests
```

## Invoking the CLI
| Shell | Form |
| --- | --- |
| PowerShell / cmd | `.\gi <command> …` |
| Git Bash / macOS / Linux | `./gi <command> …` |
| Any (npm) | `npm.cmd run gi -- <command> …` on Windows, `npm run gi -- <command> …` elsewhere |

In PowerShell, `npm run gi -- …` loses the `--` (a quirk of the `npm.ps1` shim).
Use `.\gi` instead. `latest` can stand in for the most recent assessment ID.
`.\gi help` lists every command.

## Data locations
- Database: `data/growth.db` (SQLite, WAL).
- Draft reports: `data/artifacts/<assessmentId>/draft/report-v<N>.html|json`, one pair per version.
- Approved reports: `data/artifacts/<assessmentId>/approved/report-v<N>.html|json`.
- Override the root with `GI_DATA_DIR`. `data/` is gitignored and private.
- To reset all local data: stop any running command, then delete `data/`.

## Typical session
```powershell
.\gi fixtures                                   # list synthetic cases
.\gi assess --fixture broken-quote-link         # or: .\gi assess --all
.\gi review show latest                         # findings, blockers, next commands
#   open the Draft HTML path it prints and check each finding against the evidence appendix
.\gi review accept latest O1 O2 O3 --reason "Checked against evidence"
.\gi review reject latest O4 --reason "Not relevant to the quote journey"
.\gi review edit latest P1 --set "intervention.action=Ask the owner which page the link should open, then correct it." --reason "Clarify"
.\gi review accept-pending latest --reason "Remaining findings checked"
.\gi review outcome latest --disposition no_action_justified --rationale "…"   # only if needed
.\gi approve latest --version <N> --hash <first 16 hex from review show> --reviewer "<name>" --review-minutes 10
.\gi export latest
```

### Review actions
- **accept / accept-pending**: mark findings checked. Bulk acceptance still needs a reason.
- **reject**: requires `--reason`. An opportunity that rests on a rejected
  observation blocks approval until you reject it too.
- **edit**: `--set field=value`, repeatable. Observations allow `statement` and
  `limitations`. Opportunities allow `title`, `hypothesis.statement`,
  `hypothesis.mechanism`, `alternativeExplanations`, `missingInformation`,
  `intervention.action`, `intervention.status`, `intervention.deliveryOptions`,
  `cheapestTest`, `successMeasure`, `disconfirmationMeasure`, and `effort`.
  Array fields take items separated by `|`, e.g.
  `--set "limitations=First limitation. | Second limitation."`, or a JSON array
  (Git Bash: `--set 'limitations=["one","two"]'`). An empty value clears the list.
  Edits are re-validated: markup, scores, money claims, emails, and unsourced
  URLs are refused. The CLI prints exactly what it stored. Read that line before
  approving.
- **Quoting in Windows PowerShell 5.1:** do not put double quotes *inside* a
  value. PowerShell splits the argument, and the CLI then refuses it with
  `ARG_UNEXPECTED`. Use single quotes in the text (`links to 'Get a quote'`),
  or run `./gi` from Git Bash, which passes embedded double quotes intact.
- **outcome**: set `opportunities_proposed`, `no_action_justified`, or
  `insufficient_evidence`. Required when the report says "set by system_fallback".
  It must be consistent with the accepted opportunities and critical-check coverage.

Every action writes a new immutable version and a new draft pair. If the
assessment was approved or exported, the action invalidates that approval and
returns it to `needs_review`. Re-approve the new version and hash.

### Identity ambiguity
`similar-names` stops at `identity_ambiguous` before collecting anything:
```powershell
.\gi status <id>                                 # lists cand_… candidates and why
.\gi identity resolve <id> --candidate <cand_id> --note "How you confirmed it"
#   the pipeline resumes automatically
.\gi identity reject <id> --note "Could not confirm"   # ends the assessment as blocked
```
Only a candidate on the canonical domain can be confirmed.

### Other commands
`.\gi list` · `.\gi status <id>` · `.\gi resume <id>` (continue an interrupted
run; completed steps are reused) · `.\gi export <id> --draft` (rewrite the draft
files) · `.\gi cancel <id> --reason "…"`.

## Expected fixture results
| Fixture | State after `assess` | Outcome |
| --- | --- | --- |
| strong-business | needs_review | no_action_justified, 0 opportunities |
| broken-quote-link | needs_review | opportunities_proposed, 1 (`repair_verified_defect`) |
| missing-blocked-info | needs_review | insufficient_evidence |
| similar-names | identity_ambiguous → (resolve) needs_review | insufficient_evidence (phone conflict) |
| competitor-misattribution | needs_review | insufficient_evidence (system fallback; reviewer must set) |
| prompt-injection | needs_review | no_action_justified; injected findings rejected |
| fabricated-refs-unsafe-markup | needs_review | insufficient_evidence (system fallback) |

## Troubleshooting
- `ARG_MISSING … --fixture <case> or --all` in PowerShell: you used
  `npm run gi -- …`. Use `.\gi …`.
- `APPROVAL_BLOCKED`: the error lists blockers (pending findings, fallback outcome, validators).
- `VERSION_MISMATCH` / `HASH_MISMATCH`: the report changed since you looked. Run `review show` again.
- `APPROVAL_INVALID` at export: the report, evidence, or manifest changed, or evidence expired (the assessment becomes `stale`).
