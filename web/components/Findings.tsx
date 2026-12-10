import Link from 'next/link';
import type { EvidenceSummary, ReportContent, ReportObservation, ReportOpportunity, ReviewState } from '../../src/domain/schemas.js';
import { DELIVERY_LABEL, DISPOSITION_LABEL, EFFORT_LABEL, EVIDENCE_STATUS_LABEL, IMPACT_LABEL, INTERVENTION_LABEL, SOURCE_TYPE_LABEL, STATE_LABEL, UNKNOWN_EVIDENCE_STATUSES } from '../../src/reports/labels.js';
import { approveAction, editFindingAction, outcomeAction, reviewDecisionAction } from '../server/actions';
import { SubmitButton } from './SubmitButton';

/*
 * The review part of an assessment page: the outcome, each finding beside the
 * evidence it cites, and the approval. Every change is a form post that
 * creates a new report version.
 */

const DECISION_WORD: Record<ReviewState['decision'], string> = { pending: 'To check', accepted: 'Accepted', edited: 'Edited and accepted', rejected: 'Rejected' };

interface Ctx {
  id: string;
  version: number;
  editable: boolean;
  evidence: Map<string, EvidenceSummary>;
}

function Cite({ c, evidenceId, quote, conflict = false }: { c: Ctx; evidenceId: string; quote?: string; conflict?: boolean }) {
  const ev = c.evidence.get(evidenceId);
  if (!ev) {
    return (
      <div className="cite missing">
        <span className="ref">{evidenceId}</span> is not in this version’s evidence, so this finding cannot be approved as written.
      </div>
    );
  }
  const unknown = UNKNOWN_EVIDENCE_STATUSES.has(ev.status);
  return (
    <div className={`cite ${conflict ? 'conflict' : unknown ? 'unknown' : ''}`}>
      <Link className="ref" href={`/assessments/${c.id}/evidence#${ev.id}`}>
        {SOURCE_TYPE_LABEL[ev.sourceType] ?? ev.sourceType}
        {ev.device ? ` (${ev.device})` : ''}
      </Link>
      {conflict ? <strong> conflicts</strong> : null}
      <div className="muted">
        {ev.subjectRole === 'target' ? '' : `${ev.subjectName}, comparator. `}
        {ev.requestedUrl ?? ev.key}
        {ev.status !== 'ok' ? `, ${EVIDENCE_STATUS_LABEL[ev.status] ?? ev.status}` : ''}
      </div>
      {quote ? <blockquote>{quote}</blockquote> : null}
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

function Hidden({ c, findingId }: { c: Ctx; findingId?: string }) {
  return (
    <>
      <input type="hidden" name="assessmentId" value={c.id} />
      <input type="hidden" name="baseVersion" value={c.version} />
      {findingId ? <input type="hidden" name="findingId" value={findingId} /> : null}
    </>
  );
}

function Decide({ c, findingId, review }: { c: Ctx; findingId: string; review: ReviewState }) {
  const accepted = review.decision === 'accepted' || review.decision === 'edited';
  return (
    <div className="actions">
      {!accepted ? (
        <form action={reviewDecisionAction}>
          <Hidden c={c} findingId={findingId} />
          <input type="hidden" name="decision" value="accept" />
          <SubmitButton className="secondary" pendingText="Saving…">
            Accept
          </SubmitButton>
        </form>
      ) : null}
      {review.decision !== 'rejected' ? (
        <details>
          <summary>Reject</summary>
          <form action={reviewDecisionAction} className="inline">
            <Hidden c={c} findingId={findingId} />
            <input type="hidden" name="decision" value="reject" />
            <input type="text" name="reason" required minLength={3} maxLength={1000} placeholder="Why?" aria-label={`Reason for rejecting ${findingId}`} />
            <SubmitButton className="danger" pendingText="Saving…">
              Reject
            </SubmitButton>
          </form>
        </details>
      ) : null}
    </div>
  );
}

function Reason() {
  return (
    <label>
      Why the change?
      <input type="text" name="reason" required minLength={3} maxLength={1000} />
    </label>
  );
}

function Observation({ c, o }: { c: Ctx; o: ReportObservation }) {
  return (
    <article className={`finding ${o.review.decision === 'rejected' ? 'rejected' : ''}`} id={o.id}>
      <div className="claim">
        <span className={`decision ${o.review.decision}`}>{DECISION_WORD[o.review.decision]}</span>
        <p className="statement">{o.statement}</p>
        {o.limitations.length ? <p className="muted">Limits: {o.limitations.join(' ')}</p> : null}
        {c.editable ? (
          <div className="review-tools">
            <Decide c={c} findingId={o.id} review={o.review} />
            <details>
              <summary>Edit wording</summary>
              <form action={editFindingAction} className="stack">
                <Hidden c={c} findingId={o.id} />
                <label>
                  Statement
                  <textarea name="statement" defaultValue={o.statement} maxLength={2000} required />
                </label>
                <label>
                  Limitations <span className="hint">One per line.</span>
                  <textarea name="limitations" defaultValue={o.limitations.join('\n')} />
                </label>
                <Reason />
                <div>
                  <SubmitButton pendingText="Saving…">Save</SubmitButton>
                </div>
              </form>
            </details>
          </div>
        ) : null}
      </div>
      <aside className="margin" aria-label="Evidence cited">
        {o.evidenceRefs.map((r, i) => (
          <Cite key={i} c={c} evidenceId={r.evidenceId} quote={r.quote} />
        ))}
      </aside>
    </article>
  );
}

function Opportunity({ c, p }: { c: Ctx; p: ReportOpportunity }) {
  return (
    <article className={`finding ${p.review.decision === 'rejected' ? 'rejected' : ''}`} id={p.id}>
      <div className="claim">
        <span className={`decision ${p.review.decision}`}>{DECISION_WORD[p.review.decision]}</span>
        <h3 className="statement">{p.title}</h3>
        <dl className="fields">
          <dt>What we think is happening</dt>
          <dd>{p.hypothesis.statement}</dd>
          <dt>Suggested action</dt>
          <dd>{p.intervention.action}</dd>
          <dt>Cheapest next step</dt>
          <dd>{p.cheapestTest}</dd>
        </dl>
        <details>
          <summary>More about this opportunity</summary>
          <dl className="fields">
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
            <dt>Recommendation type</dt>
            <dd>{INTERVENTION_LABEL[p.intervention.status]}</dd>
            <dt>Who could do it</dt>
            <dd>{p.intervention.deliveryOptions.map((d) => DELIVERY_LABEL[d]).join('; ')}</dd>
            <dt>How we would know it worked</dt>
            <dd>{p.successMeasure}</dd>
            <dt>What would show we were wrong</dt>
            <dd>{p.disconfirmationMeasure}</dd>
            <dt>Effort</dt>
            <dd>{EFFORT_LABEL[p.effort]}</dd>
          </dl>
        </details>
        {c.editable ? (
          <div className="review-tools">
            <Decide c={c} findingId={p.id} review={p.review} />
            <details>
              <summary>Edit wording</summary>
              <form action={editFindingAction} className="stack">
                <Hidden c={c} findingId={p.id} />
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
                <Reason />
                <div>
                  <SubmitButton pendingText="Saving…">Save</SubmitButton>
                </div>
              </form>
            </details>
          </div>
        ) : null}
      </div>
      <aside className="margin" aria-label="Evidence">
        {p.supportingEvidenceIds.length ? (
          p.supportingEvidenceIds.map((eid) => <Cite key={eid} c={c} evidenceId={eid} />)
        ) : (
          <p className="muted">
            Rests on{' '}
            {p.observationIds.map((oid, i) => (
              <span key={oid}>
                {i ? ', ' : ''}
                <a href={`#${oid}`}>{oid}</a>
              </span>
            ))}
            .
          </p>
        )}
        {p.conflictingEvidenceIds.map((eid) => (
          <Cite key={eid} c={c} evidenceId={eid} conflict />
        ))}
      </aside>
    </article>
  );
}

export interface FindingsProps {
  assessmentId: string;
  content: ReportContent;
  version: number;
  hash: string;
  /** The viewer may change findings and approve. */
  editable: boolean;
  /** What stands between this version and approval; empty when it can be approved. */
  blockers: string[];
  /** An approval of this version is in force, so there is nothing left to approve. */
  approved: boolean;
  /** Why approval is not possible at all right now (e.g. evidence expired), if so. */
  closedReason: string | null;
}

export function Findings({ assessmentId, content: c, version, hash, editable, blockers, approved, closedReason }: FindingsProps) {
  const ctx: Ctx = { id: assessmentId, version, editable, evidence: new Map(c.evidence.map((e) => [e.id, e])) };
  const issues = c.observations.filter((o) => !o.isStrength);
  const strengths = c.observations.filter((o) => o.isStrength);
  const unknownChecks = c.checks.filter((k) => !['observed_present', 'not_observed_within_scope', 'not_applicable'].includes(k.result));
  const pending = [...c.observations, ...c.opportunities].filter((f) => f.review.decision === 'pending').length;
  const notes = c.reviewNotes.criticObjections.length + c.reviewNotes.validationRejections.length;

  return (
    <>
      <section id="outcome" className="outcome">
        <h2>{DISPOSITION_LABEL[c.outcome.disposition]}</h2>
        <p className="statement">{c.outcome.rationale}</p>
        {c.analysisStatus === 'unavailable' ? <p className="muted">Analysis was not available for this run, so there are no drafted findings. Run again once the cause below is fixed.</p> : null}
        {c.outcome.setBy === 'system_fallback' ? <p className="muted">This outcome is a fallback set by the system. Confirm or change it before approving.</p> : null}
        {editable ? (
          <details>
            <summary>Change the outcome</summary>
            <form action={outcomeAction} className="stack">
              <Hidden c={ctx} />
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
                Why
                <textarea name="rationale" defaultValue={c.outcome.rationale} required maxLength={2000} />
              </label>
              <div>
                <SubmitButton pendingText="Saving…">Save</SubmitButton>
              </div>
            </form>
          </details>
        ) : null}
      </section>

      {c.opportunities.length ? (
        <section>
          <h2 className="section-title">Opportunities</h2>
          {c.opportunities.map((p) => (
            <Opportunity key={p.id} c={ctx} p={p} />
          ))}
        </section>
      ) : null}

      {issues.length ? (
        <section>
          <h2 className="section-title">What we saw</h2>
          {issues.map((o) => (
            <Observation key={o.id} c={ctx} o={o} />
          ))}
        </section>
      ) : null}

      {strengths.length ? (
        <section>
          <h2 className="section-title">Strengths</h2>
          {strengths.map((o) => (
            <Observation key={o.id} c={ctx} o={o} />
          ))}
        </section>
      ) : null}

      {c.coverage.unknown || c.openQuestions.length ? (
        <details className="more">
          <summary>
            What we could not tell ({c.coverage.unknown} of {c.coverage.checksTotal} checks)
          </summary>
          <p className="muted">Unknown never means absent, and is never counted against the business.</p>
          {unknownChecks.length ? (
            <ul>
              {unknownChecks.map((k) => (
                <li key={k.checkId}>
                  {k.question} <span className="muted">{STATE_LABEL[k.result] ?? k.result}{k.note ? `. ${k.note}` : ''}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {c.openQuestions.length ? (
            <>
              <h3>Questions for the owner</h3>
              <List items={c.openQuestions} />
            </>
          ) : null}
        </details>
      ) : null}

      {notes ? (
        <details className="more">
          <summary>Notes from the automatic checks ({notes})</summary>
          {c.reviewNotes.criticObjections.length ? (
            <ul>
              {c.reviewNotes.criticObjections.map((o, i) => (
                <li key={i}>
                  {o.targetId ? <a href={`#${o.targetId}`}>{o.targetId}</a> : o.targetKey}: {o.objection} <span className="muted">Suggested: {o.suggestedChange}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {c.reviewNotes.validationRejections.length ? (
            <>
              <p className="muted">Drafted items removed because they failed code checks (for example, citing evidence that does not exist). They are not in the report.</p>
              <ul>
                {c.reviewNotes.validationRejections.map((r, i) => (
                  <li key={i}>
                    {r.text} <span className="muted">({r.issues.map((x) => x.message).join('; ')})</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </details>
      ) : null}

      {approved ? null : (
        <section id="approve" className="approve no-print">
          {closedReason ? (
            <p>{closedReason}</p>
          ) : !editable ? (
            <p className="muted">A reviewer or owner can approve.</p>
          ) : blockers.length ? (
            <>
              <h2>Before you approve</h2>
              <ul>
                {blockers.map((b, i) => (
                  <li key={i}>{b.replace(/ with "review outcome"\.?$/, ' under “Change the outcome” at the top.')}</li>
                ))}
              </ul>
              {pending ? (
                <form action={reviewDecisionAction} className="actions">
                  <Hidden c={ctx} />
                  <input type="hidden" name="decision" value="accept_pending" />
                  <input type="hidden" name="reason" value="Accepted after checking each finding against its cited evidence." />
                  <SubmitButton pendingText="Saving…">Accept the {pending} I have not decided</SubmitButton>
                </form>
              ) : null}
            </>
          ) : (
            <form action={approveAction} className="actions">
              <input type="hidden" name="assessmentId" value={assessmentId} />
              <input type="hidden" name="version" value={version} />
              <input type="hidden" name="hash" value={hash} />
              <SubmitButton pendingText="Approving…">Approve and create the client report</SubmitButton>
              <span className="hint">Rejected findings are left out. Any later change cancels the approval.</span>
            </form>
          )}
        </section>
      )}
    </>
  );
}
