import { createHash } from 'node:crypto';
import type { EvidenceSummary, ReportContent, ReportObservation, ReportOpportunity } from '../domain/schemas.js';
import { isId } from '../domain/ids.js';
import { parseHttpUrl } from '../policy/url.js';
import { sortEvidence, type ClientReport } from './client-view.js';
import {
  CHECK_LABEL,
  CRITICALITY_LABEL,
  DELIVERY_LABEL,
  DISPOSITION_LABEL,
  EFFORT_LABEL,
  EVIDENCE_STATUS_LABEL,
  formatTime,
  IDENTITY_STATUS_LABEL,
  IMPACT_LABEL,
  INTERVENTION_LABEL,
  JOURNEY_LABEL,
  label,
  PAGE_ROLE_LABEL,
  PROVIDER_STATUS_LABEL,
  SOURCE_TYPE_LABEL,
  STATE_LABEL,
  SUBJECT_ROLE_LABEL,
  SUPPORT_LABEL,
  UNKNOWN_EVIDENCE_STATUSES,
} from './labels.js';

/*
 * Safe rendering: every interpolated value is HTML-escaped unless it is a
 * SafeHtml fragment produced by this module's own `html` template. No raw model
 * or source HTML, no scripts, no remote images/fonts/frames. A restrictive CSP
 * (default-src 'none', style hash only) is an additional layer.
 *
 * Two audiences:
 *  - renderDraftHtml: INTERNAL review copy of a report version (all findings,
 *    review state, rejected model output, untrusted source excerpts).
 *  - renderClientHtml: client-facing view of an APPROVED version, rendered only
 *    from a ClientReport (see client-view.ts) — the same object exported as
 *    client JSON.
 */

const TOKEN = Symbol('safe-html');

export class SafeHtml {
  constructor(readonly value: string, token: symbol) {
    if (token !== TOKEN) throw new Error('SafeHtml can only be created by the html template.');
  }
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;');
}

function renderValue(v: unknown): string {
  if (v instanceof SafeHtml) return v.value;
  if (Array.isArray(v)) return v.map(renderValue).join('');
  if (v === null || v === undefined || v === false) return '';
  return escapeHtml(v);
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  let out = strings[0] ?? '';
  values.forEach((v, i) => {
    out += renderValue(v) + (strings[i + 1] ?? '');
  });
  return new SafeHtml(out, TOKEN);
}

/** Only http(s) links without credentials are rendered as anchors. */
export function safeLink(url: string | null | undefined, text?: string): SafeHtml {
  if (!url) return html`<span class="muted">—</span>`;
  const parsed = parseHttpUrl(url);
  if (!parsed) return html`<span class="unsafe">[link not rendered: unsupported or unsafe URL]</span>`;
  return html`<a href="${parsed.toString()}" rel="noopener noreferrer nofollow" referrerpolicy="no-referrer">${text ?? parsed.toString()}</a>`;
}

function evidenceAnchor(id: string): SafeHtml {
  return isId('evidence', id) ? html`<a class="ev" href="#${id}">${id}</a>` : html`<span class="unsafe">${id}</span>`;
}

const anchors = (ids: string[]) => html`${ids.map((id, i) => html`${i > 0 ? ', ' : ''}${evidenceAnchor(id)}`)}`;

const CSS = `
:root{--ink:#1d2433;--muted:#566070;--line:#d9dde5;--bg:#fbfaf7;--card:#fff;--accent:#2f5d50;--warn:#8a4b00;--bad:#8b1e2d;--link:#1f4e8c}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 'Segoe UI',system-ui,-apple-system,Roboto,'Helvetica Neue',Arial,sans-serif;font-variant-numeric:lining-nums tabular-nums}
main{max-width:980px;margin:0 auto;padding:24px 28px 64px}
h1{font-size:26px;line-height:1.2;margin:0 0 4px}
h2{font-size:18px;line-height:1.3;margin:36px 0 10px;padding-bottom:6px;border-bottom:2px solid var(--ink)}
h3{font-size:15px;line-height:1.35;margin:0 0 6px}
p{margin:6px 0}
a{color:var(--link);overflow-wrap:anywhere}
.banner{padding:9px 28px;font-size:13px;border-bottom:1px solid}
.banner strong{letter-spacing:.04em}
.banner.draft{background:#fff3c4;color:#5e4600;border-color:#e6d48a}
.banner.approved{background:#e3efe9;color:#23463c;border-color:#b9d3c6}
.banner.synthetic{background:#f1e6f5;color:#55276a;border-color:#dcc4e6}
.banner.stub{background:#e8edf6;color:#2c3e66;border-color:#c5d0e6}
.meta{color:var(--muted);font-size:13px}
.card{background:var(--card);border:1px solid var(--line);border-radius:6px;padding:14px 16px;margin:10px 0}
.outcome{border-left:5px solid var(--accent)}
.tag{display:inline-block;font-size:12px;line-height:1.6;padding:0 7px;border-radius:10px;border:1px solid var(--line);margin:0 4px 3px 0;color:var(--muted);background:#f6f7f9}
.tag.good{color:var(--accent);border-color:#b9d3c6}
.tag.unknown{color:var(--warn);border-color:#e6c79a;background:#fff8ec}
.tag.bad{color:var(--bad);border-color:#e0b4bb;background:#fdf3f4}
.subject{font-size:12px;color:var(--muted)}
.subject.cmp{color:#6b3fa0}
table{width:100%;border-collapse:collapse;font-size:13px;line-height:1.45;margin:8px 0}
th,td{text-align:left;vertical-align:top;border-bottom:1px solid var(--line);padding:6px 8px;overflow-wrap:break-word}
td.nowrap{white-space:nowrap}
th{color:var(--muted);font-weight:600}
dl{display:grid;grid-template-columns:minmax(120px,190px) minmax(0,1fr);gap:4px 14px;margin:8px 0;font-size:14px}
dt{color:var(--muted);font-size:13px}
dd{margin:0;min-width:0;overflow-wrap:anywhere}
ul{margin:4px 0 4px 20px;padding:0}
blockquote{margin:6px 0;padding:6px 10px;border-left:3px solid var(--line);background:#f6f7f9;white-space:pre-wrap;font-size:13px;overflow-wrap:anywhere}
.untrusted{border-left-color:#e6c79a}
.injection{border:1px solid #e6c79a;border-left:4px solid var(--warn);background:#fff8ec;padding:8px 10px;border-radius:4px;margin:6px 0}
.injection .warn{color:var(--warn);font-weight:600;font-size:13px}
.ev,code{font-family:Consolas,'Cascadia Mono',Menlo,monospace;font-size:12px;overflow-wrap:anywhere}
.muted{color:var(--muted)}
.unsafe{color:var(--bad);font-family:Consolas,monospace;font-size:12px}
.rejected-item{opacity:.8}
.blockers{border-left:5px solid var(--warn)}
footer{max-width:980px;margin:0 auto;padding:0 28px 40px;color:var(--muted);font-size:12px;overflow-wrap:anywhere}
@media (max-width:640px){
main{padding:16px 14px 48px}
.banner{padding:8px 14px}
h1{font-size:22px}
h2{margin-top:28px}
.card{padding:12px}
dl{grid-template-columns:minmax(0,1fr);gap:0}
dt{margin-top:8px}
table.stack thead{display:none}
table.stack,table.stack tbody,table.stack tr,table.stack td{display:block;width:100%}
table.stack tr{border-bottom:1px solid var(--line);padding:6px 0}
table.stack td{border:0;padding:2px 0;overflow-wrap:anywhere;white-space:normal}
table.stack td[data-label]::before{content:attr(data-label) ': ';color:var(--muted);font-size:12px}
footer{padding:0 14px 32px}
}
@media print{
@page{margin:14mm 12mm}
body{background:#fff;font-size:10.5pt}
main{max-width:none;padding:0}
.banner{-webkit-print-color-adjust:exact;print-color-adjust:exact;border:1px solid;border-radius:3px;margin:0 0 4px;padding:5px 8px}
.card:not(.opportunity),.injection,tr,blockquote,li,dd{break-inside:avoid;page-break-inside:avoid}
h2,h3{break-after:avoid;page-break-after:avoid}
.tag{-webkit-print-color-adjust:exact;print-color-adjust:exact}
a{color:var(--ink)}
footer{max-width:none;padding:12px 0 0}
}
`;

const STYLE_HASH = createHash('sha256').update(CSS, 'utf8').digest('base64');
export const CONTENT_SECURITY_POLICY = `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; img-src 'none'; font-src 'none'; script-src 'none'; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'`;

function stateTone(state: string): string {
  if (state === 'observed_present' || state === 'ok') return 'good';
  if (state === 'conflicting' || state === 'target_error') return 'bad';
  if (['blocked_by_target', 'blocked_by_policy', 'unavailable', 'untested', 'unknown'].includes(state)) return 'unknown';
  return '';
}

function page(title: string, banners: SafeHtml, body: SafeHtml, footer: SafeHtml): string {
  return html`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${new SafeHtml(CSS, TOKEN)}</style>
</head>
<body>
${banners}
<main>
${body}
</main>
<footer>${footer}</footer>
</body>
</html>`.value;
}

const coverageLine = (c: ReportContent['coverage']) =>
  html`<div class="meta">Checks: ${c.checksTotal} total · ${c.determinate} determinate · ${c.blockedOrUnavailable} blocked or unavailable · ${c.conflicting} conflicting · ${c.untested} untested · ${c.unknown} unknown. These are counts, not a score.</div>`;

// =============================================================== internal draft

export interface DraftRenderOptions {
  contentHash: string;
  blockers: string[];
}

function subjectLine(o: ReportObservation): SafeHtml {
  return html`${o.subjects.map((s) => html`<span class="subject ${s.role === 'target' ? '' : 'cmp'}">${label(SUBJECT_ROLE_LABEL, s.role)}: ${s.name}</span> `)}`;
}

function reviewTag(review: ReportObservation['review']): SafeHtml {
  return html`<span class="tag ${review.decision === 'rejected' ? 'bad' : review.decision === 'pending' ? 'unknown' : ''}">review: ${review.decision}</span>`;
}

function draftObservation(o: ReportObservation): SafeHtml {
  return html`<div class="card ${o.review.decision === 'rejected' ? 'rejected-item' : ''}">
<h3>${o.id} · ${o.statement}</h3>
<div>${subjectLine(o)}</div>
<div><span class="tag ${stateTone(o.state)}">${label(STATE_LABEL, o.state)}</span><span class="tag">${label(SUPPORT_LABEL, o.support)}</span><span class="tag" title="${o.checkId}">check: ${label(CHECK_LABEL, o.checkId)}</span>${o.isStrength ? html`<span class="tag good">strength</span>` : ''}${reviewTag(o.review)}</div>
<div class="meta">Evidence: ${o.evidenceRefs.map((r, i) => html`${i > 0 ? ', ' : ''}${evidenceAnchor(r.evidenceId)}${r.field ? html` <span class="muted">(${r.field})</span>` : ''}`)}</div>
${o.evidenceRefs.filter((r) => r.quote).map((r) => html`<blockquote class="untrusted">${r.quote}</blockquote>`)}
${o.scope ? html`<div class="meta">Scope: ${anchors(o.scope.inspectedEvidenceIds)} — ${o.scope.method}</div>` : ''}
${o.limitations.length ? html`<div class="meta">Limitations:</div><ul>${o.limitations.map((l) => html`<li>${l}</li>`)}</ul>` : ''}
${o.review.reason ? html`<div class="meta">Reviewer note: ${o.review.reason}</div>` : ''}
</div>`;
}

function opportunityFields(p: {
  basedOn: string[];
  hypothesis: string;
  mechanism: string;
  alternatives: string[];
  missing: string[];
  action: string;
  who: string[];
  test: string;
  success: string;
  disconfirm: string;
  evidence: string[];
}): SafeHtml {
  return html`<dl>
<dt>Based on observations</dt><dd>${p.basedOn.join(', ')}</dd>
<dt>Hypothesis</dt><dd>${p.hypothesis}</dd>
<dt>Mechanism</dt><dd>${p.mechanism}</dd>
<dt>Alternative explanations</dt><dd><ul>${p.alternatives.map((a) => html`<li>${a}</li>`)}</ul></dd>
<dt>Missing information</dt><dd><ul>${p.missing.map((a) => html`<li>${a}</li>`)}</ul></dd>
<dt>Proposed action</dt><dd>${p.action}</dd>
<dt>Who could do it</dt><dd>${p.who.join('; ')}</dd>
<dt>Cheapest useful test</dt><dd>${p.test}</dd>
<dt>Success measure</dt><dd>${p.success}</dd>
<dt>Disconfirmation</dt><dd>${p.disconfirm}</dd>
<dt>Supporting evidence</dt><dd>${p.evidence.length ? anchors(p.evidence) : '—'}</dd>
</dl>`;
}

function draftOpportunity(p: ReportOpportunity): SafeHtml {
  return html`<div class="card opportunity ${p.review.decision === 'rejected' ? 'rejected-item' : ''}">
<h3>${p.id} · ${p.title}</h3>
<div><span class="tag">${label(INTERVENTION_LABEL, p.intervention.status)}</span><span class="tag">effort: ${label(EFFORT_LABEL, p.effort)}</span><span class="tag">business impact: ${label(IMPACT_LABEL, p.hypothesis.businessImpactStatus)}</span>${reviewTag(p.review)}</div>
${opportunityFields({
  basedOn: p.observationIds,
  hypothesis: p.hypothesis.statement,
  mechanism: p.hypothesis.mechanism,
  alternatives: p.alternativeExplanations,
  missing: p.missingInformation,
  action: p.intervention.action,
  who: p.intervention.deliveryOptions.map((d) => label(DELIVERY_LABEL, d)),
  test: p.cheapestTest,
  success: p.successMeasure,
  disconfirm: p.disconfirmationMeasure,
  evidence: p.supportingEvidenceIds,
})}
${p.review.reason ? html`<div class="meta">Reviewer note: ${p.review.reason}</div>` : ''}
</div>`;
}

/** Internal only. Page text addressing automated systems is attacker-controlled; it is shown inert and labeled. */
function draftExcerpt(e: EvidenceSummary): SafeHtml | '' {
  if (!e.excerpt) return '';
  if (e.flags.includes('instruction_like_text')) {
    return html`<div class="injection"><div class="warn">Contains instruction-like text (possible prompt injection). Treated as data; shown inert for review. Never included in client reports.</div><blockquote class="untrusted">${e.excerpt}</blockquote></div>`;
  }
  const what = e.sourceType === 'operator_observation' ? 'Operator statement' : 'Excerpt (untrusted website content, shown as text; internal only)';
  return html`<div class="meta">${what}:</div><blockquote class="untrusted">${e.excerpt}</blockquote>`;
}

function draftEvidence(e: EvidenceSummary): SafeHtml {
  return html`<div class="card" id="${isId('evidence', e.id) ? e.id : 'invalid-id'}">
<h3><code>${e.id}</code> · ${label(SOURCE_TYPE_LABEL, e.sourceType)} <span class="subject ${e.subjectRole === 'target' ? '' : 'cmp'}">${label(SUBJECT_ROLE_LABEL, e.subjectRole)}: ${e.subjectName}</span></h3>
<dl>
<dt>Status</dt><dd><span class="tag ${stateTone(e.status)}">${label(EVIDENCE_STATUS_LABEL, e.status)}</span>${e.statusDetail ? ` ${e.statusDetail}` : ''}</dd>
<dt>Requested URL</dt><dd>${safeLink(e.requestedUrl)}</dd>
${e.finalUrl && e.finalUrl !== e.requestedUrl ? html`<dt>Final URL</dt><dd>${safeLink(e.finalUrl)}</dd>` : ''}
<dt>Provider / website</dt><dd>provider ${label(PROVIDER_STATUS_LABEL, e.providerStatus)} · website HTTP ${e.targetStatus ?? '—'}</dd>
<dt>Method</dt><dd>${e.verificationMethod.replace(/_/g, ' ')} (${e.collectionMode}${e.device ? `, ${e.device}` : ''})</dd>
<dt>Retrieved</dt><dd>${formatTime(e.retrievedAt, true)}${e.replayedAt ? ` · replayed ${formatTime(e.replayedAt, true)}` : ''} · cache: ${e.cacheStatus}</dd>
<dt>Expires</dt><dd>${formatTime(e.expiresAt)}</dd>
<dt>Content hash</dt><dd><code>${e.contentHash ?? '—'}</code></dd>
${e.flags.length ? html`<dt>Flags</dt><dd>${e.flags.map((f) => html`<span class="tag ${f === 'instruction_like_text' ? 'unknown' : ''}">${f}</span>`)}</dd>` : ''}
</dl>
${draftExcerpt(e)}
</div>`;
}

function unknownItems(content: ReportContent): SafeHtml[] {
  const checks = content.checks.filter((c) => !['observed_present', 'not_observed_within_scope', 'not_applicable'].includes(c.result));
  // Only research gaps: a target error (e.g. HTTP 404) is a measured fact, not an unknown.
  const evidence = content.evidence.filter((e) => UNKNOWN_EVIDENCE_STATUSES.has(e.status));
  return [
    ...checks.map((c) => html`<li>${c.question} <span class="tag ${stateTone(c.result)}">${label(STATE_LABEL, c.result)}</span>${c.note ? html`<div class="meta">${c.note}</div>` : ''}</li>`),
    ...evidence.map(
      (e) => html`<li>${label(SOURCE_TYPE_LABEL, e.sourceType)} ${e.requestedUrl ? safeLink(e.requestedUrl) : ''} (${e.subjectName}) <span class="tag unknown">${label(EVIDENCE_STATUS_LABEL, e.status)}</span>${e.statusDetail ? html`<div class="meta">${e.statusDetail} · ${evidenceAnchor(e.id)}</div>` : ''}</li>`,
    ),
  ];
}

export function renderDraftHtml(content: ReportContent, opts: DraftRenderOptions): string {
  const strengths = content.observations.filter((o) => o.isStrength && o.review.decision !== 'rejected');
  const pending = [...content.observations, ...content.opportunities].filter((f) => f.review.decision === 'pending').length;
  const unknowns = unknownItems(content);
  const banners = html`<div class="banner draft"><strong>DRAFT — NOT APPROVED</strong> · version ${content.version} · INTERNAL review copy: contains unreviewed findings, rejected model output, and untrusted website text. Do not send.</div>
${content.synthetic ? html`<div class="banner synthetic"><strong>SYNTHETIC FIXTURE</strong> — fictional business and evidence created for testing. Not a real assessment.</div>` : ''}
${content.engine.isStub ? html`<div class="banner stub"><strong>STUB ANALYSIS</strong> — ${content.engine.statement}</div>` : ''}`;

  const body = html`<h1>${content.business.name}</h1>
<div class="meta">${content.business.domain} · ${content.business.location} · journey: ${label(JOURNEY_LABEL, content.scope.journey)} · ${content.scope.collectionMode} collection</div>

<div class="card blockers"><h3>Review status: ${opts.blockers.length ? `${opts.blockers.length} approval blocker(s)` : 'no approval blockers'} · ${pending} finding(s) pending</h3>
${opts.blockers.length ? html`<ul>${opts.blockers.map((b) => html`<li>${b}</li>`)}</ul>` : html`<p class="meta">Approve this exact version with its content hash.</p>`}
</div>

<h2>Outcome</h2>
<div class="card outcome">
<h3>${label(DISPOSITION_LABEL, content.outcome.disposition)} <span class="tag">set by ${content.outcome.setBy.replace(/_/g, ' ')}</span></h3>
<p>${content.outcome.rationale}</p>
<div class="meta">Objective: ${content.scope.objective}</div>
${coverageLine(content.coverage)}
</div>

<h2>Business identity</h2>
<div class="card">
<div><span class="tag good">${label(IDENTITY_STATUS_LABEL, content.business.identity.status)}</span></div>
<ul>${content.business.identity.basis.map((b) => html`<li>${b}</li>`)}</ul>
${content.business.identity.excludedCandidates.length
    ? html`<div class="meta">Similarly named businesses excluded from this assessment:</div><ul>${content.business.identity.excludedCandidates.map((c) => html`<li>${c.name} (${c.domain}, ${c.location}) — ${c.reason}</li>`)}</ul>`
    : ''}
</div>

<h2>Opportunities (${content.opportunities.filter((p) => p.review.decision !== 'rejected').length} of at most 3)</h2>
${content.opportunities.length ? content.opportunities.map(draftOpportunity) : html`<p class="muted">No opportunity is proposed. See the outcome above.</p>`}

<h2>Supported strengths</h2>
${strengths.length ? html`<ul>${strengths.map((s) => html`<li>${s.id}: ${s.statement}</li>`)}</ul>` : html`<p class="muted">No strengths were established from the inspected evidence.</p>`}

<h2>Observations</h2>
${content.observations.length ? content.observations.map(draftObservation) : html`<p class="muted">No validated observations.</p>`}

<h2>Checks</h2>
<table class="stack"><thead><tr><th>Check</th><th>Criticality</th><th>Result</th><th>Observations</th></tr></thead><tbody>
${content.checks.map((c) => html`<tr><td data-label="Check">${c.question}${c.note ? html`<div class="muted">${c.note}</div>` : ''}</td><td class="nowrap" data-label="Criticality">${label(CRITICALITY_LABEL, c.criticality)}</td><td class="nowrap" data-label="Result"><span class="tag ${stateTone(c.result)}">${label(STATE_LABEL, c.result)}</span></td><td data-label="Observations">${c.observationIds.join(', ') || '—'}</td></tr>`)}
</tbody></table>

<h2>Unknowns and research gaps</h2>
${unknowns.length ? html`<ul>${unknowns}</ul><p class="meta">Blocked or unavailable research is reported as unknown, not as a weakness of the business.</p>` : html`<p class="muted">None recorded.</p>`}

<h2>Questions for the owner</h2>
${content.openQuestions.length ? html`<ul>${content.openQuestions.map((q) => html`<li>${q}</li>`)}</ul>` : html`<p class="muted">None.</p>`}

<h2>Scope</h2>
<div class="card">
<table class="stack"><thead><tr><th>Page</th><th>Role</th><th>Subject</th></tr></thead><tbody>
${content.scope.pages.map((p) => html`<tr><td data-label="Page">${safeLink(p.url)}</td><td class="nowrap" data-label="Role">${label(PAGE_ROLE_LABEL, p.role)}</td><td data-label="Subject">${p.subjectName} (${label(SUBJECT_ROLE_LABEL, p.subjectRole).toLowerCase()})</td></tr>`)}
</tbody></table>
${content.scope.comparators.length ? html`<div class="meta">Declared comparators:</div><ul>${content.scope.comparators.map((c) => html`<li>${c.name} (${c.domain}) — ${c.rationale}</li>`)}</ul>` : ''}
<div class="meta">Manifest ${content.scope.manifestId} revision ${content.scope.manifestRevision} · hash <code>${content.scope.manifestHash}</code></div>
</div>

<h2>Limitations</h2>
<ul>${content.limitations.map((l) => html`<li>${l}</li>`)}</ul>

<h2>Evidence (internal detail)</h2>
<p class="meta">Evidence set hash <code>${content.evidenceSetHash}</code>. IDs were issued by collectors. A content hash identifies content, not truth.</p>
${sortEvidence(content.evidence).map(draftEvidence)}

${reviewSection(content)}`;

  const footer = html`INTERNAL draft · assessment ${content.assessmentId} · version ${content.version} · content hash <code>${opts.contentHash}</code> · engine ${content.engine.analyst} · code ${content.engine.codeVersion}`;
  return page(`DRAFT (internal) — ${content.business.name} — v${content.version}`, banners, body, footer);
}

function reviewSection(content: ReportContent): SafeHtml {
  return html`<h2>Review record (internal)</h2>
<div class="card"><h3>Critic (${content.reviewNotes.criticStatus.replace(/_/g, ' ')})</h3>
<p class="meta">Automated objection pass by ${content.engine.critic}. Agreement is not independent verification.</p>
${content.reviewNotes.criticObjections.length ? html`<ul>${content.reviewNotes.criticObjections.map((o) => html`<li><strong>${o.targetId ?? o.targetKey}</strong> [${o.severity}] ${o.objection} <span class="muted">Suggested: ${o.suggestedChange}</span></li>`)}</ul>` : html`<p class="muted">No objections.</p>`}
<div class="meta">Model calls: ${content.reviewNotes.modelAttempts} · revision applied: ${content.reviewNotes.revisionApplied ? 'yes' : 'no'}</div>
</div>
<div class="card"><h3>Rejected by validators (${content.reviewNotes.validationRejections.length})</h3>
<p class="meta">These findings never entered the report. Their text is shown escaped for audit.</p>
${content.reviewNotes.validationRejections.map((r) => html`<div class="rejected-item"><div><code>${r.modelKey}</code> (${r.kind})</div><blockquote class="untrusted">${r.text}</blockquote><ul>${r.issues.map((i) => html`<li><code>${i.code}</code> ${i.message}</li>`)}</ul></div>`)}
</div>`;
}

// ================================================================ client view

function clientObservation(o: ClientReport['observations'][number]): SafeHtml {
  return html`<div class="card">
<h3>${o.id} · ${o.statement}</h3>
<div>${o.subjects.map((s) => html`<span class="subject">${s.role}: ${s.name}</span> `)}</div>
<div><span class="tag">${o.state}</span><span class="tag">${o.support}</span><span class="tag">${o.check}</span></div>
${o.quotes.map((q) => html`<blockquote>${q.text}</blockquote>`)}
<div class="meta">Evidence: ${anchors(o.evidenceIds)}</div>
${o.scope ? html`<div class="meta">Inspected: ${anchors(o.scope.evidenceIds)} — ${o.scope.method}</div>` : ''}
${o.limitations.length ? html`<div class="meta">Limitations:</div><ul>${o.limitations.map((l) => html`<li>${l}</li>`)}</ul>` : ''}
</div>`;
}

function clientEvidence(e: ClientReport['evidence'][number]): SafeHtml {
  return html`<tr id="${isId('evidence', e.id) ? e.id : 'invalid-id'}"><td data-label="Evidence"><code>${e.id}</code><div>${e.kind}</div><div class="meta">${e.subject}</div></td><td data-label="Source">${e.url ? safeLink(e.url) : '—'}${e.finalUrl ? html`<div class="meta">redirected to ${safeLink(e.finalUrl)}</div>` : ''}</td><td data-label="Result">${e.status}${e.httpStatus !== null ? ` (HTTP ${e.httpStatus})` : ''}${e.detail ? html`<div class="meta">${e.detail}</div>` : ''}</td><td data-label="Collected">${e.collectedAt}${e.conditions ? html`<div class="meta">${e.conditions}</div>` : ''}</td><td data-label="Cited by">${e.citedBy.join(', ') || '—'}</td></tr>`;
}

export function renderClientHtml(c: ClientReport): string {
  const banners = html`<div class="banner approved"><strong>APPROVED REPORT</strong> · version ${c.approval.version} · approved by ${c.approval.reviewer} on ${formatTime(c.approval.approvedAt)}. This file is a fixed snapshot: if the approval is later superseded, this copy does not change. The issuing system records which version is current.</div>
${c.labels.syntheticNotice ? html`<div class="banner synthetic"><strong>SYNTHETIC FIXTURE</strong> — ${c.labels.syntheticNotice.replace(/^SYNTHETIC FIXTURE:\s*/, '')}</div>` : ''}
${c.labels.stubNotice ? html`<div class="banner stub"><strong>STUB ANALYSIS</strong> — ${c.labels.stubNotice}</div>` : ''}`;

  const body = html`<h1>${c.business.name}</h1>
<div class="meta">${c.business.domain} · ${c.business.location} · customer journey: ${c.journey}</div>

<h2>Outcome</h2>
<div class="card outcome">
<h3>${c.outcome.label}</h3>
<p>${c.outcome.rationale}</p>
<div class="meta">Objective: ${c.objective}</div>
${coverageLine(c.coverage)}
</div>

<h2>Opportunities (${c.opportunities.length} of at most 3)</h2>
${c.opportunities.length
    ? c.opportunities.map(
        (p) => html`<div class="card opportunity"><h3>${p.id} · ${p.title}</h3>
<div><span class="tag">${p.intervention}</span><span class="tag">effort: ${p.effort}</span><span class="tag">business impact: ${p.businessImpact}</span></div>
${opportunityFields({ basedOn: p.basedOnObservations, hypothesis: p.hypothesis, mechanism: p.mechanism, alternatives: p.alternativeExplanations, missing: p.missingInformation, action: p.proposedAction, who: p.whoCouldDoIt, test: p.cheapestTest, success: p.successMeasure, disconfirm: p.disconfirmationMeasure, evidence: p.evidenceIds })}
</div>`,
      )
    : html`<p class="muted">No opportunity is proposed. See the outcome above.</p>`}

<h2>What is working</h2>
${c.strengths.length ? html`<ul>${c.strengths.map((s) => html`<li>${s.statement} <span class="muted">(${s.observationId})</span></li>`)}</ul>` : html`<p class="muted">No strengths were established from the inspected evidence.</p>`}

<h2>Observations</h2>
${c.observations.length ? c.observations.map(clientObservation) : html`<p class="muted">No observations.</p>`}

<h2>Checks</h2>
<table class="stack"><thead><tr><th>Check</th><th>Criticality</th><th>Result</th><th>Observations</th></tr></thead><tbody>
${c.checks.map((k) => html`<tr><td data-label="Check">${k.question}${k.note ? html`<div class="muted">${k.note}</div>` : ''}</td><td class="nowrap" data-label="Criticality">${k.criticality}</td><td data-label="Result">${k.result}</td><td data-label="Observations">${k.observationIds.join(', ') || '—'}</td></tr>`)}
</tbody></table>

<h2>What we could not determine</h2>
${c.unknowns.length ? html`<ul>${c.unknowns.map((u) => html`<li>${u}</li>`)}</ul><p class="meta">Blocked or unavailable research is reported as unknown, not as a weakness of the business.</p>` : html`<p class="muted">None recorded.</p>`}

<h2>Questions for you</h2>
${c.ownerQuestions.length ? html`<ul>${c.ownerQuestions.map((q) => html`<li>${q}</li>`)}</ul>` : html`<p class="muted">None.</p>`}

<h2>Business identity</h2>
<div class="card">
<div><span class="tag">${c.business.identityStatus}</span></div>
<ul>${c.business.identityBasis.map((b) => html`<li>${b}</li>`)}</ul>
${c.business.excludedLookalikes.length ? html`<div class="meta">Similarly named businesses that were not assessed:</div><ul>${c.business.excludedLookalikes.map((x) => html`<li>${x.name} (${x.location}) — ${x.reason}</li>`)}</ul>` : ''}
</div>

<h2>Scope</h2>
<table class="stack"><thead><tr><th>Page</th><th>Role</th><th>Subject</th></tr></thead><tbody>
${c.scope.pages.map((p) => html`<tr><td data-label="Page">${safeLink(p.url)}</td><td class="nowrap" data-label="Role">${p.role}</td><td data-label="Subject">${p.subject}</td></tr>`)}
</tbody></table>
${c.scope.comparators.length ? html`<div class="meta">Declared comparators:</div><ul>${c.scope.comparators.map((x) => html`<li>${x.name} (${x.domain}) — ${x.rationale}</li>`)}</ul>` : ''}
${c.scope.collectedBetween ? html`<div class="meta">Evidence collected ${c.scope.collectedBetween.from} – ${c.scope.collectedBetween.to}.</div>` : ''}

<h2>Limitations</h2>
<ul>${c.limitations.map((l) => html`<li>${l}</li>`)}</ul>

<h2>Evidence</h2>
<p class="meta">Each finding above cites these records. Quotes are shown with the findings that use them.</p>
<table class="stack"><thead><tr><th>Evidence</th><th>Source</th><th>Result</th><th>Collected</th><th>Cited by</th></tr></thead><tbody>
${c.evidence.map(clientEvidence)}
</tbody></table>`;

  const footer = html`Client report · assessment ${c.assessmentId} · approved version ${c.reportVersion} · source content hash <code>${c.sourceContentHash}</code>`;
  return page(`${c.business.name} — assessment report (approved version ${c.reportVersion})`, banners, body, footer);
}
