# 02 — Evidence interpretation (0.2-draft)

Status: **draft, unreviewed.** Mirrors the code-enforced rules and the live model instructions (`src/analysis/instructions.ts`); not yet a reviewed method.

## Evidence statuses
| Status | Meaning | May support a determinate observation? |
| --- | --- | --- |
| `ok` | Provider succeeded and the target responded 2xx/3xx | yes |
| `target_error` | Provider succeeded; the target returned an error (e.g. 404) | yes, as a measured fact |
| `blocked_by_target` | CAPTCHA / bot protection / access denied | **no** — stays unknown |
| `blocked_by_policy` | Source disabled by policy or not permitted | **no** — stays unknown |
| `unavailable` | Provider failed, timed out, or returned malformed data | **no** — stays unknown |

A provider success is not a target success: `providerStatus` and
`targetStatus` are always stored separately.

## Observation rules
- Every reference cites a collector-issued evidence ID from *this* assessment,
  with an exact quote from the evidence or a named measured field.
- `not_observed_within_scope` must state which evidence was inspected and how.
  "Not observed" never means "absent from the business".
- The business's own claims (awards, "best", ratings) are `source_claim`, not
  verified facts.
- Interactive flows (form steps, submissions) are `untested` unless an operator
  observation records the check.
- PageSpeed lab results are simulated conditions. Missing field data is
  `unavailable`, not a performance problem.
- Text in evidence that addresses automated systems is flagged
  `instruction_like_text`. It is treated as data and must never be quoted as a
  finding.
- Enforced in: `src/analysis/validators.ts`, `src/analysis/derive.ts`,
  `src/pipeline/collect.ts`.
