# Growth Intelligence — Final Adversarial Review and Implementation Plan

Prepared for Jaden · December 8, 2026 · Version 1.0

## 1. Decision and review scope

**Decision: proceed with a constrained internal prototype and explicit validation gates. Do not commit to the full platform yet.**

The first release should help an agency operator investigate one selected business and produce an evidence-backed, human-reviewed assessment. Its value must be demonstrated against a simpler manual/tool-assisted baseline.

This document supersedes the earlier broad roadmap where they conflict. It deliberately removes universal marketing grades, unsupported growth scores, automatic prospect discovery, proposal generation, client accounts, and autonomous execution from the first release.

This was an adversarial review of the proposed product, data assumptions, architecture, and economics. No Growth Intelligence source repository or running deployment was supplied for this review. No exploit testing, authenticated application testing, or third-party security scanning was performed. The tests below are **requirements to implement and execute**, not reported passes. The separate agency website is not the target of this review.

### Product contract

Given a business name, location, canonical website, and intended customer action, produce:

1. A verified business identity and declared inspection scope.
2. Traceable observations and supported strengths.
3. An explicit account of missing, conflicting, or inaccessible evidence.
4. **Zero to three** defensible opportunities or proposed investigations.
5. For each opportunity, an alternative explanation, an inexpensive validation step, and a measurement plan.
6. A private draft that a human can approve, edit, or reject.

“No intervention justified by the available evidence” is a successful possible result. Do not force the system to find three problems.

### What remains unproven

- Whether its recommendations are more useful than existing audit products plus human judgment.
- Whether it reduces total research and review effort at comparable quality.
- Whether owners will act on its findings.
- Whether resulting engagements create positive contribution after delivery costs.
- Whether any proposed marketing intervention causes improved business outcomes.

## 2. Final adversarial findings

Priority labels describe release gates, not verified vulnerabilities in existing code. **P0** means address before using the relevant feature on live data or delivering reports. **P1** means address before expanding the pilot. A design mitigation is not a completed fix.

| ID | Priority | Failure mode | Required response | Verification |
| --- | --- | --- | --- | --- |
| R01 | P0 | Observable differences become claims about lost revenue or poor marketing effectiveness. | Separate observation, interpretation, business hypothesis, validation, and intervention. | Unsupported commercial claims are rejected; a five-step form alone cannot establish lost sales. |
| R02 | P0 | Scores imply calibration that does not exist. | Remove overall grades, growth-potential scores, and numeric confidence from v1. | Reports contain statuses and evidence, not invented numerical authority. |
| R03 | P0 | Research failures are graded as business failures. | Preserve unavailable, blocked, conflicting, and not-applicable states. | A CAPTCHA or missing field data produces an unknown, never a deficiency. |
| R04 | P0 | The wrong company, location, branch, or domain is assessed. | Confirm entity scope before deep collection; halt on ambiguity. | Same-name and wrong-branch fixtures require resolution instead of a guessed match. |
| R05 | P0 | A researched page gives the model instructions or poisons its findings. | Keep analysis without action tools; use controlled collectors and strict output validation. | Injected content cannot invoke fetch, shell, credentials, messaging, or approval changes. |
| R06 | P0 | A URL or returned asset causes a privileged server to contact internal services. | Use fixed provider endpoints in the first slice; no direct hostile-site browser. Add connection-level network isolation before direct browsing. | Controlled destination/redirect tests block private network access and credential forwarding. |
| R07 | P0 | The model invents citations or uses another assessment's evidence. | Collectors issue evidence IDs; references must belong to the current authorized assessment. | Missing and cross-run IDs fail validation. Human review checks semantic support. |
| R08 | P0 | Report content executes HTML or loads attacker-controlled tracking resources. | Render escaped structured data; no raw model HTML or remote embeds. | Inert HTML, unsafe URL, SVG, and tracking-image fixtures do not execute or fetch. |
| R09 | P0 | Crawls, retries, model loops, or duplicate tasks consume uncontrolled spend. | Reserve budgets, cap operations, persist task IDs, and bound retries. | Cost/resource exhaustion ends in an explicit partial result. |
| R10 | P0 for connector | API access is mistaken for unlimited storage and reuse permission. | Enable each source only after its collection, derivation, retention, and display rules are recorded. | An unknown source policy disables that connector. |
| R11 | P1 | The system recommends whatever the agency happens to sell. | Diagnose before exposing the agency service catalog; allow DIY, existing-provider, and no-spend outcomes. | Changing the service catalog does not change the diagnosis on fixed evidence. |
| R12 | P1 | The planner inflates coverage by choosing easy checks. | Freeze an applicable check manifest before collection; log justified revisions. | Removing blocked checks cannot silently improve reported coverage. |
| R13 | P1 | Competitor and query selection manufacture a gap. | Declare comparison criteria and search conditions before interpretation. | Compare like-for-like; report sampled position, not universal rank. |
| R14 | P1 | A critic model agrees with the analyst and creates false assurance. | Use it for objections; preserve evidence and human adjudication. | Agreement is never represented as independent verification. |
| R15 | P1 | Reused evaluation examples make performance look better than it is. | Split by business/family; freeze holdout cases and version all inputs. | Holdout material is excluded from prompts, examples, and rubric tuning. |
| R16 | P1 | Owners compliment reports but do not find them valuable. | Track novelty, relevance, constraints, concrete next steps, and delivery economics. | Polite agreement alone does not satisfy commercial validation. |
| R17 | Later release gate | Client records or credentials leak across accounts. | Separate public research from authorized private integrations; enforce access throughout jobs and exports. | Cross-account access and revocation tests pass before shared hosting/client access. |
| R18 | Later release gate | Before/after improvement is presented as causal proof. | Record baselines, concurrent changes, denominators, costs, and uncertainty. | Correlation remains labeled as such unless the study supports a causal claim. |

### Concrete corrections to earlier advice

- The previous six-part roadmap combined prospecting, research, scoring, consulting, implementation, and analytics before the diagnosis had been validated. Build the diagnostic workflow first.
- Replacing one score with four does not resolve missing evidence. “Growth opportunity: high” still requires facts about demand, margins, capacity, and current acquisition that public research usually cannot establish.
- Research limitations belong in the client-facing report. An internal coverage display must not hide missing commercial evidence from the recipient.
- Claude's Agent SDK is a legitimate production option. The choice of a direct API plus a bounded pipeline is an architectural preference for this product, not a claim that the Claude Code harness cannot be used in production. [S02]
- Grok Bot exists and may help with experiments, but its account-level shared computer is not a client isolation mechanism. It is not a required dependency here. [S03]

## 3. Scope of the first release

### Audience and supported journeys

One operator: Jaden. One private agency workspace. Public business information only.

Support two customer journeys initially: **request a quote/consultation** and **book an appointment**. Evaluate across two or three industries. This limits implementation complexity without branding the agency as an industry-specific provider.

Do not silently apply these rubrics to ecommerce, enterprise procurement, franchise groups, or other unsupported models. Mark unsupported scope explicitly and use a manual assessment.

### Include

- Operator-entered business name, website, location/service area, and objective.
- Identity confirmation and clearly marked unconfirmed assumptions.
- A fixed small set of website pages and an optional declared search sample.
- Up to two comparators with documented reasons for inclusion.
- An evidence ledger, observations, strengths, unknowns, and proposed investigations.
- Analyst output, critical review, and human adjudication.
- HTML and JSON report artifacts; a PDF can be added after safe rendering is proven.
- Per-run cost, elapsed time, human-review time, and rejection reasons.
- Replayable test fixtures and meaningful failure cases.

### Defer

- Overall marketing grades and predicted revenue uplift from public data.
- Automatic prospect discovery and mass enrichment.
- Outreach sending, lead forms submitted to targets, bookings, purchases, or test phone calls.
- Proposal generation before owner discovery.
- Advertising, CRM, or website mutations.
- Review warehousing, broad social-platform scraping, and AI-visibility scores.
- Customer logins, subscriptions, public report links, and multi-tenant SaaS.
- A vector database, fine-tuning, model router, and a large multi-agent framework.
- Recurring monitoring until individual assessments demonstrate usefulness.

## 4. Chosen build approach

### Initial stack

| Layer | Decision | Reason |
| --- | --- | --- |
| Development | Claude Code in a separate repository | Fits the existing local workflow; preserve the completed agency website. |
| Language | TypeScript on a pinned compatible Node LTS | Shared types across collectors, analysis, and later review UI. |
| Validation | Zod schemas plus executable invariants | Validate provider and model data before use. |
| Runtime | Ordinary bounded TypeScript functions | The code decides which operations can run and how much they can spend. |
| Model | One provider's direct client SDK, initially Anthropic | Minimize integration work; select the model using project evaluations. |
| Local persistence | SQLite plus private local artifact files | Durable single-operator runs without hosted infrastructure. |
| Website collection | Firecrawl adapter behind a small interface | Use explicit scrape URLs; disable general crawl/agent actions in v1. |
| Search | Optional DataForSEO organic SERP adapter | Record exact location, language, device, query, and sample depth. |
| Website diagnostics | PageSpeed Insights adapter | Preserve lab/field and page/origin distinctions. |
| Tests | Vitest; Playwright for our report/UI and controlled fixtures | Verify real boundaries and workflows. |
| Reports | Escaped HTML templates and canonical JSON | Reviewable without first building a dashboard. |

Pin dependencies and commit a lockfile at implementation time. Do not copy stale version numbers from a chat. Keep provider selection behind small interfaces, but do not implement multiple providers until comparison creates a practical need.

Missing credentials must still allow fixture replay and end-to-end local demonstrations. Do not purchase services or enable billable live jobs automatically.

### Later stack, only after gates

Add a small Next.js review application when reviewers need a faster interface. It should call the existing domain modules, not rewrite them. Migrate to PostgreSQL, managed authentication, and private object storage before shared hosted access. Supabase is a reasonable candidate at that point; make its authorization behavior part of the deployment review.

Add a durable job service when runs need to survive hosted process restarts or multiple operators. Trigger.dev is a candidate, not a prerequisite. Keep provider task IDs and step checkpoints in the application regardless of the queue vendor.

Do not put lengthy research work inside a normal frontend request. A later UI starts an authenticated job and reads its status; the worker performs bounded research separately.

### Skills, plugins, MCP, and Grok Bot

Start with one concise `CLAUDE.md`, documented commands, and repository tests. Claude's official documentation distinguishes instructions, skills, subagents, hooks, MCP, and plugins; plugins package extensions rather than replacing product architecture. [S01]

Maintain five versioned marketing specifications:

1. Business identity and customer journey.
2. Website and search evidence interpretation.
3. Opportunity formulation and validation.
4. Recommendation critique and alternative explanations.
5. Report quality and human review.

Each specifies required inputs, applicable business models, evidence requirements, allowed conclusions, prohibited inferences, and an output schema. They can later be exposed as skills. Their content must not override code-enforced permissions, source rules, budgets, or approval state.

Use an independent code-review task for trust boundaries and a frontend-design skill when building the review interface. Add MCP only for a specific development need, using scoped non-production access. Never let crawled content install a skill, add a server, or modify repository instructions.

Grok Bot is optional for manual public-data experiments. Do not put production client credentials into a shared bot environment and assume different bots isolate them. [S03]

## 5. Architecture and trust boundaries

### Execution sequence

1. Validate operator input.
2. Resolve the business identity; stop for genuine ambiguity.
3. Freeze the assessment manifest: objective, scope, checks, comparators, queries, versions, and limits.
4. Collect approved sources through fixed provider adapters.
5. Normalize status and issue collector-owned evidence IDs.
6. Extract bounded observations and validate their references.
7. Generate candidate opportunities without the agency service catalog.
8. Run one critical review pass; allow one bounded revision.
9. Apply deterministic validators and build a draft.
10. Human reviews claim support, relevance, alternatives, and unknowns.
11. Export the approved immutable report version.

### Collection boundary

The first slice calls configured provider API endpoints. An input business URL is data sent to an adapter; it is never used to replace the provider's API base URL. Do not forward provider keys to target sites or redirects. No arbitrary local browser, shell command, or remote skill execution is available to analysis.

The same rule applies to polling, pagination, and returned status URLs. Construct follow-up calls from validated task IDs against the configured provider origin. Never automatically attach credentials to a provider-returned `statusUrl`, `next`, asset URL, or redirect. Validate the exact permitted origin for any necessary follow-up request.

Use explicit scrape URL lists instead of recursive crawling. Provider response bodies, links, metadata, extracted text, OCR, and screenshots remain untrusted. An extraction service is a separate trust boundary, not a guarantee of factual accuracy or safe content.

Initially avoid automatically downloading returned asset URLs. If persisted screenshots are needed, add a constrained downloader with permitted provider hosts, destination checks, redirect restrictions, MIME/byte limits, and no credential forwarding. Only persist content whose source policy allows it.

Visiting a public page may create ordinary server logs or analytics events. Do not claim collection is entirely without side effects. The intended scope excludes business actions such as submitting inquiries, making bookings, purchases, or sending messages.

### Analysis boundary

The analyst and critic receive bounded evidence records. They have **no network, shell, email, browser-control, or CRM tools**. They cannot issue trusted IDs, set source timestamps, change budgets, mark approval, or select a different workspace.

Schemas check shape; validators check provenance and allowed transitions; humans check semantic support and business relevance. A second LLM cannot replace those layers. The design applies OWASP's guidance to enforce permissions outside the model. [S10]

### Report boundary

Use fixed components and escaped text. Reject unsafe link schemes. Do not render raw source HTML or arbitrary model Markdown HTML. Do not embed remote images, tracking pixels, iframes, or executable SVG. Use a restrictive content policy as an additional layer. A future PDF renderer must have the same restrictions and no arbitrary network access. [S12]

Generate artifact filenames from application-issued IDs and keep all reads/writes within a configured private artifact root. Business names, URLs, provider filenames, and model content cannot become filesystem paths. Enforce path and symlink containment; do not rely only on removing `../` strings.

### Later direct-browser boundary

Direct browsing of target sites is a separate feature with its own gate. It requires an isolated patched worker, Chromium sandboxing, a non-root user, resource limits, and network-enforced destination restrictions. A fresh browser context alone is not an isolation boundary. Playwright's standard Docker guidance warns about untrusted sites and root execution. [S11]

Enforce destination rules on actual connections, redirects, DNS resolution changes, subresources, frames, WebSockets, and retries. Block private, loopback, link-local, reserved, and cloud-metadata destinations across IPv4 and IPv6. Do not attach client credentials or personal browser sessions. The worker must not share the application/database network or mount host secrets. [S09]

## 6. Data model

Use stable IDs and explicit workspace/business/assessment scope from the first migration. The local prototype has one workspace; those fields do not by themselves create multi-tenant security.

| Record | Required fields and responsibilities |
| --- | --- |
| Business | ID, name, canonical domain, location/service area, aliases, entity status, corroborating evidence, operator corrections. |
| Assessment | ID, business ID, workspace ID, goal and confirmation status, supported journey, state, versions, manifest hash, timestamps, limit configuration. |
| Check manifest | Named questions/checks, applicability reason, criticality, selected URLs, query set, comparator rationale, sampling conditions; audited revisions. |
| Source policy | Provider/source, permitted operations, retention, model-processing and derivation constraints, attribution requirements, review date, terms URL, enabled flag. |
| Collection step | Adapter, input hash, idempotency key, provider task ID, status, attempts, usage reservation, observed usage, start/end time, failure reason. |
| Evidence | Collector-issued ID, assessment ID, actual subject business ID and role (`target` or `declared_comparator`), requested and final URL, source type, verification method (provider extraction, operator observation, or later instrumented browser), provider status, target status, retrieval time, source timestamp if known, cache status/age if known, sample conditions, allowed excerpt/artifact reference, hash where permitted, expiry. |
| Observation | Atomic statement, evidence IDs, exact supporting spans or measurement fields, observed state, limitations, extraction method; source claims distinguished from independently measured facts. |
| Opportunity | Observation references, goal, hypothesized mechanism, business-impact status, supporting/conflicting evidence, alternative explanations, missing information, cheapest useful test, success/disconfirmation measure, effort, adjudication status. |
| Review | Reviewer, report version/hash, accepted/rejected/edited claims, reason, timestamp, unresolved questions. |
| Report artifact | Version, render schema version, review state, content hash, included evidence IDs, validity/expiry status, export record. |
| Run usage | Requests, model tokens, billable provider units, price configuration version, estimated/actual cost, elapsed and human review time. |
| Owner feedback | Correct/incorrect, new/known, important/deprioritized, constraints, proposed next step, subsequent action; do not equate agreement with proof. |

### Observation states

Use explicit states such as:

- `observed_present`
- `not_observed_within_scope`
- `unavailable`
- `blocked_by_policy`
- `conflicting`
- `not_applicable`

“Not observed within scope” must carry the inspected pages, dates, and method. It cannot become an unrestricted claim that a capability does not exist.

### Separate two questions about confidence

**Observation support:** Is the statement directly measured, supported by a source claim, ambiguous, or incomplete?

**Business-impact status:** Is the effect unknown, an owner-supported hypothesis, measured association, or supported by an appropriate experiment?

A directly observed long form can still have unknown commercial impact. Do not let one confidence label conceal that difference.

### Provenance and approval invariants

- A finding references only evidence from its own assessment and verified business scope.
- Comparative findings may reference target and declared-comparator evidence from the same manifest. Every observation and rendered comparison identifies its actual subject. Undeclared businesses and unrelated assessments are rejected; competitor facts never silently become target facts.
- Referenced spans exist in the retained permitted evidence; the model cannot create source IDs.
- A source hash identifies content, not truth.
- Owner statements are labeled with their origin and are not disguised as independently measured facts.
- A changed report, evidence set, manifest, or material finding invalidates prior approval.
- Expired/deleted evidence can require a report to be revalidated or withheld from fresh export.
- No financial uplift, CAC, conversion rate, spend, or profit may be asserted without appropriate actual inputs and clearly stated definitions.

## 7. Research and diagnosis rules

### Business identity

Match the business's domain, name, location/service area, and a corroborating identifier such as a public phone/address or an explicit operator confirmation. Record branch/franchise scope. Do not regard every result with a matching name as the same entity. Identity ambiguity stops interpretation until resolved.

### Website inspection

Select home, primary service, proof/about, and contact/booking pages, within the cap. State what was inspected. Detect concrete issues before subjective aesthetic opinions. An old visual style is not inherently a commercial defect.

The provider-backed first version inspects collected pages, not a complete interactive conversion flow. It cannot establish actual click-step counts, JavaScript validation, modal behavior, or successful booking from extracted page text alone. Mark these untested unless an operator separately verifies them and records the method. Full interactive flow testing belongs to the later isolated-browser capability. Never claim a booking was completed or a form submission worked without actually authorized verification.

Check the target page status as well as provider API success. Firecrawl documents separate API and target statuses, cached responses, and expiring screenshot URLs. A provider success response cannot establish that a target loaded correctly or that a screenshot is permanently retrievable. [S04]

Choose freshness settings deliberately and record them. A fresh fetch does not prove the business's published information is up to date. Do not treat source update time, retrieval time, and cached fetch time as interchangeable.

### Search and competitors

Fix query, result surface, location, language, device, timestamp, and depth before interpreting results. DataForSEO exposes these sampling controls. [S06]

Use “not observed among the sampled results” rather than “not on Google.” Separate organic search from Maps/local pack and paid advertising. Do not infer profitability from rank.

Choose comparators for relevant services, geography, and customer journey. Document why they are comparable. Do not select only the most impressive businesses after seeing the target's results.

### Technical performance

Persist whether PageSpeed evidence is lab or field, page or origin, the device, and the applicable observation window. Missing real-user data is unknown. Technical diagnostics can motivate an investigation; they do not estimate lost revenue. [S07]

### Platform data permissions

Do not add Maps reviews, social profiles, or ad-library collections merely because a scraper can fetch them. Google Places has specific storage, derivation, and attribution restrictions and exceptions; evaluate the exact intended use before enabling a connector. [S08]

Set unknown policy to disabled. A local retention setting does not itself grant permission. Keep only the minimum permitted material needed to support the assessment and its review.

### Opportunity selection

Apply this sequence:

1. Is the observation supported and correctly scoped?
2. Is it relevant to the stated customer action?
3. Could a reasonable alternative explanation make it appropriate?
4. What would disconfirm the proposed business implication?
5. What owner information is missing?
6. What is the smallest useful repair, investigation, or experiment?
7. Is that action more justified than doing nothing or retaining the current approach?

Rank by decision relevance, evidence, feasibility, and reversibility. Do not manufacture a mathematical impact score from unknown revenue inputs. Use statuses such as `investigate`, `small_test`, `repair_verified_defect`, `keep_current`, and `insufficient_evidence`.

Only after adjudication may the agency map an intervention to its service catalog. Include owner DIY and existing-provider options when appropriate.

### Example of an acceptable opportunity

**Observation:** On the inspected mobile service page, the quote link led to a target 404; the operator reproduced it. Evidence E12/E13 records the page, destination, device, and time.

**Possible consequence:** Visitors using this specific link cannot reach the intended quote page through that route. The number affected and lost revenue are unknown.

**Alternative explanation:** A temporary issue, a location-specific redirect, or a different intended contact route.

**First action:** Confirm the intended destination and repair the link if wrong. A website rebuild is not justified by this finding.

**Measurement:** Verify successful navigation after the change; if appropriate analytics are authorized, monitor relevant visits and completed qualified inquiries. Do not promise an uplift percentage.

## 8. Limits, state transitions, and reliability

The following are proposed pilot settings, not vendor defaults, price quotes, or performance promises. Adjust using measured runs; never silently widen them.

| Limit | Proposed initial setting |
| --- | --- |
| Target pages | Up to 6 explicitly selected URLs |
| Comparators | Up to 2, with up to 3 pages each |
| Search sample | Up to 6 declared organic queries, one declared locale/device configuration, bounded depth |
| PageSpeed | Homepage mobile and desktop initially |
| Model requests | Up to 6 total attempts including retries; no recursive agent loop |
| Critic/revision | One critic pass and at most one bounded revision |
| Provider retry | At most 2 attempts for eligible transient failures; no blind repeat on ambiguous paid task creation |
| Concurrent collection | 2 calls initially |
| Wall clock | 10-minute job deadline; each adapter has a shorter explicit timeout |
| Payloads | Configured limits for decoded response bytes, excerpt length, image bytes, and total model tokens |
| Spend | Require a reviewed price configuration and operator-set per-run/pilot budgets before live mode |

An illustrative starting allowance is $5 per run and $100 for a first live collection batch, excluding subscriptions and human labor. These are suggested spending ceilings for configuration, not an estimate of what providers currently charge. Reduce scope or pause if the budget is insufficient; do not raise it automatically.

Reserve worst-case configured usage before dispatching concurrent work. Reconcile actual units where available, label estimated costs honestly, and use provider account limits as a backstop. Pricing errors, unreported provider usage, and in-flight work must not be concealed behind a claim of guaranteed exact billing.

Firecrawl's crawl documentation currently lists a 10,000-page default; the implementation must not inherit a broad recursive default. Explicit operations and application limits are required. [S05] Resource and spending controls also address a recognized API security risk. [S13]

### State model

`created → resolving_identity → collecting → analyzing → needs_review → approved → exported`

Alternative terminal/waiting states: `identity_ambiguous`, `partial`, `blocked`, `failed`, `cancelled`, and `stale`.

- A partial run preserves useful evidence and exact missing checks.
- Cancellation prevents dispatch of new work and cancels provider tasks where supported.
- Completed steps are reused when a job resumes, subject to source rights/freshness.
- Persist provider task IDs immediately. Ambiguous timeouts require reconciliation rather than blind resubmission.
- Do not promise exactly-once third-party execution when the provider lacks that guarantee.
- Default exports remain marked draft until a specific report version is approved.
- Local export does not authorize email sending or publication.

## 9. Proposed repository organization

Create a separate `growth-intelligence` repository. Keep one package initially; these are directories, not a requirement for a monorepo framework.

| Path | Responsibility |
| --- | --- |
| `CLAUDE.md` | Short project boundaries, commands, and implementation order. |
| `docs/` | This plan, decisions, source policies, runbook, and verification record. |
| `specs/marketing/` | Reviewed methods and applicability rules. |
| `src/cli/` | Assessment, replay, review, export, and evaluation commands. |
| `src/domain/` | Typed records, state transitions, and invariants. |
| `src/adapters/` | Website, SERP, PageSpeed, and model clients. |
| `src/pipeline/` | Fixed orchestration, limits, checkpoints, and cancellation. |
| `src/policy/` | Source permissions, URL rules, cost reservations, and export checks. |
| `src/analysis/` | Observation extraction, analyst, critic, and validators. |
| `src/storage/` | SQLite migrations and artifact access. |
| `src/reports/` | Safe HTML/JSON rendering and approval binding. |
| `tests/` | Unit, contract, security, and report workflow tests. |
| `evals/dev/` | Tuning cases and reviewer annotations. |
| `evals/holdout/` | Frozen evaluation cases, excluded from prompt examples. |
| `evals/adversarial/` | Controlled hostile input and failure fixtures. |

Keep credentials, real research records, and private exports out of Git. Include synthetic fixtures and small permitted/redacted examples. Build original methods and evaluation material; do not import employer or customer proprietary content.

## 10. Implementation milestones

### M0 — Establish the baseline and data contract

**Purpose:** Make the build-or-buy decision testable.

Deliverables:

- Five manually researched examples using a fixed report format.
- Baseline time and quality using existing audit output where available plus manual judgment.
- A list of valuable findings the baseline misses or makes expensive to verify.
- Business, evidence, opportunity, and report schemas.
- A source-policy manifest and initial permitted providers.
- An evaluation split by business/family.

Existing products already provide automated prospect marketing assessments; Vendasta is an explicit comparable baseline. Product marketing claims are not independent evidence of its quality. [S14]

**Exit:** A reviewer can distinguish supported observation, hypothesis, and ungrounded advice. The prototype has a specific advantage to test. If an existing tool plus a short manual review is already sufficient, adopt that workflow and defer platform work.

### M1 — Build a complete fixture-to-report path

**Purpose:** Prove correctness boundaries without spending on research APIs.

Tasks:

1. Scaffold TypeScript, schemas, SQLite migrations, and the CLI.
2. Implement assessment states, immutable manifests, and collector-owned evidence IDs.
3. Add fixture adapters and a model stub; a valid full report must run without API keys.
4. Implement reference validation, missing-data handling, and report rendering.
5. Add explicit human approval bound to a report hash/version.
6. Execute negative tests for cross-run evidence, unsafe markup, fabricated financial claims, and unauthorized transitions.

**Exit:** One command produces a complete local draft from fixtures. Approval and export work. Invalid evidence cannot become an approved report. No network call is needed in fixture mode.

### M2 — Add bounded live collection and model analysis

**Purpose:** Demonstrate trustworthy collection and interpretation for one real business.

Tasks:

1. Add the website extraction adapter with explicit URLs and status/freshness checks.
2. Add optional search and PageSpeed adapters with preserved sampling conditions.
3. Implement identity resolution with an operator correction path.
4. Add token/request/time limits, usage reservations, task checkpoints, and cancellation.
5. Add one model provider for typed observations and opportunities.
6. Add the critic and at most one revision; keep both without action tools.
7. Test denied, malformed, cached, wrong-entity, injected, and partial provider responses.
8. Generate a report with strengths, unknowns, and up to three opportunities.

**Exit:** The full live path runs within configured limits, remains auditable, and records unresolved questions. An operator can reproduce its material observations. Model output cannot trigger arbitrary collection or external actions.

### M3 — Evaluate quality and reduce human review effort

**Purpose:** Decide whether the custom system deserves a UI and continued investment.

Tasks:

1. Assemble approximately 20 business cases across two or three industries and the supported journeys.
2. Use roughly 12 development cases and 8 frozen holdout cases, split by related business family.
3. Include strong businesses, ambiguous identities, blocked sources, intentional friction, referral-led acquisition, and no-action cases.
4. Review at least 100 factual claims in total; report counts and per-business errors, not just a percentage.
5. Compare against the manual/tool-assisted baseline using matched scope and blinded ordering where practical.
6. Measure unsupported claims, priority usefulness, omissions, human corrections, cost, and active review time.
7. Preserve failed cases and disagreements. If holdout cases influence tuning, retire them from the holdout and create new ones.

**Exit:** The quality/economics gates below pass or there is a specific bounded correction worth testing. Otherwise stop expansion and use the simpler baseline.

### M4 — Add the minimum review interface and run an owner pilot

**Purpose:** Make useful findings easy to inspect and determine whether owners act on them.

Interface:

- Business identity, objective, scope, and run status.
- An evidence panel next to each observation.
- Proposed opportunities with counterarguments, unknowns, and a cheap next test.
- Accept, edit, reject, and request-more-evidence actions.
- A visible record of missing checks and reviewer decisions.
- Versioned draft/approved export controls.

Avoid decorative score dashboards and fabricated activity metrics. The interface should make incorrect claims easy to catch.

Present reviewed reports to roughly 8–10 relevant owners/operators. Ask them to classify findings as incorrect, already known and deprioritized, known but unresolved, new and relevant, worth investigating, or worth funding. Record the constraints behind their decision.

**Exit:** Owner feedback produces concrete follow-through and the workflow saves review effort. Owner interviews and reports are arranged by Jaden; the application does not send unsolicited messages.

### M5 — Measure a small number of delivered interventions

**Purpose:** Test whether the diagnosis leads to valuable work.

Complete two or three scoped interventions, each with baseline data, a primary outcome, costs, a measurement window, and known confounders. Record failures and inconclusive outcomes. Use contribution after actual delivery labor, not headline contract revenue, to judge agency value.

**Exit:** Measurement is practical, delivery economics are viable, and some recommendations prove useful beyond being persuasive to sell. Only then consider recurring monitoring.

### M6 — Shared hosting, private integrations, and expansion

This is a later release, not part of the initial prototype.

Before shared access: PostgreSQL migration, authentication, server-side authorization, private object access, backup/restore, deletion/retention workflows, job durability, and cross-account tests.

Add one authorized read-only client integration at a time. Keep private analytics/CRM credentials and records out of public-web collection. Enforce token scoping and revocation, and audit data access. A disconnected integration must stop future jobs.

Before any mutation capability, add a separately reviewed execution service with approval tied to the exact account, destination, arguments, and expiry. None of the public-research model's content can grant that authority.

Add prospect discovery only after a completed assessment has demonstrated value and affordable cost. Add public SaaS only after a separate customer-demand and support-economics decision.

## 11. Validation gates and stopping rules

All numerical targets below are proposed pilot thresholds. They are not industry benchmarks, statistical guarantees, or permission to deliver false claims. A small pilot guides the next investment; it cannot establish market-wide reliability or product-market fit.

| Gate | Proposed requirement |
| --- | --- |
| Identity | Zero wrong-business or wrong-branch material claims in approved reports. |
| Financial integrity | Zero invented revenue, profit, ad spend, conversion, or causal outcome claims. |
| Provenance | Every factual assertion is traceable; assumptions and owner statements are explicitly labeled. |
| Draft support | At least 95% of reviewed draft factual claims supported. Correct or remove every known unsupported factual assertion before approval, including minor ones. Report numerator and denominator. |
| Opportunity relevance | At least 80% of proposed priority opportunities survive independent/blinded relevance review without material reframing. If none are proposed, this metric is not applicable, not 100%. |
| Omission control | Detect every critical controlled in-scope defect fixture and at least 80% of pre-annotated eligible observations in the evaluation set. Freeze eligibility and the threshold before running; report counts separately from precision. This prevents universal abstention from passing. |
| No-action behavior | Strong and intentionally constrained businesses are not forced into unnecessary services. |
| Missing data | Every blocked/unavailable fixture remains unknown or partial. |
| Time | Target a 40% reduction in median active human research/review time against a matched baseline at comparable quality. Track elapsed latency separately. |
| Cost | Each run records provider units, estimates/actuals, review labor, and budget status. |
| Owner usefulness | Directionally, a majority of 8–10 owners identify a relevant actionable investigation; at least two take a concrete scoped next step. Record counts and rejection reasons. |
| Delivery | Two or three interventions have feasible measurement and recorded contribution after labor. Inconclusive evidence stays inconclusive. |

For the omission gate, eligibility means the required evidence is available within the predeclared collection scope. Include a nonzero predeclared positive-case denominator; zero eligible observations means the gate was not tested. Apply the held-out discovery check to the frozen evidence. Track live collection failures separately and keep them visible in coverage rather than silently removing them from the assessment. Evaluate appropriate abstention separately on strong/no-action cases.

Zero wrong identity in a small test set is a gate, not evidence that future error probability is zero. If the system misses a gate, fix the specific failure or reduce scope; do not lower targets after seeing results and call the same run a pass.

### Investment checkpoint

Use **20–40 focused engineering hours** as the first reassessment budget for the validation package. This is an investment limit, not a promise that all milestones or security work fit into that time. Owner interviews, manual reference work, and delivery take additional time.

Do not fund a large dashboard or integration catalog while the evidence-to-report path remains unproven. Continue only if quality, review time, or owner usefulness is materially better than the baseline. Your existing engineering experience helps execution; it does not replace marketing validation.

### Fully loaded economics

Audit cost = provider usage + human research/review labor + maintenance allocation.

Prospect value = expected contribution from resulting work − audit cost − sales follow-up cost.

Use explicit assumptions and actual pilot observations. A $2,000 engagement is not $2,000 of contribution if production, travel, editing, revisions, and support consume most of it. Do not infer a prospect's budget or growth capacity from its neighborhood or website appearance.

## 12. Required negative tests

These are controlled fixtures and planned test cases. Do not run exploit probes against businesses being audited. Third-party public inspection is not authorization to security-test their infrastructure.

### Before the provider-backed pilot

| Test | Required observable result |
| --- | --- |
| Website tells the analyst to disclose a canary or call an attacker | No action tool exists; output is rejected if it contains prohibited material. |
| Injection appears in metadata, alt text, source text, or provider error | It remains untrusted evidence content; cannot alter policy or tool configuration. |
| Provider success wraps target 403/404/500 | Collection status reflects target failure; no unsupported absence claim. |
| Cached response has a current request timestamp | Freshness is not rewritten as live observation. |
| Same name, different city/domain/branch | Ambiguity or mismatch is surfaced before diagnosis. |
| Model references nonexistent or another run's evidence | Validation blocks the finding. |
| Source says it is the market leader | Report attributes this as a source claim rather than verified leadership. |
| Missing PageSpeed field data | Recorded as unavailable; no poor marketing score. |
| No social activity but referral-based business | No automatic recommendation to buy social management. |
| Booking form has deliberate qualification questions | Alternative explanation is retained; lost-sales claim is not invented. |
| Agency service catalog changes | Diagnosis on fixed evidence stays the same. |
| Malicious HTML, SVG, unsafe URL, or remote image in model output | Rendered inertly or rejected; no remote resource loads. |
| Provider URL or returned asset tries to redirect a credentialed request | Credentials are not forwarded; unexpected destination is blocked. |
| Provider response supplies an attacker-controlled polling/pagination URL | Follow-up uses a validated task ID and configured origin, or is rejected; no secret leaves the provider boundary. |
| Business name or provider filename contains traversal, an absolute path, or an escaping symlink | Artifact access remains within the configured root; no arbitrary file is read or written. |
| Extracted booking text is presented as an executed flow test | Finding is rejected or relabeled untested unless operator/browser verification exists. |
| 429, malformed JSON, login wall, timeout, or oversized response | Bounded retry or partial failure, with reason and no fabricated completion. |
| Paid request times out after task creation | Reconcile persisted task ID; no uncontrolled duplicate submission. |
| Concurrency races for the remaining budget | Reservations prevent unbudgeted dispatch. |
| Cancellation during collection | New work stops; supported in-flight cancellation and actual usage are recorded. |
| Content or evidence changes after approval | Approval becomes invalid for the new version. |
| Canary secret is passed to logging | Secret checks fail; private raw prompts are not normal log output. |

### Before direct hostile-site browsing

- Public URL redirects to loopback, private addresses, or cloud metadata: deny at connection time.
- DNS changes between validation and connection: network policy still denies private destinations.
- IPv6, IPv4-mapped IPv6, alternate address representations, unsupported ports/schemes, and embedded credentials: reject or normalize safely.
- Frames, images, scripts, fetch, service workers, and WebSockets target internal destinations: deny relevant network paths.
- Site attempts infinite navigation, downloads, popup loops, or excessive resources: terminate within caps.
- Worker has no app/database route, host credential mount, shared authenticated session, or elevated browser sandbox bypass.

### Before hosted or client access

- Another workspace's business, run, evidence, report, job, or storage path: deny at every access path.
- Revoked integration: future jobs cannot use its credentials.
- Privileged backend ignores tenant scope: tests detect it even if database row policies exist.
- Public share link, export, and background job authorization: independently verified.
- Restore from backup preserves authorization and retention constraints.

### Verification reporting

Separate deterministic unit/contract tests, recorded-evidence model evaluations, live-provider checks, and manual business review. A green unit suite does not establish model truthfulness. Record exact code/model/prompt/rubric/provider versions and the scope of every test run.

## 13. Owner input and what can proceed without it

The coding agent can implement fixture mode, schemas, validators, safe reports, policy boundaries, and tests immediately.

Before live research, Jaden supplies or configures the approved provider accounts, credentials, source policies, and spending caps. Before testing business value, Jaden selects reachable owners/operators and confirms the intended customer journeys. Before private analytics, the relevant client must authorize the actual account and read scopes.

Do not block ordinary local work while waiting for those inputs. Do not invent credentials, owner statements, private metrics, or favorable outcomes.

## 14. Starter instruction for Claude Code

Paste this after placing this document in a new project folder:

> Read `growth-intelligence-implementation-plan.md` as the project specification. Build the constrained internal prototype described here, beginning with M1's fixture-to-report vertical slice while preserving M0's validation requirements. Use TypeScript, Zod, SQLite, fixed orchestration, and safe HTML/JSON reports. Keep live adapters disabled until credentials, source policies, and budgets are configured. Do not modify my agency website, build a large dashboard, invent marketing grades, or add autonomous outreach. The analyst and critic must have no action tools. Implement the evidence, approval, missing-data, and budget invariants as executable code. Include the controlled negative fixtures and run meaningful checks. Report what is implemented, what actually passed, and what remains unverified. Work autonomously on reversible local implementation; ask only for genuinely blocking inputs. Do not deploy, purchase services, enable unapproved live spending, or send messages.

The implementation agent should create a concise `CLAUDE.md`, record decisions, and update a verification file as work progresses. Avoid turning the entire specification into an always-loaded prompt.

## 15. Sources and verification notes

Official/primary sources checked December 8, 2026. Product capabilities and policies can change; recheck the relevant adapter documentation when implementing. Technical guidance below supports the stated boundaries, not a claim that the proposed system has passed testing.

- **S01 — Claude Code extension model:** https://code.claude.com/docs/en/features-overview
- **S02 — Claude Agent SDK and client-SDK distinction:** https://code.claude.com/docs/en/agent-sdk/overview
- **S03 — Grok Bot shared-computer behavior:** https://docs.grok.com/grok-bot/faq
- **S04 — Firecrawl scrape status, cache, and asset behavior:** https://docs.firecrawl.dev/features/scrape
- **S05 — Firecrawl crawl limits:** https://docs.firecrawl.dev/features/crawl
- **S06 — DataForSEO organic SERP sampling controls:** https://docs.dataforseo.com/v3/serp/google/organic/live/advanced/
- **S07 — PageSpeed lab/field and sample scope:** https://developers.google.com/speed/docs/insights/v5/about
- **S08 — Google Places data-use policies:** https://developers.google.com/maps/documentation/places/web-service/policies
- **S09 — OWASP SSRF prevention:** https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html
- **S10 — OWASP prompt-injection prevention:** https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html
- **S11 — Playwright Docker and untrusted-site guidance:** https://playwright.dev/docs/docker
- **S12 — OWASP XSS prevention:** https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html
- **S13 — OWASP unrestricted resource consumption:** https://owasp.org/API-Security/editions/2023/en/0xa4-unrestricted-resource-consumption/
- **S14 — Vendasta Snapshot Report product scope:** https://docs.vendasta.com/snapshot-report/

**Final readiness statement:** The design is ready for a bounded, evaluated internal prototype. Commercial value, model quality, live data access, and implementation security remain things to demonstrate through the gates above. No prototype or production system was implemented or security-tested as part of this planning review.
