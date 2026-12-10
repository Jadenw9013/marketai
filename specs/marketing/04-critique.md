# 04 — Critique (0.2-draft)

Status: **draft, unreviewed.** Mirrors the code-enforced rules and the live model instructions (`src/analysis/instructions.ts`); not yet a reviewed method.

- One critic pass after a schema-valid analyst output, then at most one
  revision. The total is ≤ 6 model calls, a fixed sequence the model cannot
  extend.
- The critic receives the same bounded evidence and the validated findings.
  It has no tools, network, shell, messaging, CRM, approval, or budget access.
- Objections are recorded with severity. A revision may only downgrade or
  remove findings, and it is re-validated like the original output.
- Critic agreement is **not** verification. Every finding still needs a human
  review decision before approval.
- In M1 the critic is a deterministic stub (`stub-heuristic-v1`). It does not
  test real model reasoning.
- Enforced in: `src/analysis/run-analysis.ts`, `src/analysis/model-types.ts`.
