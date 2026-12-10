# Growth Intelligence — project instructions

Internal prototype that turns one business's public evidence into a human-reviewed
assessment. Spec: `growth-intelligence-implementation-plan.md` (read the relevant
section, not the whole file, when you need detail). Current milestone: **M1 — local
fixture-to-report pipeline**. Checklist: `docs/implementation-checklist.md`.
Verification record: `docs/verification-record.md`. Decisions: `docs/decisions.md`.

## Commands
CLI: `.\gi <cmd>` (PowerShell/cmd) or `./gi <cmd>` (bash). In PowerShell,
`npm run gi -- …` drops the `--`, so use the wrapper. Runbook: `docs/runbook.md`.
- `.\gi fixtures` — list synthetic fixture cases
- `.\gi assess --fixture <case>` / `--all` — run the pipeline and write drafts
- `.\gi help` — every command (review, approve, export, verify, identity, resume, cancel)
- `npm test` — Vitest suite · `npm run typecheck` — tsc · `npm run check` — both
- `npx tsx scripts/make-review-samples.ts` — regenerate synthetic `review-samples/`

Runtime data (SQLite + reports) goes to `./data` (override with `GI_DATA_DIR`). It is
gitignored and private. Artifacts split by audience: `internal/` (drafts, approved
assessment record) vs `client/` (client report HTML+JSON from one allowlisted
selection, plus `CURRENT.json`). Never put raw evidence excerpts in client output.

## Hard boundaries (code-enforced; do not weaken)
- Analyst/critic get bounded evidence only: no network, shell, fs, messaging, CRM,
  approval, or budget access. `src/analysis/` must not import I/O modules
  (`tests/boundaries.test.ts` enforces this).
- Evidence IDs are issued by collectors. Every reference is validated against the
  current assessment and the declared subject (target vs declared comparator).
- No overall grades, scores, numeric confidence, or invented revenue/conversion/ROI.
- Blocked/unavailable/conflicting evidence stays unknown — never a business deficiency.
- 0–3 opportunities; "no action justified" and "insufficient evidence" are valid outcomes.
- Reports render escaped structured data only; no raw HTML, remote assets, or scripts.
- Approval binds to a report version + content hash; any change invalidates it.
- Live adapters exist behind interfaces and are disabled. Do not enable live mode,
  add credentials, purchase services, send messages, or deploy.
- Artifact paths derive only from app-issued IDs inside the configured data root.

## Layout
`src/domain` schemas/states · `src/adapters` fixture + disabled live + model stub ·
`src/pipeline` orchestration/limits · `src/policy` source policy, URLs, budget ·
`src/analysis` analyst/critic/validators · `src/storage` SQLite/artifacts ·
`src/reports` HTML/JSON/approval · `fixtures/cases` synthetic cases · `specs/marketing`.

## Conventions
TypeScript (NodeNext, `.js` import suffixes), Zod strict objects for all external or
model data, pinned exact dependency versions. Fixtures use `.example` domains and
555-01xx phone numbers and are labeled synthetic. Update the checklist and
verification record when behavior changes; report only checks that actually ran.
