# Growth Intelligence

Internal agency tool that turns a business's publicly observable marketing evidence
into a human-reviewed assessment: observations, strengths, unknowns, and zero to three
defensible opportunities. No grades, scores, or invented revenue figures; every claim
traces to collected evidence, and a person approves each report version before export.

**Status:** Milestone 1 (local fixture-to-report pipeline) is complete and verified.
The production release (browser app, PostgreSQL, sign-in, live research providers,
background jobs) is in progress. Live adapters are currently disabled.

## Start here
| Read | For |
| --- | --- |
| `growth-intelligence-implementation-plan.md` | The specification: scope, trust boundaries, data model, gates |
| `docs/runbook.md` | How to run assessments, review, approve, export, verify |
| `docs/decisions.md` | Recorded design decisions and their reasons |
| `docs/verification-record.md` | What has actually been tested, and remaining limits |
| `docs/implementation-checklist.md` | Done and remaining work |
| `specs/marketing/` | Assessment methods and applicability rules |
| `CLAUDE.md` / `AGENTS.md` | Short instructions for coding agents (same content) |

## Quick start (Node 22, Windows PowerShell or Git Bash)
```
npm ci
npm run check            # typecheck + tests
.\gi fixtures            # list synthetic cases   (bash: ./gi fixtures)
.\gi assess --all        # run every synthetic case into ./data (gitignored)
.\gi help                # review, approve, export, verify, ...
```

All fixture businesses are fictional (`.example` domains, 555-01xx phone numbers).
Never commit credentials, `.env.local`, the `data/` directory, or real client records.
