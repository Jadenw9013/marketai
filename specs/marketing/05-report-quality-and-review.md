# 05 — Report quality and review (0.2-draft)

Status: **draft, unreviewed.** Mirrors the code-enforced rules and the live model instructions (`src/analysis/instructions.ts`); not yet a reviewed method.

## Report content
Outcome · identity (with excluded candidates) · up to three opportunities ·
strengths · observations · check coverage table · unknowns · questions for the
owner · scope · limitations · evidence appendix.

## Review
- Every finding needs a decision: accept, reject (with reason), or edit (allowed
  text fields only, re-validated). Each action creates a new immutable version.
- An outcome set by a system fallback must be confirmed or changed by the
  reviewer.
- An opportunity whose observation was rejected blocks approval until the
  reviewer rejects it.

## Approval and export
- Approval names a version and its content hash (≥ 12 hex characters).
- Before approval and again at export, the system re-checks: hash integrity,
  evidence set, manifest, evidence expiry, pending findings, validators, and
  identity.
- Any later change invalidates the approval. Expired evidence makes the
  assessment `stale`.
- Exporting writes local files only. It does not authorize sending or
  publication.

## Rendering
Escaped structured data only. No scripts, images, remote assets, forms, or
inline event handlers. Only http(s) links, plus `#ev_…` anchors. A strict CSP is
set. Excerpts flagged as instruction-like are withheld from the approved view.
