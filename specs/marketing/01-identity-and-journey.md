# 01 — Identity and journey (0.2-draft)

Status: **draft, unreviewed.** Written during M1 to describe the rules the code
enforces. It is not a reviewed marketing method. Revise after the M0 real
examples (see `docs/implementation-checklist.md`).

## Identity
- The operator supplies the business name, canonical website, and location.
  A phone number or street address strengthens the match.
- A business is confirmed automatically only when exactly one candidate matches
  **both** the canonical domain and every token of the location, **and** the
  supplied phone or address corroborates it. Otherwise the run stops at
  `identity_ambiguous` before any collection.
- A phone/address that matches a *different* candidate blocks automatic
  confirmation.
- An operator may confirm a candidate only if it is on the canonical domain.
  The confirmation and its note are audited.
- Similarly named businesses are listed in the report as excluded candidates.
  No evidence is collected about them.
- Enforced in: `src/pipeline/identity.ts`, `src/pipeline/run.ts` (stageIdentity).

## Journey
- Exactly one primary journey per assessment (`book_appointment`,
  `request_quote`, …), declared before collection and frozen in the manifest.
- Opportunities must target the manifest journey (`GOAL_MISMATCH` otherwise).
- Comparators (≤ 2) are declared up front with a written rationale. They are
  context, never a ranking, and comparator facts are never target facts.
