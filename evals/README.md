# Evaluation material (M0/M3 — not yet populated)

Split by **business family**, never by individual record, so near-duplicates
cannot leak between sets (plan R15, M3).

| Folder | Purpose | M1 status |
| --- | --- | --- |
| `dev/` | ~12 tuning cases with reviewer annotations | empty |
| `holdout/` | ~8 frozen cases, never used in prompts, examples, or rubric tuning | empty |
| `adversarial/` | Controlled hostile-input and failure cases | see below |

The M1 synthetic adversarial fixtures are in `fixtures/cases/`
(`category: "adversarial"`) because the CLI and tests load them from there.
They are fictional (`.example` domains, 555-01xx numbers) and are **not**
evaluation evidence of model quality.

Real research records do not belong in Git. Keep them under the gitignored
`data/` directory or another private location.
