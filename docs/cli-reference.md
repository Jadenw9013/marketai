# CLI reference (synthetic fixtures)

The command-line interface still runs the synthetic fixture cases end to end
with no API keys, network, or paid services. The browser app is the main way
to use the product; see `docs/runbook.md` for setup, deployment, and
operations. The CLI uses the same database as the app (embedded PGlite under
`GI_DATA_DIR`, or Postgres when `DATABASE_URL` is set) and the default
workspace; it never calls live providers.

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

## Data locations and audiences
Root: `data/` (override with `GI_DATA_DIR`). `data/` is gitignored and private.

| Path under `data/artifacts/<assessmentId>/` | Audience | Written | Mutability |
| --- | --- | --- | --- |
| `internal/draft-v<N>.html` / `.json` | **INTERNAL** review copy: all findings with review state, untrusted website excerpts (injected instructions shown inert), rejected model output, blockers | every version | re-rendered on `export --draft` |
| `internal/approved-record-v<N>.json` | **INTERNAL** assessment record of an approved version: full content, stored evidence records, review history, approval binding, hashes of the client files | `export` | write-once |
| `client/report-v<N>.html` / `.json` | **Client**: reviewer-accepted findings only, plain language; HTML and JSON come from the same selection | `export` | write-once (historical snapshots) |
| `client/CURRENT.json` | Pointer to the **current valid approved** client report | `export`; deleted on invalidation | maintained by gi |

- Database: embedded PGlite in `data/pglite/` (or Postgres when `DATABASE_URL` is set).
- To reset all local data: stop any running command, then delete `data/`.

## Typical session
```powershell
.\gi fixtures                                   # list synthetic cases
.\gi assess --fixture broken-quote-link         # or: .\gi assess --all
.\gi review show latest                         # findings, blockers, next commands
#   open the internal draft HTML it prints and check each finding against the evidence
.\gi review accept latest O1 O2 O3 --reason "Checked against evidence"
.\gi review reject latest O4 --reason "Not relevant to the quote journey"
.\gi review edit latest P1 --set "intervention.action=Ask the owner which page the link should open, then correct it." --reason "Clarify"
.\gi review accept-pending latest --reason "Remaining findings checked"
.\gi review outcome latest --disposition no_action_justified --rationale "…"   # only if needed
.\gi approve latest --version <N> --hash <16 hex from review show> --reviewer "<name>" --review-minutes 10
.\gi export latest                              # client report + internal record + CURRENT.json
.\gi verify data\artifacts\<id>\client\report-v<N>.html
```

### Review actions
- **accept / accept-pending**: mark findings checked. Bulk acceptance still needs
  a reason. A finding that fails a deterministic validator (for example an
  opportunity resting on a rejected observation) **cannot be accepted**:
  `accept` refuses it (`ACCEPT_BLOCKED`) and `accept-pending` leaves it pending
  and lists it. Edit it, reject it, or fix what it depends on.
- **reject**: requires `--reason`. An opportunity that rests on a rejected
  observation blocks approval until you reject it too.
- **edit**: `--set field=value` (repeatable) or `--patch file.json`.
  Observations allow `statement` and `limitations`. Opportunities allow
  `title`, `hypothesis.statement`, `hypothesis.mechanism`,
  `alternativeExplanations`, `missingInformation`, `intervention.action`,
  `intervention.status`, `intervention.deliveryOptions`, `cheapestTest`,
  `successMeasure`, `disconfirmationMeasure`, and `effort`. Every other field
  (IDs, evidence references, subjects, state, support, check, review state,
  business-impact status) is protected and refused.
  - `--set` list fields take items separated by `|`
    (`--set "limitations=First. | Second."`) or a JSON array (Git Bash:
    `--set 'limitations=["one","two"]'`). An empty value clears the list.
  - Edits are re-validated: markup, scores, money claims, emails, and
    unsourced URLs are refused. The CLI prints exactly what it stored. Read
    that line before approving.
  - **Editing an observation returns any accepted opportunity that relies on
    it to pending**; re-check and accept it again.
- **Quoting in Windows PowerShell 5.1:** do not put double quotes *inside* a
  `--set` value. PowerShell splits the argument and the CLI refuses it with
  `ARG_UNEXPECTED`. Use `--patch` instead:
  ```powershell
  @{ statement = 'The "Get a free quote" link returned HTTP 404 to the collector.' } |
    ConvertTo-Json | Set-Content -Encoding UTF8 edit.json
  .\gi review edit latest O2 --patch edit.json --reason "Clarify wording"
  ```
  The file must be a UTF-8 JSON object of field → value (string, or array of
  strings for lists), at most 64 KB. A UTF-8 BOM is fine; UTF-16 (for example
  `Out-File -Encoding Unicode`) and invalid UTF-8 are refused.
- **outcome**: set `opportunities_proposed`, `no_action_justified`, or
  `insufficient_evidence`. Required when the report says "set by system
  fallback". It must be consistent with the accepted opportunities and
  critical-check coverage.

Every action writes a new immutable version and a new internal draft pair. If
the assessment was approved or exported, the action invalidates that approval,
deletes `client/CURRENT.json`, and returns the assessment to `needs_review`.
Re-approve the new version and hash.

### What an approval binds to
The approval row stores the assessment id, report version, the **full** 64-hex
content hash, the evidence-set hash, and the manifest id and hash. The
16-character hash you type is a confirmation that you are approving the version
you reviewed; it must match the start of the current full hash. Status, export,
and verify recompute validity from the database every time: any new version,
evidence change, manifest change, evidence expiry, cancellation, or tampering
with stored content makes the approval invalid.

### Exports, the current report, and copies
- `export` writes `client/report-v<N>.html|json` and
  `internal/approved-record-v<N>.json` once. Earlier versions stay on disk
  unchanged as historical snapshots.
- `client/CURRENT.json` names the current valid approved report. It is written
  only by a valid export and removed when the approval stops being valid. Evidence
  expiry has no background timer: the pointer is removed the next time a gi
  command (`status`, `review show`, `export`, `verify`, …) checks the assessment;
  its `validUntil` field shows when that will happen.
- `status` shows `CURRENT approved report: …` or `none`, and lists historical
  approved versions as NOT current.
- **Copies cannot be revoked.** A report file that was copied, emailed, or
  printed stays as it was. `.\gi verify <file>` hashes the file you have and
  reports whether those exact bytes are the current valid approved report
  (exit 0), or historical/unknown (exit 3) with the reason.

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
run; completed steps are reused) · `.\gi export <id> --draft` (rewrite the
internal draft files) · `.\gi cancel <id> --reason "…"`.

### Review samples
`npx tsx scripts/make-review-samples.ts` regenerates `review-samples/` (synthetic
drafts, client reports, and internal records for representative cases) in a
throwaway data directory. `review-samples/` is gitignored.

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
- `ARG_UNEXPECTED`: the shell split a quoted value. Use `--patch` or Git Bash.
- `APPROVAL_BLOCKED`: the error lists blockers (pending findings, fallback outcome, validators).
- `ACCEPT_BLOCKED`: the finding fails a validator; the error says which. Edit or reject it.
- `VERSION_MISMATCH` / `HASH_MISMATCH`: the report changed since you looked, or
  the hash is shorter than 16 characters. Run `review show` again.
- `APPROVAL_INVALID` at export: the report, evidence, or manifest changed, or
  evidence expired (the assessment becomes `stale`).
- `BUSY`: another gi command was writing to the same data directory for more
  than 5 seconds. Nothing was changed; run the command again.
- `ARTIFACT_IMMUTABLE`: an exported file for that version already exists with
  different content (for example after a code change). Historical exports are
  not overwritten; investigate before removing anything.
