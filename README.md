# Growth Intelligence

Internal agency tool that turns a business's publicly observable marketing evidence
into a human-reviewed assessment: observations, strengths, unknowns, and zero to three
defensible opportunities. No grades, scores, or invented revenue figures. Every claim
traces to collected evidence, and a person approves one exact report version before a
client report is created.

**Status:** production release in progress. The browser app, Postgres storage,
hosted sign-in, background worker, live provider adapters, spend limits, and
evaluation harness are built and tested locally. Live providers have **not** been
called yet (no keys configured), and nothing is deployed. See
`docs/verification-record.md`.

## Quick start (Node 22.12+)
```
npm ci
npm run dev        # http://127.0.0.1:3000 — pick a demo business and start it
npm run check      # both typechecks + tests
```
With no `.env.local`, everything runs locally on an embedded database with synthetic
demo businesses (`.example` domains, 555-01xx phone numbers), no sign-in, and no cost.

For live research, hosting, costs, backups and troubleshooting, read `docs/runbook.md`.

## Start here
| Read | For |
| --- | --- |
| `docs/runbook.md` | Setup, first use, configuration, live research, deployment, operations |
| `.env.example` | Every environment variable and what it does |
| `docs/implementation-checklist.md` | Done and remaining work |
| `docs/verification-record.md` | What has actually been tested, and what has not |
| `docs/decisions.md` | Design decisions and their reasons |
| `evals/README.md` | Evaluation layers and the proposed public-data set |
| `docs/cli-reference.md` | The synthetic-fixture command line (`.\gi` / `./gi`) |
| `growth-intelligence-implementation-plan.md` | The original specification |
| `specs/marketing/` | Assessment rules (0.2-draft, not yet reviewed methods) |
| `CLAUDE.md` / `AGENTS.md` | Short instructions for coding agents (same content) |

Never commit credentials, `.env.local`, the `data/` directory, or real client records.
