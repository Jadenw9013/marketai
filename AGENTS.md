# Growth Intelligence — project instructions

Internal agency tool that turns one business's public evidence into a human-reviewed
assessment. Spec: `growth-intelligence-implementation-plan.md` (read the relevant
section, not the whole file, when you need detail). Current phase: **production
release** (Next.js app, Postgres, Supabase Auth, durable worker, live providers).
Checklist: `docs/implementation-checklist.md`. Runbook: `docs/runbook.md`.
Verification record: `docs/verification-record.md`. Decisions: `docs/decisions.md`.

## Commands
- `npm run dev` — web app on http://localhost:3000 (embedded DB + local accounts without `.env.local`)
- `npm run build` · `npm run worker` · `npm run migrate` · `npm run eval:fixed -- --dry-run`

CLI (synthetic fixtures only): `.\gi <cmd>` (PowerShell/cmd) or `./gi <cmd>` (bash). In PowerShell,
`npm run gi -- …` drops the `--`, so use the wrapper. CLI reference: `docs/cli-reference.md`.
- `.\gi fixtures` — list synthetic fixture cases
- `.\gi assess --fixture <case>` / `--all` — run the pipeline and write drafts
- `.\gi help` — every command (review, approve, export, verify, identity, resume, cancel)
- `npm test` — Vitest suite · `npm run typecheck` — tsc · `npm run check` — both
- `npx tsx scripts/make-review-samples.ts` — regenerate synthetic `review-samples/`

Data lives in Postgres (`DATABASE_URL`) or, locally, embedded PGlite under `./data`
(override with `GI_DATA_DIR`; gitignored and private). Report files are stored in the
database (`gi.artifacts`). Artifacts split by audience: `internal/` (drafts, approved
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
- Live providers run only when their keys are configured outside Git and a workspace
  owner enables live research with per-run and monthly limits. Do not add credentials
  to Git, raise budgets, purchase services, send messages, or deploy without the
  owner's explicit approval.
- Authorization comes from the session and membership rows, never from request
  parameters or model output. Other workspaces' assessments read as not found.
- Artifact paths derive only from app-issued IDs (`<assessmentId>/internal|client/<file>`).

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
