import { orNotFound } from '../../../../../web/server/guard';
import { CaseHeader } from '../../../../../web/components/CaseHeader';
import Link from 'next/link';
import type { EvidenceRef, EvidenceSummary, ReportContent, ReportObservation, ReportOpportunity, ReviewState } from '../../../../../src/domain/schemas.js';
import {
  DELIVERY_LABEL,
  DISPOSITION_LABEL,
  EFFORT_LABEL,
  EVIDENCE_STATUS_LABEL,
  IMPACT_LABEL,
  INTERVENTION_LABEL,
  SOURCE_TYPE_LABEL,
  STATE_LABEL,
  SUPPORT_LABEL,
  UNKNOWN_EVIDENCE_STATUSES,
} from '../../../../../src/reports/labels.js';
import { reviewModel } from '../../../../../src/service/assessments.js';
import { Flash } from '../../../../../web/components/Flash';
import { SubmitButton } from '../../../../../web/components/SubmitButton';
import { fileUrl, fmtTime } from '../../../../../web/format';
import { approveAction, editFindingAction, outcomeAction, reviewDecisionAction } from '../../../../../web/server/actions';
import { requireSession } from '../../../../../web/server/session';

export const metadata = { title: 'Findings and review' };

type Params = Promise<{ id: string }>;
type SP = Promise<{ ok?: string; err?: string }>;

const DECISION_WORD: Record<ReviewState['decision'], string> = { pending: 'Not reviewed yet', accepted: 'Accepted', edited: 'Edited and accepted', rejected: 'Rejected (left out of the client report)' };

function Decision({ r }: { r: ReviewState }) {
  return (
    <span className={`decision ${r.decision}`} title={r.reason ?? undefined}>
      {DECISION_WORD[r.decision]}
      {r.reviewer && r.decision !== 'pending' ? <span className="muted"> by {r.reviewer.replace(/\s*<.*>$/, '')}</span> : null}
    </span>
  );
}

function Cite({ assessmentId, ev, refInfo, kind = 'support' }: { assessmentId: string; ev: EvidenceSummary | undefined; refInfo: { evidenceId: string; quote?: string; field?: string }; kind?: 'support' | 'conflict' }) {
  if (!ev) {
    return (
      <div className="cite missing">
        <span className="ref">{refInfo.evidenceId}</span> is not in this version’s evidence set. The finding cannot be approved as written.
      </div>
    );
  }
  const unknown = UNKNOWN_EVIDENCE_STATUSES.has(ev.status);
  return (
    <div className={`cite ${kind === 'conflict' ? 'conflict' : unknown ? 'unknown' : ''}`}>
      <Link className="ref" href={`/assessments/${assessmentId}/evidence#${ev.id}`}>
        {SOURCE_TYPE_LABEL[ev.sourceType] ?? ev.sourceType}
        {ev.device ? ` (${ev.device})` : ''}
      </Link>
      {kind === 'conflict' ? <strong> conflicts</strong> : null}
      <div className="muted" style={{ overflowWrap: 'anywhere' }}>
        {ev.subjectRole === 'target' ? '' : `${ev.subjectName}, comparator. `}
        {ev.requestedUrl ?? ev.key}
      </div>
      <div className="muted">
        {EVIDENCE_STATUS_LABEL[ev.status] ?? ev.status}
        {ev.retrievedAt ? `, ${fmtTime(ev.retrievedAt)}` : ''}
        {refInfo.field ? `, field: ${refInfo.field}` : ''}
      </div>
      {refInfo.quote ? (
        <>
          <blockquote>{refInfo.quote}</blockquote>
          <div className="hint">Appears in the client report exactly like this.</div>
        </>
      ) : null}
    </div>
  );
}

function List({ items }: { items: string[] }) {
  return items.length ? (
    <ul>
      {items.map((t, i) => (
        <li key={i}>{t}</li>
      ))}
    </ul>
  ) : (
    <span className="muted">None listed</span>
  );
}

function DecisionForms({ id, version, findingId, review }: { id: string; version: number; findingId: string; review: ReviewState }) {
  return (
    <>
      <div className="actions">
        {review.decision !== 'accepted' && review.decision !== 'edited' ? (
          <form action={reviewDecisionAction} className="inline">
            <input type="hidden" name="assessmentId" value={id} />
            <input type="hidden" name="baseVersion" value={version} />
            <input type="hidden" name="findingId" value={findingId} />
            <input type="hidden" name="decision" value="accept" />
            <SubmitButton className="secondary" pendingText="Saving…">
              Accept {findingId}
            </SubmitButton>
          </form>
        ) : null}
      </div>
      {review.decision !== 'rejected' ? (
        <form action={reviewDecisionAction} className="inline">
          <input type="hidden" name="assessmentId" value={id} />
          <input type="hidden" name="baseVersion" value={version} />
          <input type="hidden" name="findingId" value={findingId} />
          <input type="hidden" name="decision" value="reject" />
          <input type="text" name="reason" required minLength={3} maxLength={1000} placeholder="Why reject? e.g. the evidence does not show this" aria-label={`Reason for rejecting ${findingId}`} />
          <SubmitButton className="danger" pendingText="Saving…">
            Reject
          </SubmitButton>
        </form>
      ) : null}
    </>
  );
}

function ObservationEdit({ id, version, o }: { id: string; version: number; o: ReportObservation }) {
  return (
    <details>
      <summary>Edit wording</summary>
      <form action={editFindingAction} className="stack">
        <input type="hidden" name="assessmentId" value={id} />
        <input type="hidden" name="baseVersion" value={version} />
        <input type="hidden" name="findingId" value={o.id} />
        <p className="hint">Evidence references, state and support cannot be edited: they come from the evidence. Saving creates a new version.</p>
        <label>
          Statement
          <textarea name="statement" defaultValue={o.statement} maxLength={2000} required />
        </label>
        <label>
          Limitations <span className="hint">One per line.</span>
          <textarea name="limitations" defaultValue={o.limitations.join('\n')} />
        </label>
        <label>
          Reason for the change
          <input type="text" name="reason" required minLength={3} maxLength={1000} />
        </label>
        <div>
          <SubmitButton pendingText="Saving…">Save as new version</SubmitButton>
        </div>
      </form>
    </details>
  );
}

function OpportunityEdit({ id, version, p }: { id: string; version: number; p: ReportOpportunity }) {
  return (
    <details>
      <summary>Edit wording</summary>
      <form action={editFindingAction} className="stack">
        <input type="hidden" name="assessmentId" value={id} />
        <input type="hidden" name="baseVersion" value={version} />
        <input type="hidden" name="findingId" value={p.id} />
        <p className="hint">Evidence references, linked observations and the business-impact status cannot be edited. Saving creates a new version.</p>
        <label>
          Title
          <input type="text" name="title" defaultValue={p.title} maxLength={200} required />
        </label>
        <label>
          What we think is happening
          <textarea name="hypothesis.statement" defaultValue={p.hypothesis.statement} required />
        </label>
        <label>
          How it could affect customers
          <textarea name="hypothesis.mechanism" defaultValue={p.hypothesis.mechanism} required />
        </label>
        <label>
          Other explanations <span className="hint">One per line; at least one.</span>
          <textarea name="alternativeExplanations" defaultValue={p.alternativeExplanations.join('\n')} required />
        </label>
        <label>
          What we do not know <span className="hint">One per line.</span>
          <textarea name="missingInformation" defaultValue={p.missingInformation.join('\n')} />
        </label>
        <div className="grid-2">
          <label>
            Recommendation type
            <select name="intervention.status" defaultValue={p.intervention.status}>
              {Object.entries(INTERVENTION_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            Effort
            <select name="effort" defaultValue={p.effort}>
              {Object.entries(EFFORT_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Suggested action
          <textarea name="intervention.action" defaultValue={p.intervention.action} required />
        </label>
        <fieldset>
          <legend>Who could do it</legend>
          {Object.entries(DELIVERY_LABEL).map(([k, v]) => (
            <label key={k} className="check">
              <input type="checkbox" name="intervention.deliveryOptions" value={k} defaultChecked={p.intervention.deliveryOptions.includes(k as never)} />
              {v}
            </label>
          ))}
        </fieldset>
        <label>
          Cheapest next step
          <textarea name="cheapestTest" defaultValue={p.cheapestTest} required />
        </label>
        <label>
          How we would know it worked
          <textarea name="successMeasure" defaultValue={p.successMeasure} required />
        </label>
        <label>
          What would show we were wrong
          <textarea name="disconfirmationMeasure" defaultValue={p.disconfirmationMeasure} required />
        </label>
        <label>
          Reason for the change
          <input type="text" name="reason" required minLength={3} maxLength={1000} />
        </label>
        <div>
          <SubmitButton pendingText="Saving…">Save as new version</SubmitButton>
        </div>
      </form>
    </details>
  );
}

function ObservationRow({ o, c, id, version, editable }: { o: ReportObservation; c: ReportContent; id: string; version: number; editable: boolean }) {
  const ev = new Map(c.evidence.map((e) => [e.id, e]));
  return (
    <article className={`finding ${o.review.decision === 'rejected' ? 'rejected' : ''}`} id={o.id}>
      <div className="claim">
        <span className="finding-id">{o.id}</span>
        <Decision r={o.review} />
        <p className="statement">{o.statement}</p>
        <div className="tags">
          <span>State: {STATE_LABEL[o.state] ?? o.state}</span>
          <span>Support: {SUPPORT_LABEL[o.support] ?? o.support}</span>
          {o.kind === 'comparison' ? <span>Comparison: {o.subjects.map((s) => s.name).join(' vs ')}</span> : null}
        </div>
        {o.limitations.length ? (
          <dl className="fields">
            <dt>Limitations</dt>
            <dd>
              <List items={o.limitations} />
            </dd>
          </dl>
        ) : null}
        {o.review.reason && o.review.decision !== 'pending' ? <p className="muted">Reviewer’s reason: {o.review.reason}</p> : null}
        {editable ? (
          <div className="review-tools">
            <DecisionForms id={id} version={version} findingId={o.id} review={o.review} />
            <ObservationEdit id={id} version={version} o={o} />
          </div>
        ) : null}
      </div>
      <aside className="margin" aria-label={`Evidence cited by ${o.id}`}>
        <h4>Cited evidence</h4>
        {o.evidenceRefs.map((r: EvidenceRef, i) => (
          <Cite key={i} assessmentId={id} ev={ev.get(r.evidenceId)} refInfo={r} />
        ))}
      </aside>
    </article>
  );
}

function OpportunityRow({ p, c, id, version, editable }: { p: ReportOpportunity; c: ReportContent; id: string; version: number; editable: boolean }) {
  const ev = new Map(c.evidence.map((e) => [e.id, e]));
  return (
    <article className={`finding ${p.review.decision === 'rejected' ? 'rejected' : ''}`} id={p.id}>
      <div className="claim">
        <span className="finding-id">{p.id}</span>
        <Decision r={p.review} />
        <h3 className="statement" style={{ fontWeight: 650 }}>
          {p.title}
        </h3>
        <dl className="fields">
          <dt>Based on</dt>
          <dd>
            {p.observationIds.map((oid, i) => (
              <span key={oid}>
                {i ? ', ' : ''}
                <a href={`#${oid}`}>{oid}</a>
              </span>
            ))}
          </dd>
          <dt>What we think is happening</dt>
          <dd>{p.hypothesis.statement}</dd>
          <dt>How it could affect customers</dt>
          <dd>{p.hypothesis.mechanism}</dd>
          <dt>Effect on the business</dt>
          <dd>{IMPACT_LABEL[p.hypothesis.businessImpactStatus]}; no revenue or conversion figures are estimated</dd>
          <dt>Other explanations</dt>
          <dd>
            <List items={p.alternativeExplanations} />
          </dd>
          <dt>What we do not know</dt>
          <dd>
            <List items={p.missingInformation} />
          </dd>
          <dt>Recommendation</dt>
          <dd>
            {INTERVENTION_LABEL[p.intervention.status]}: {p.intervention.action}
          </dd>
          <dt>Who could do it</dt>
          <dd>{p.intervention.deliveryOptions.map((d) => DELIVERY_LABEL[d]).join('; ')}</dd>
          <dt>Cheapest next step</dt>
          <dd>{p.cheapestTest}</dd>
          <dt>How we would know it worked</dt>
          <dd>{p.successMeasure}</dd>
          <dt>What would show we were wrong</dt>
          <dd>{p.disconfirmationMeasure}</dd>
          <dt>Effort</dt>
          <dd>{EFFORT_LABEL[p.effort]}</dd>
        </dl>
        {p.review.reason && p.review.decision !== 'pending' ? <p className="muted">Reviewer’s reason: {p.review.reason}</p> : null}
        {editable ? (
          <div className="review-tools">
            <DecisionForms id={id} version={version} findingId={p.id} review={p.review} />
            <OpportunityEdit id={id} version={version} p={p} />
          </div>
        ) : null}
      </div>
      <aside className="margin" aria-label={`Evidence for ${p.id}`}>
        <h4>Supporting evidence</h4>
        {p.supportingEvidenceIds.length ? (
          p.supportingEvidenceIds.map((eid) => <Cite key={eid} assessmentId={id} ev={ev.get(eid)} refInfo={{ evidenceId: eid }} />)
        ) : (
          <p className="muted">Relies on the linked observations.</p>
        )}
        {p.conflictingEvidenceIds.length ? (
          <>
            <h4 style={{ marginTop: '1rem' }}>Conflicting evidence</h4>
            {p.conflictingEvidenceIds.map((eid) => (
              <Cite key={eid} assessmentId={id} ev={ev.get(eid)} refInfo={{ evidenceId: eid }} kind="conflict" />
            ))}
          </>
        ) : null}
      </aside>
    </article>
  );
}

export default async function ReviewPage({ params, searchParams }: { params: Params; searchParams: SP }) {
  const { id } = await params;
  const sp = await searchParams;
  const { app, ctx } = await requireSession();
  const m = await orNotFound(reviewModel(app, ctx, id));
  const a = m.assessment;
  if (!m.latest) {
    return (
      <>
        <CaseHeader app={app} ctx={ctx} id={id} />
        <Flash ok={sp.ok} err={sp.err} />
        <div className="empty">
          <h2>No findings yet</h2>
          <p>Findings appear after evidence is collected and analysed. Follow progress on the Overview tab.</p>
        </div>
      </>
    );
  }
  const { content: c, version, hash } = m.latest;
  const editable = m.reviewable && ctx.role !== 'viewer' && a.state !== 'stale';
  const issues = c.observations.filter((o) => !o.isStrength);
  const strengths = c.observations.filter((o) => o.isStrength);
  const unknownChecks = c.checks.filter((k) => !['observed_present', 'not_observed_within_scope', 'not_applicable'].includes(k.result));
  const pending = [...c.observations, ...c.opportunities].filter((f) => f.review.decision === 'pending').length;
  const artifacts = await app.deps.store.listArtifacts(a.id);
  const draft = artifacts.find((x) => x.path === `${a.id}/internal/draft-v${version}.html`);

  return (
    <>
      <CaseHeader app={app} ctx={ctx} id={id} />
      <Flash ok={sp.ok} err={sp.err} />
      <div className="statusline">
        <strong>Version {version}</strong>
        <p>
          {c.changeReason} <span className="muted">({fmtTime(c.createdAt)}, content hash {hash.slice(0, 12)}…)</span>
        </p>
        <div className="actions no-print">
          {draft ? (
            <a className="button secondary" href={fileUrl(a.id, draft.path)} target="_blank" rel="noopener">
              Open draft as a document
            </a>
          ) : null}
        </div>
      </div>

      {c.analysisStatus === 'unavailable' ? (
        <div className="notice warn">
          <p>Analysis was not available for this run, so there are no model-drafted findings. The evidence is still listed and the outcome defaults to insufficient evidence. Run again when the cause (shown on the Overview tab) is fixed.</p>
        </div>
      ) : null}
      <p className="muted">
        {c.engine.statement} Findings were drafted by {c.engine.analyst} and checked by {c.engine.critic}; the checker’s objections are advice, not evidence.
      </p>

      <section id="outcome" aria-labelledby="outcome-h">
        <h2 id="outcome-h" className="section-title">
          Outcome
        </h2>
        <div className="finding" style={{ gridTemplateColumns: '1fr' }}>
          <div className="claim">
            <strong>{DISPOSITION_LABEL[c.outcome.disposition]}</strong>
            <p className="statement">{c.outcome.rationale}</p>
            <p className="muted">Set by {c.outcome.setBy === 'reviewer' ? 'the reviewer' : c.outcome.setBy === 'analyst' ? 'the analysis' : 'the system (fallback)'}. “No action” and “insufficient evidence” are valid outcomes.</p>
            {editable ? (
              <details className="review-tools">
                <summary>Change the outcome</summary>
                <form action={outcomeAction} className="stack">
                  <input type="hidden" name="assessmentId" value={a.id} />
                  <input type="hidden" name="baseVersion" value={version} />
                  <label>
                    Outcome
                    <select name="disposition" defaultValue={c.outcome.disposition}>
                      {Object.entries(DISPOSITION_LABEL).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Rationale
                    <textarea name="rationale" defaultValue={c.outcome.rationale} required maxLength={2000} />
                  </label>
                  <div>
                    <SubmitButton pendingText="Saving…">Save as new version</SubmitButton>
                  </div>
                </form>
              </details>
            ) : null}
          </div>
        </div>
      </section>

      <section aria-labelledby="opps-h">
        <h2 id="opps-h" className="section-title">
          Opportunities <span className="muted">{c.opportunities.length} of at most 3</span>
        </h2>
        {c.opportunities.length === 0 ? <p className="muted">No opportunities proposed. That is a legitimate result when the evidence does not justify one.</p> : null}
        {c.opportunities.map((p) => (
          <OpportunityRow key={p.id} p={p} c={c} id={a.id} version={version} editable={editable} />
        ))}
      </section>

      <section aria-labelledby="obs-h">
        <h2 id="obs-h" className="section-title">
          Observations
        </h2>
        {issues.length === 0 ? <p className="muted">No observations beyond the strengths below.</p> : null}
        {issues.map((o) => (
          <ObservationRow key={o.id} o={o} c={c} id={a.id} version={version} editable={editable} />
        ))}
      </section>

      <section aria-labelledby="str-h">
        <h2 id="str-h" className="section-title">
          Strengths
        </h2>
        {strengths.length === 0 ? <p className="muted">None recorded.</p> : null}
        {strengths.map((o) => (
          <ObservationRow key={o.id} o={o} c={c} id={a.id} version={version} editable={editable} />
        ))}
      </section>

      <section aria-labelledby="unk-h">
        <h2 id="unk-h" className="section-title">
          Unknowns and limits
        </h2>
        <p>
          {c.coverage.determinate} of {c.coverage.checksTotal} checks could be answered; {c.coverage.unknown} are unknown ({c.coverage.blockedOrUnavailable} blocked or unavailable, {c.coverage.conflicting} conflicting, {c.coverage.untested} untested). Unknown never means absent.
        </p>
        {unknownChecks.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Question</th>
                  <th scope="col">Result</th>
                  <th scope="col">Note</th>
                </tr>
              </thead>
              <tbody>
                {unknownChecks.map((k) => (
                  <tr key={k.checkId}>
                    <td>{k.question}</td>
                    <td>{STATE_LABEL[k.result] ?? k.result}</td>
                    <td>{k.note ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {c.openQuestions.length ? (
          <>
            <h3 style={{ marginTop: '1rem' }}>Open questions for the owner</h3>
            <List items={c.openQuestions} />
          </>
        ) : null}
        <h3 style={{ marginTop: '1rem' }}>Limitations</h3>
        <List items={c.limitations} />
      </section>

      {c.reviewNotes.criticObjections.length || c.reviewNotes.validationRejections.length ? (
        <section aria-labelledby="notes-h">
          <h2 id="notes-h" className="section-title">
            Notes for the reviewer
          </h2>
          {c.reviewNotes.criticObjections.length ? (
            <>
              <h3>Checker objections ({c.reviewNotes.criticStatus})</h3>
              <ul>
                {c.reviewNotes.criticObjections.map((o, i) => (
                  <li key={i}>
                    <strong>{o.severity}</strong> on {o.targetId ? <a href={`#${o.targetId}`}>{o.targetId}</a> : o.targetKey}: {o.objection} <span className="muted">Suggested: {o.suggestedChange}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {c.reviewNotes.validationRejections.length ? (
            <>
              <h3>Drafted items removed by validation</h3>
              <p className="muted">These failed code checks (for example, citing evidence that does not exist or belongs to another business) and are not in the report.</p>
              <ul>
                {c.reviewNotes.validationRejections.map((r, i) => (
                  <li key={i}>
                    {r.kind}: {r.text} <span className="muted">({r.issues.map((x) => x.message).join('; ')})</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      ) : null}

      <section id="approve" aria-labelledby="approve-h">
        <h2 id="approve-h" className="section-title">
          Approve this version
        </h2>
        {a.state === 'approved' || a.state === 'exported' ? (
          m.approval?.valid ? (
            <div className="notice ok">
              <p>
                Version {m.approval.approval?.report_version} is approved. <Link href={`/assessments/${a.id}/reports`}>Export or download the client report</Link>.
              </p>
            </div>
          ) : (
            <div className="notice warn">
              <p>The approval no longer applies: {m.approval?.reasons.join(' ')}</p>
            </div>
          )
        ) : a.state === 'stale' ? (
          <div className="notice warn">
            <p>Evidence has expired, so this version can no longer be approved. Run the assessment again.</p>
          </div>
        ) : !m.reviewable ? (
          <p className="muted">Approval is possible once the assessment is ready for review.</p>
        ) : m.blockers.length ? (
          <div className="notice warn">
            <p>Before approving:</p>
            <ul>
              {m.blockers.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
            {editable && pending ? (
              <form action={reviewDecisionAction} className="actions">
                <input type="hidden" name="assessmentId" value={a.id} />
                <input type="hidden" name="baseVersion" value={version} />
                <input type="hidden" name="decision" value="accept_pending" />
                <input type="hidden" name="reason" value="Accepted after checking each finding against its cited evidence." />
                <SubmitButton className="secondary" pendingText="Saving…">
                  Accept all {pending} remaining findings
                </SubmitButton>
                <span className="hint">Only findings that pass validation are accepted; anything invalid stays pending.</span>
              </form>
            ) : null}
          </div>
        ) : editable ? (
          <form action={approveAction} className="stack">
            <input type="hidden" name="assessmentId" value={a.id} />
            <input type="hidden" name="version" value={version} />
            <input type="hidden" name="hash" value={hash} />
            <p>
              You are approving exactly version {version} (content hash <span className="id">{hash.slice(0, 16)}…</span>). Any later edit, or a change to the evidence, cancels this approval. Rejected findings are left out of the client report.
            </p>
            <div className="grid-2">
              <label>
                Minutes spent reviewing <span className="hint">Optional; helps measure review effort.</span>
                <input type="number" name="reviewMinutes" min={0} max={1000} />
              </label>
              <label>
                Note <span className="hint">Optional, internal.</span>
                <input type="text" name="note" maxLength={1000} />
              </label>
            </div>
            <div>
              <SubmitButton pendingText="Approving…">Approve version {version}</SubmitButton>
            </div>
          </form>
        ) : (
          <p className="muted">A reviewer or owner can approve.</p>
        )}
      </section>

      {m.decisions.length ? (
        <details style={{ marginTop: '2rem' }}>
          <summary>Review history ({m.decisions.length})</summary>
          <ul className="timeline">
            {m.decisions
              .slice()
              .reverse()
              .map((d, i) => (
                <li key={i}>
                  v{d.report_version} {d.finding_id}: {d.decision}
                  {d.reason ? `, ${d.reason}` : ''} <span className="muted">{d.reviewer.replace(/\s*<.*>$/, '')}, {fmtTime(d.at)}</span>
                </li>
              ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}
