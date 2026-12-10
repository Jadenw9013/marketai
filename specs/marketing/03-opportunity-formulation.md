# 03 — Opportunity formulation (0.2-draft)

Status: **draft, unreviewed.** Mirrors the code-enforced rules and the live model instructions (`src/analysis/instructions.ts`); not yet a reviewed method.

- Zero to three opportunities. `no_action_justified` and
  `insufficient_evidence` are valid, complete outcomes.
- Each opportunity separates three things:
  1. the **observations** it rests on (at least one accepted target observation);
  2. a **hypothesis** with a mechanism. Its business impact stays `unknown`
     without owner data or experiments;
  3. a **proposed intervention**: `investigate`, `small_test`,
     `repair_verified_defect`, `keep_current`, or `insufficient_evidence`.
- `repair_verified_defect` needs a measured target error **and** an operator
  reproduction. Otherwise the defect is only an `investigate` item.
- Required: at least one alternative explanation, missing information, the
  cheapest test, a success measure, and a disconfirmation measure.
- Delivery options must include a no-agency path (owner DIY, existing
  provider, or no spend).
- Prohibited: overall grades or scores, numeric confidence, revenue/ROI/
  conversion estimates, uplift percentages, guarantees, and "you are losing"
  assertions. Financial terms appear only in a sentence that states the
  figure is unknown.
- Blocked, unavailable, or untested evidence cannot justify an intervention.
- Enforced in: `src/analysis/validators.ts`, `src/analysis/text-rules.ts`,
  `src/reports/report-validators.ts`.
