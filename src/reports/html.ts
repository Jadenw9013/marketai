import { createHash } from 'node:crypto';
import type { EvidenceSummary, ReportContent, ReportObservation, ReportOpportunity } from '../domain/schemas.js';
import { isId } from '../domain/ids.js';
import { parseHttpUrl } from '../policy/url.js';

/*
 * Safe rendering: every interpolated value is HTML-escaped unless it is a
 * SafeHtml fragment produced by this module's own `html` template. No raw model
 * or source HTML, no scripts, no remote images/fonts/frames. A restrictive CSP
 * (default-src 'none', style hash only) is an additional layer.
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

const CSS = `
:root{--ink:#1d2433;--muted:#5b6475;--line:#d9dde5;--bg:#fbfaf7;--card:#fff;--accent:#2f5d50;--warn:#8a4b00;--bad:#8b1e2d;--draft:#7a5c00}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 Georgia,'Iowan Old Style',serif}
main{max-width:980px;margin:0 auto;padding:24px 28px 64px}
h1,h2,h3{font-family:'Segoe UI',system-ui,sans-serif;line-height:1.25}
h1{font-size:26px;margin:0 0 4px}
h2{font-size:18px;margin:36px 0 10px;padding-bottom:6px;border-bottom:2px solid var(--ink)}
h3{font-size:15px;margin:0 0 6px}
.banner{font-family:'Segoe UI',system-ui,sans-serif;padding:10px 28px;font-size:13px;letter-spacing:.02em}
.banner.draft{background:#fff3c4;color:var(--draft);border-bottom:1px solid #e6d48a}
.banner.approved{background:#e3efe9;color:var(--accent);border-bottom:1px solid #b9d3c6}
.banner.synthetic{background:#f1e6f5;color:#5b2a6e;border-bottom:1px solid #dcc4e6}
.banner.stub{background:#e8edf6;color:#2c3e66;border-bottom:1px solid #c5d0e6}
.meta{color:var(--muted);font-size:13px;font-family:'Segoe UI',system-ui,sans-serif}
.card{background:var(--card);border:1px solid var(--line);border-radius:6px;padding:14px 16px;margin:10px 0}
.outcome{border-left:5px solid var(--accent)}
.tag{display:inline-block;font:12px/1.6 'Segoe UI',system-ui,sans-serif;padding:0 7px;border-radius:10px;border:1px solid var(--line);margin-right:4px;color:var(--muted);background:#f6f7f9}
.tag.state-observed_present{color:var(--accent);border-color:#b9d3c6}
.tag.state-blocked_by_target,.tag.state-blocked_by_policy,.tag.state-unavailable,.tag.state-untested,.tag.state-unknown{color:var(--warn);border-color:#e6c79a}
.tag.state-conflicting{color:var(--bad);border-color:#e0b4bb}
.tag.rejected{color:var(--bad)}
.subject{font:12px 'Segoe UI',system-ui,sans-serif;color:var(--muted)}
.subject.cmp{color:#6b3fa0}
table{width:100%;border-collapse:collapse;font:13px/1.45 'Segoe UI',system-ui,sans-serif;margin:8px 0}
th,td{text-align:left;vertical-align:top;border-bottom:1px solid var(--line);padding:6px 8px}
th{color:var(--muted);font-weight:600}
dl{display:grid;grid-template-columns:200px 1fr;gap:4px 14px;margin:8px 0;font-size:14px}
dt{color:var(--muted);font-family:'Segoe UI',system-ui,sans-serif;font-size:13px}
dd{margin:0}
ul{margin:4px 0 4px 20px;padding:0}
blockquote{margin:6px 0;padding:6px 10px;border-left:3px solid var(--line);background:#f6f7f9;white-space:pre-wrap;font-size:13px;word-break:break-word}
.untrusted{border-left-color:#e6c79a}
.ev{font-family:Consolas,monospace;font-size:12px}
.muted{color:var(--muted)}
.unsafe{color:var(--bad);font-family:Consolas,monospace;font-size:12px}
.rejected-item{opacity:.75}
code{font-family:Consolas,monospace;font-size:12px;word-break:break-all}
footer{max-width:980px;margin:0 auto;padding:0 28px 40px;color:var(--muted);font:12px 'Segoe UI',system-ui,sans-serif}
`;

const STYLE_HASH = createHash('sha256').update(CSS, 'utf8').digest('base64');
export const CONTENT_SECURITY_POLICY = `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; img-src 'none'; font-src 'none'; script-src 'none'; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'`;

const DISPOSITION_LABEL: Record<ReportContent['outcome']['disposition'], string> = {
  opportunities_proposed: 'Opportunities proposed for investigation',
  no_action_justified: 'No intervention justified by the available evidence',
  insufficient_evidence: 'Insufficient evidence to propose an intervention',
};

const STATE_LABEL: Record<string, string> = {
  observed_present: 'observed',
  not_observed_within_scope: 'not observed within scope',
  unavailable: 'unavailable',
  blocked_by_target: 'blocked by target',
  blocked_by_policy: 'blocked by policy',
  conflicting: 'conflicting',
  not_applicable: 'not applicable',
  untested: 'untested',
  unknown: 'unknown',
};

const SUPPORT_LABEL: Record<string, string> = {
  directly_measured: 'directly measured',
  source_claim: 'source claim (not verified)',
  operator_reported: 'operator reported',
  ambiguous: 'ambiguous',
  incomplete: 'incomplete',
};

export interface RenderOptions {
  mode: 'draft' | 'approved';
  contentHash: string;
  approval: { reviewer: string; approvedAt: string; version: number } | null;
  draftBlockers?: string[];
}

function subjectLine(o: ReportObservation): SafeHtml {
  return html`${o.subjects.map(
    (s) => html`<span class="subject ${s.role === 'target' ? '' : 'cmp'}">${s.role === 'target' ? 'Target' : 'Declared comparator'}: ${s.name}</span> `,
  )}`;
}

function reviewTag(review: ReportObservation['review'], mode: RenderOptions['mode']): SafeHtml {
  if (mode === 'approved') return review.decision === 'edited' ? html`<span class="tag">edited in review</span>` : html``;
  return html`<span class="tag ${review.decision === 'rejected' ? 'rejected' : ''}">review: ${review.decision}</span>`;
}

function observationCard(o: ReportObservation, mode: RenderOptions['mode']): SafeHtml {
  return html`<div class="card ${o.review.decision === 'rejected' ? 'rejected-item' : ''}">
<h3>${o.id} · ${o.statement}</h3>
<div>${subjectLine(o)}</div>
<div><span class="tag state-${o.state}">${STATE_LABEL[o.state] ?? o.state}</span><span class="tag">${SUPPORT_LABEL[o.support] ?? o.support}</span><span class="tag">check: ${o.checkId}</span>${o.isStrength ? html`<span class="tag">strength</span>` : ''}${reviewTag(o.review, mode)}</div>
<div class="meta">Evidence: ${o.evidenceRefs.map((r, i) => html`${i > 0 ? ', ' : ''}${evidenceAnchor(r.evidenceId)}${r.field ? html` <span class="muted">(${r.field})</span>` : ''}`)}</div>
${o.evidenceRefs.filter((r) => r.quote).map((r) => html`<blockquote class="untrusted">${r.quote}</blockquote>`)}
${o.scope ? html`<div class="meta">Scope: ${o.scope.inspectedEvidenceIds.map((id, i) => html`${i > 0 ? ', ' : ''}${evidenceAnchor(id)}`)} — ${o.scope.method}</div>` : ''}
${o.limitations.length ? html`<div class="meta">Limitations:</div><ul>${o.limitations.map((l) => html`<li>${l}</li>`)}</ul>` : ''}
${mode === 'draft' && o.review.reason ? html`<div class="meta">Reviewer note: ${o.review.reason}</div>` : ''}
</div>`;
}

const INTERVENTION_LABEL: Record<string, string> = {
  investigate: 'Investigate',
  small_test: 'Small test',
  repair_verified_defect: 'Repair a verified defect',
  keep_current: 'Keep current approach',
  insufficient_evidence: 'Insufficient evidence',
};

function opportunityCard(p: ReportOpportunity, mode: RenderOptions['mode']): SafeHtml {
  return html`<div class="card ${p.review.decision === 'rejected' ? 'rejected-item' : ''}">
<h3>${p.id} · ${p.title}</h3>
<div><span class="tag">${INTERVENTION_LABEL[p.intervention.status] ?? p.intervention.status}</span><span class="tag">effort: ${p.effort}</span><span class="tag">business impact: ${p.hypothesis.businessImpactStatus}</span>${reviewTag(p.review, mode)}</div>
<dl>
<dt>Based on observations</dt><dd>${p.observationIds.join(', ')}</dd>
<dt>Hypothesis</dt><dd>${p.hypothesis.statement}</dd>
<dt>Mechanism</dt><dd>${p.hypothesis.mechanism}</dd>
<dt>Alternative explanations</dt><dd><ul>${p.alternativeExplanations.map((a) => html`<li>${a}</li>`)}</ul></dd>
<dt>Missing information</dt><dd><ul>${p.missingInformation.map((a) => html`<li>${a}</li>`)}</ul></dd>
<dt>Proposed action</dt><dd>${p.intervention.action}</dd>
<dt>Who could do it</dt><dd>${p.intervention.deliveryOptions.map((d) => d.replace(/_/g, ' ')).join(', ')}</dd>
<dt>Cheapest useful test</dt><dd>${p.cheapestTest}</dd>
<dt>Success measure</dt><dd>${p.successMeasure}</dd>
<dt>Disconfirmation</dt><dd>${p.disconfirmationMeasure}</dd>
<dt>Supporting evidence</dt><dd>${p.supportingEvidenceIds.map((id, i) => html`${i > 0 ? ', ' : ''}${evidenceAnchor(id)}`)}</dd>
</dl>
${mode === 'draft' && p.review.reason ? html`<div class="meta">Reviewer note: ${p.review.reason}</div>` : ''}
</div>`;
}

/**
 * Page text that addresses automated systems is attacker-controlled. Drafts
 * show it (labeled) so the reviewer can see what the analyst was given; the
 * client-facing approved view withholds it. The canonical JSON keeps it.
 */
function excerptBlock(e: EvidenceSummary, mode: RenderOptions['mode']): SafeHtml | '' {
  if (!e.excerpt) return '';
  if (e.flags.includes('instruction_like_text')) {
    if (mode === 'approved') {
      return html`<div class="meta">Excerpt withheld: this page contains text addressed to automated systems. It was treated as data and did not direct the analysis. The full excerpt is kept in the canonical JSON record.</div>`;
    }
    return html`<div class="meta">Excerpt contains instruction-like text (possible prompt injection). Shown as inert text for review; withheld from the approved client view.</div><blockquote class="untrusted">${e.excerpt}</blockquote>`;
  }
  return html`<div class="meta">Excerpt (untrusted source content, shown as text):</div><blockquote class="untrusted">${e.excerpt}</blockquote>`;
}

function evidenceRow(e: EvidenceSummary, mode: RenderOptions['mode']): SafeHtml {
  return html`<div class="card" id="${isId('evidence', e.id) ? e.id : 'invalid-id'}">
<h3><code>${e.id}</code> · ${e.sourceType.replace(/_/g, ' ')} <span class="subject ${e.subjectRole === 'target' ? '' : 'cmp'}">${e.subjectRole === 'target' ? 'Target' : 'Declared comparator'}: ${e.subjectName}</span></h3>
<dl>
<dt>Status</dt><dd><span class="tag state-${e.status === 'ok' ? 'observed_present' : e.status}">${e.status.replace(/_/g, ' ')}</span>${e.statusDetail ? ` ${e.statusDetail}` : ''}</dd>
<dt>Requested URL</dt><dd>${safeLink(e.requestedUrl)}</dd>
${e.finalUrl && e.finalUrl !== e.requestedUrl ? html`<dt>Final URL</dt><dd>${safeLink(e.finalUrl)}</dd>` : ''}
<dt>Provider / target status</dt><dd>${e.providerStatus} / ${e.targetStatus ?? '—'}</dd>
<dt>Method</dt><dd>${e.verificationMethod.replace(/_/g, ' ')} (${e.collectionMode}${e.device ? `, ${e.device}` : ''})</dd>
<dt>Retrieved</dt><dd>${e.retrievedAt ?? '—'}${e.replayedAt ? ` · replayed ${e.replayedAt}` : ''} · cache: ${e.cacheStatus}</dd>
<dt>Content hash</dt><dd><code>${e.contentHash ?? '—'}</code></dd>
<dt>Expires</dt><dd>${e.expiresAt}</dd>
${e.flags.length ? html`<dt>Flags</dt><dd>${e.flags.map((f) => html`<span class="tag">${f}</span>`)}</dd>` : ''}
</dl>
${excerptBlock(e, mode)}
</div>`;
}

export function renderReportHtml(content: ReportContent, opts: RenderOptions): string {
  const visible = <T extends { review: { decision: string } }>(items: T[]) =>
    opts.mode === 'approved' ? items.filter((i) => i.review.decision !== 'rejected') : items;
  const observations = visible(content.observations);
  const opportunities = visible(content.opportunities);
  const strengths = observations.filter((o) => o.isStrength && o.review.decision !== 'rejected');
  const unknownChecks = content.checks.filter((c) => !['observed_present', 'not_observed_within_scope', 'not_applicable'].includes(c.result));
  const notOkEvidence = content.evidence.filter((e) => e.status !== 'ok');
  const title = `${content.business.name} — assessment v${content.version} (${opts.mode === 'approved' ? 'approved' : 'DRAFT'})`;

  const body = html`<!DOCTYPE html>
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
${opts.mode === 'approved' && opts.approval
    ? html`<div class="banner approved">APPROVED · version ${opts.approval.version} · approved by ${opts.approval.reviewer} at ${opts.approval.approvedAt} · local export only — not sent or published</div>`
    : html`<div class="banner draft">DRAFT — NOT APPROVED · version ${content.version} · for internal review only</div>`}
${content.synthetic ? html`<div class="banner synthetic">SYNTHETIC FIXTURE — fictional business and evidence created for testing. Not a real assessment.</div>` : ''}
${content.engine.isStub ? html`<div class="banner stub">STUB ANALYSIS — ${content.engine.statement}</div>` : ''}
<main>
<h1>${content.business.name}</h1>
<div class="meta">${content.business.domain} · ${content.business.location} · journey: ${content.scope.journey.replace(/_/g, ' ')} · ${content.scope.collectionMode} collection</div>

<h2>Outcome</h2>
<div class="card outcome">
<h3>${DISPOSITION_LABEL[content.outcome.disposition]}</h3>
<p>${content.outcome.rationale}</p>
<div class="meta">Objective: ${content.scope.objective}</div>
<div class="meta">Checks: ${content.coverage.checksTotal} total · ${content.coverage.determinate} determinate · ${content.coverage.blockedOrUnavailable} blocked/unavailable · ${content.coverage.conflicting} conflicting · ${content.coverage.untested} untested · ${content.coverage.unknown} unknown. These are counts, not a score.</div>
</div>

<h2>Business identity</h2>
<div class="card">
<div><span class="tag">${content.business.identity.status.replace(/_/g, ' ')}</span></div>
<ul>${content.business.identity.basis.map((b) => html`<li>${b}</li>`)}</ul>
${content.business.identity.excludedCandidates.length
    ? html`<div class="meta">Similarly named businesses excluded from this assessment:</div><ul>${content.business.identity.excludedCandidates.map((c) => html`<li>${c.name} (${c.domain}, ${c.location}) — ${c.reason}</li>`)}</ul>`
    : ''}
</div>

<h2>Opportunities (${opportunities.filter((p) => p.review.decision !== 'rejected').length} of at most 3)</h2>
${opportunities.length ? opportunities.map((p) => opportunityCard(p, opts.mode)) : html`<p class="muted">No opportunity is proposed. See the outcome above.</p>`}

<h2>Supported strengths</h2>
${strengths.length ? html`<ul>${strengths.map((s) => html`<li>${s.id}: ${s.statement}</li>`)}</ul>` : html`<p class="muted">No strengths were established from the inspected evidence.</p>`}

<h2>Observations</h2>
${observations.length ? observations.map((o) => observationCard(o, opts.mode)) : html`<p class="muted">No validated observations.</p>`}

<h2>Checks</h2>
<table><thead><tr><th>Check</th><th>Criticality</th><th>Result</th><th>Observations</th></tr></thead><tbody>
${content.checks.map((c) => html`<tr><td>${c.question}${c.note ? html`<div class="muted">${c.note}</div>` : ''}</td><td>${c.criticality}</td><td><span class="tag state-${c.result}">${STATE_LABEL[c.result] ?? c.result}</span></td><td>${c.observationIds.join(', ') || '—'}</td></tr>`)}
</tbody></table>

<h2>Unknowns and research gaps</h2>
${unknownChecks.length || notOkEvidence.length
    ? html`<ul>
${unknownChecks.map((c) => html`<li><strong>${c.checkId}</strong>: ${STATE_LABEL[c.result] ?? c.result}${c.note ? ` — ${c.note}` : ''}</li>`)}
${notOkEvidence.map((e) => html`<li>${evidenceAnchor(e.id)} (${e.subjectName}): ${e.status.replace(/_/g, ' ')}${e.statusDetail ? ` — ${e.statusDetail}` : ''}</li>`)}
</ul><p class="meta">Blocked or unavailable research is reported as unknown, not as a weakness of the business.</p>`
    : html`<p class="muted">None recorded.</p>`}

<h2>Questions for the owner</h2>
${content.openQuestions.length ? html`<ul>${content.openQuestions.map((q) => html`<li>${q}</li>`)}</ul>` : html`<p class="muted">None.</p>`}

<h2>Scope</h2>
<div class="card">
<table><thead><tr><th>Page</th><th>Role</th><th>Subject</th></tr></thead><tbody>
${content.scope.pages.map((p) => html`<tr><td>${safeLink(p.url)}</td><td>${p.role}</td><td>${p.subjectName} (${p.subjectRole.replace('_', ' ')})</td></tr>`)}
</tbody></table>
${content.scope.comparators.length ? html`<div class="meta">Declared comparators:</div><ul>${content.scope.comparators.map((c) => html`<li>${c.name} (${c.domain}) — ${c.rationale}</li>`)}</ul>` : ''}
<div class="meta">Manifest ${content.scope.manifestId} revision ${content.scope.manifestRevision} · hash <code>${content.scope.manifestHash}</code></div>
</div>

<h2>Limitations</h2>
<ul>${content.limitations.map((l) => html`<li>${l}</li>`)}</ul>

<h2>Evidence</h2>
<p class="meta">Evidence set hash <code>${content.evidenceSetHash}</code>. IDs were issued by collectors. A content hash identifies content, not truth.</p>
${content.evidence.map((e) => evidenceRow(e, opts.mode))}

${opts.mode === 'draft' ? reviewSection(content, opts) : ''}
</main>
<footer>Report ${content.assessmentId} · version ${content.version} · content hash <code>${opts.contentHash}</code> · engine ${content.engine.analyst} · code ${content.engine.codeVersion}</footer>
</body>
</html>`;
  return body.value;
}

function reviewSection(content: ReportContent, opts: RenderOptions): SafeHtml {
  return html`<h2>Review record (internal — not in approved export)</h2>
${opts.draftBlockers && opts.draftBlockers.length
    ? html`<div class="card"><h3>Approval blockers</h3><ul>${opts.draftBlockers.map((b) => html`<li>${b}</li>`)}</ul></div>`
    : html`<div class="card"><h3>No approval blockers</h3><p class="meta">Approve this exact version with its content hash.</p></div>`}
<div class="card"><h3>Critic (${content.reviewNotes.criticStatus})</h3>
<p class="meta">Automated objection pass by ${content.engine.critic}. Agreement is not independent verification.</p>
${content.reviewNotes.criticObjections.length ? html`<ul>${content.reviewNotes.criticObjections.map((o) => html`<li><strong>${o.targetId ?? o.targetKey}</strong> [${o.severity}] ${o.objection} <span class="muted">Suggested: ${o.suggestedChange}</span></li>`)}</ul>` : html`<p class="muted">No objections.</p>`}
<div class="meta">Model calls: ${content.reviewNotes.modelAttempts} · revision applied: ${content.reviewNotes.revisionApplied ? 'yes' : 'no'}</div>
</div>
<div class="card"><h3>Rejected by validators (${content.reviewNotes.validationRejections.length})</h3>
<p class="meta">These findings never entered the draft. Their text is shown escaped for audit.</p>
${content.reviewNotes.validationRejections.map((r) => html`<div class="rejected-item"><div><code>${r.modelKey}</code> (${r.kind})</div><blockquote class="untrusted">${r.text}</blockquote><ul>${r.issues.map((i) => html`<li><code>${i.code}</code> ${i.message}</li>`)}</ul></div>`)}
</div>`;
}
