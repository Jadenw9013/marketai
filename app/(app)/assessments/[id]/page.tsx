import { orNotFound } from '../../../../web/server/guard';
import { CaseHeader } from '../../../../web/components/CaseHeader';
import Link from 'next/link';
import { PAGE_ROLE_LABEL } from '../../../../src/reports/labels.js';
import { assessmentDetail, evidenceFor } from '../../../../src/service/assessments.js';
import { AutoRefresh } from '../../../../web/components/AutoRefresh';
import { Flash } from '../../../../web/components/Flash';
import { SubmitButton } from '../../../../web/components/SubmitButton';
import { fmtTime, fmtUsd, relativeAge, RUNNING, STATE_COPY } from '../../../../web/format';
import { cancelAction, confirmScopeAction, rejectIdentityAction, rerunAction, resolveIdentityAction, retryAction } from '../../../../web/server/actions';
import { requireSession } from '../../../../web/server/session';

export const metadata = { title: 'Assessment' };

type Params = Promise<{ id: string }>;
type SP = Promise<{ ok?: string; err?: string }>;

interface Candidate {
  candidateKey: string;
  name: string;
  domain: string;
  location: string;
  phone: string | null;
  address: string | null;
  source: string;
}

const PHASES = ['Business and pages confirmed', 'Evidence collected', 'Findings drafted and checked', 'Reviewed by a person', 'Version approved', 'Client report exported'] as const;

function phaseIndex(state: string): number {
  switch (state) {
    case 'created':
    case 'resolving_identity':
    case 'awaiting_scope':
    case 'identity_ambiguous':
      return 0;
    case 'collecting':
      return 1;
    case 'analyzing':
      return 2;
    case 'needs_review':
      return 3;
    case 'approved':
      return 5;
    case 'exported':
      return 6;
    default:
      return -1;
  }
}

export default async function Overview({ params, searchParams }: { params: Params; searchParams: SP }) {
  const { id } = await params;
  const sp = await searchParams;
  const { app, ctx } = await requireSession();
  const d = await orNotFound(assessmentDetail(app, ctx, id));
  const a = d.assessment;
  const s = STATE_COPY[a.state];
  const canAct = ctx.role !== 'viewer';
  const running = RUNNING.has(a.state);
  const limits = JSON.parse(a.limits_json) as { perRunBudgetUsd?: number };
  const evidence = await evidenceFor(app, ctx, id);
  const evidenceByStep = new Map(evidence.filter((e) => e.collectionStepId).map((e) => [e.collectionStepId!, e]));
  const candidates = d.candidates.map((c) => ({ row: c, rec: JSON.parse(c.record_json) as Candidate }));
  const proposal = a.scope_proposal_json
    ? (JSON.parse(a.scope_proposal_json) as { pages: { key: string; url: string; role: string }[]; notes: string[]; discovery: string; identity: { status: string; reasons: string[]; recommendedKey: string | null } })
    : null;
  const jobStuck = running && d.job && (d.job.status === 'failed' || (d.job.status === 'queued' && Date.parse(d.job.run_after) < Date.now() - 5 * 60_000));
  const current = phaseIndex(a.state);
  const stoppedAt = current === -1 ? Math.max(0, ...d.events.map((e) => phaseIndex(e.from_state))) : -1;

  return (
    <>
      <CaseHeader app={app} ctx={ctx} id={id} />
      <Flash ok={sp.ok} err={sp.err} />
      <div className="statusline">
        <span className={`state ${s.tone}`}>{s.label}</span>
        <p>{s.next}</p>
        <div className="actions no-print">
          {canAct && running ? (
            <form action={retryAction}>
              <input type="hidden" name="assessmentId" value={a.id} />
              <SubmitButton className="secondary" pendingText="Resuming…">
                Resume now
              </SubmitButton>
            </form>
          ) : null}
          {canAct && ['partial', 'failed', 'cancelled', 'stale', 'blocked', 'needs_review', 'approved', 'exported'].includes(a.state) ? (
            <form action={rerunAction}>
              <input type="hidden" name="assessmentId" value={a.id} />
              <SubmitButton className="secondary" pendingText="Starting…">
                Run again
              </SubmitButton>
            </form>
          ) : null}
        </div>
      </div>

      {a.failure_reason ? (
        <div className={`notice ${a.state === 'failed' ? 'err' : 'warn'}`}>
          <p>{a.failure_reason}</p>
        </div>
      ) : null}
      {jobStuck ? (
        <div className="notice warn">
          <p>
            The background worker has not picked this up recently{d.job?.last_error ? ` (last error: ${d.job.last_error})` : ''}. Use “Resume now”; work already recorded is not repeated or billed again.
          </p>
        </div>
      ) : null}
      {running ? <AutoRefresh /> : null}

      {a.state === 'awaiting_scope' && proposal ? (
        <section aria-labelledby="scope-h">
          <h2 id="scope-h">Confirm the business and pages</h2>
          <p>Nothing has been fetched from the business’s website yet. Research covers the pages you confirm here. After they are collected, at most two more pages may be added, chosen only from links on those pages to the same website, when they could answer an open check. Each one is listed under Evidence and counts against the run limit.</p>
          {proposal.identity.reasons.length ? (
            <div className="notice warn">
              <p>{proposal.identity.reasons.join(' ')}</p>
            </div>
          ) : null}
          {canAct ? (
            <form action={confirmScopeAction} className="stack">
              <input type="hidden" name="assessmentId" value={a.id} />
              <fieldset>
                <legend>Which business is this?</legend>
                <div style={{ display: 'grid', gap: '0.5rem' }}>
                  {candidates.map(({ row, rec }) => (
                    <label key={row.id} className="radio-card">
                      <input type="radio" name="candidateId" value={row.id} required defaultChecked={rec.candidateKey === proposal.identity.recommendedKey} />
                      <span>
                        <strong>{rec.name}</strong> {rec.domain}, {rec.location}
                        {rec.phone ? `, ${rec.phone}` : ''}
                        <span className="hint" style={{ display: 'block' }}>
                          Source: {rec.source}. {row.reason}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
                <p className="hint" style={{ marginTop: '0.5rem' }}>
                  Choosing the entry from your own input confirms identity on your word; the report says so.
                </p>
              </fieldset>
              <fieldset>
                <legend>Pages to research (up to 6)</legend>
                {proposal.discovery !== 'ok' ? <p className="hint">The site map was not available, so only pages you named are listed. Add the booking or quote page below if you know it.</p> : null}
                <input type="hidden" name="pageCount" value={proposal.pages.length} />
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Include</th>
                        <th scope="col">Page</th>
                        <th scope="col">What it is</th>
                      </tr>
                    </thead>
                    <tbody>
                      {proposal.pages.map((p, i) => (
                        <tr key={p.key}>
                          <td>
                            <input type="checkbox" name={`page_${i}_include`} defaultChecked aria-label={`Include ${p.url}`} />
                            <input type="hidden" name={`page_${i}_key`} value={p.key} />
                            <input type="hidden" name={`page_${i}_url`} value={p.url} />
                          </td>
                          <td style={{ overflowWrap: 'anywhere' }}>{p.url}</td>
                          <td>
                            <select name={`page_${i}_role`} defaultValue={p.role} aria-label={`Role of ${p.url}`}>
                              {Object.entries(PAGE_ROLE_LABEL).map(([k, v]) => (
                                <option key={k} value={k}>
                                  {v}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {proposal.notes.length ? <p className="hint">{proposal.notes.join(' ')}</p> : null}
                <details style={{ marginTop: '0.75rem' }}>
                  <summary>Add a page that is missing</summary>
                  {[0, 1].map((i) => (
                    <div key={i} className="grid-2" style={{ marginBottom: '0.5rem' }}>
                      <label>
                        Page address on {d.business.canonical_domain}
                        <input type="text" name={`extra_${i}_url`} inputMode="url" placeholder={`https://${d.business.canonical_domain}/…`} />
                      </label>
                      <label>
                        What it is
                        <select name={`extra_${i}_role`} defaultValue="conversion">
                          {Object.entries(PAGE_ROLE_LABEL).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  ))}
                </details>
              </fieldset>
              <details>
                <summary>Compare with a named competitor (optional, up to 2)</summary>
                <p className="hint">Only declared comparators are researched, and only their home page. Their evidence is labelled as theirs and never attributed to the target.</p>
                {[0, 1].map((i) => (
                  <fieldset key={i} style={{ marginBottom: '0.75rem' }}>
                    <legend>Comparator {i + 1}</legend>
                    <div className="grid-2">
                      <label>
                        Name
                        <input type="text" name={`cmp_${i}_name`} maxLength={200} />
                      </label>
                      <label>
                        Website
                        <input type="text" name={`cmp_${i}_website`} maxLength={500} />
                      </label>
                      <label>
                        Location
                        <input type="text" name={`cmp_${i}_location`} maxLength={200} />
                      </label>
                    </div>
                    <label style={{ marginTop: '0.5rem' }}>
                      Why this comparator <span className="hint">At least 20 characters, e.g. “Same suburb, same service, ranks above the target locally.”</span>
                      <textarea name={`cmp_${i}_rationale`} maxLength={600} />
                    </label>
                  </fieldset>
                ))}
              </details>
              <label>
                Your note <span className="hint">Why you are confident this is the right business and these are the right pages. Kept in the internal record.</span>
                <textarea name="note" required minLength={3} maxLength={1000} />
              </label>
              <div className="actions">
                <SubmitButton pendingText="Starting research…">Confirm and start research</SubmitButton>
                <span className="hint">Budget for this run: {fmtUsd(limits.perRunBudgetUsd ?? null)}. Research stops before exceeding it.</span>
              </div>
            </form>
          ) : (
            <p className="muted">A reviewer or owner needs to confirm the scope.</p>
          )}
          {canAct ? (
            <details style={{ marginTop: '1rem' }}>
              <summary>None of these is the right business</summary>
              <form action={rejectIdentityAction} className="stack">
                <input type="hidden" name="assessmentId" value={a.id} />
                <label>
                  What is wrong
                  <input type="text" name="note" required minLength={3} maxLength={1000} />
                </label>
                <div>
                  <SubmitButton className="danger" pendingText="Stopping…">
                    Stop without researching
                  </SubmitButton>
                </div>
              </form>
            </details>
          ) : null}
        </section>
      ) : null}

      {a.state === 'identity_ambiguous' && canAct ? (
        <section aria-labelledby="amb-h">
          <h2 id="amb-h">Choose the right business</h2>
          <p>Several listings could be this business. Research continues only after you choose one.</p>
          <form action={resolveIdentityAction} className="stack">
            <input type="hidden" name="assessmentId" value={a.id} />
            <fieldset>
              <legend>Candidates</legend>
              <div style={{ display: 'grid', gap: '0.5rem' }}>
                {candidates.map(({ row, rec }) => (
                  <label key={row.id} className="radio-card">
                    <input type="radio" name="candidateId" value={row.id} required />
                    <span>
                      <strong>{rec.name}</strong> {rec.domain}, {rec.location}
                      {rec.phone ? `, ${rec.phone}` : ''}
                      <span className="hint" style={{ display: 'block' }}>
                        {rec.source}. {row.reason}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <label>
              Your note
              <input type="text" name="note" required minLength={3} maxLength={1000} />
            </label>
            <div>
              <SubmitButton pendingText="Confirming…">Confirm this business</SubmitButton>
            </div>
          </form>
          <form action={rejectIdentityAction} className="actions" style={{ marginTop: '0.75rem' }}>
            <input type="hidden" name="assessmentId" value={a.id} />
            <input type="hidden" name="note" value="None of the candidates is the business." />
            <SubmitButton className="danger" pendingText="Stopping…">
              None of these; stop
            </SubmitButton>
          </form>
        </section>
      ) : null}

      <div className="two-col" style={{ marginTop: '1.5rem' }}>
        <section aria-labelledby="progress-h">
          <h2 id="progress-h">Progress</h2>
          <ol className="steps">
            {PHASES.map((label, i) => {
              const cls = current === -1 ? (i < stoppedAt ? 'done' : i === stoppedAt ? 'stopped' : 'todo') : i < current ? 'done' : i === current ? 'current' : 'todo';
              const word = cls === 'done' ? 'Done' : cls === 'current' ? (running ? 'In progress' : 'Waiting') : cls === 'stopped' ? STATE_COPY[a.state].label : '';
              return (
                <li key={label}>
                  <span className={cls}>{label}</span>
                  <span className={`muted ${cls}`}>{word}</span>
                </li>
              );
            })}
          </ol>

          <h3 style={{ marginTop: '1.5rem' }}>Collection</h3>
          {d.steps.length === 0 ? (
            <p className="muted">{a.source_mode === 'fixture' ? 'Demo runs read recorded synthetic responses; there are no provider calls.' : 'No provider calls yet.'}</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Source</th>
                    <th scope="col">Target</th>
                    <th scope="col">Result</th>
                    <th scope="col" className="num">
                      Tries
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {d.steps.map((st) => {
                    const ev = evidenceByStep.get(st.id);
                    return (
                      <tr key={st.id}>
                        <td>{st.source_id}</td>
                        <td style={{ overflowWrap: 'anywhere' }}>
                          {ev ? (
                            <Link href={`/assessments/${a.id}/evidence#${ev.id}`}>{ev.requestedUrl ?? ev.key}</Link>
                          ) : (
                            <span className="muted">{st.provider_task_id ?? '—'}</span>
                          )}
                          {ev?.sampleConditions.device ? <span className="muted"> ({ev.sampleConditions.device})</span> : null}
                        </td>
                        <td>
                          {st.status}
                          {st.failure_reason ? <div className="muted">{st.failure_reason}</div> : null}
                          {ev && ev.status !== 'ok' ? <div className="muted">Evidence: {ev.status.replace(/_/g, ' ')}</div> : null}
                        </td>
                        <td className="num">{st.attempts}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section aria-labelledby="usage-h">
          <h2 id="usage-h">Usage and cost</h2>
          {a.source_mode === 'fixture' ? (
            <p className="muted">Demo runs cost nothing and call no providers.</p>
          ) : (
            <>
              <p>
                {fmtUsd(d.spentUsd)} counted against this run’s limit of {fmtUsd(limits.perRunBudgetUsd ?? null)}.{' '}
                <span className="muted">Open reservations count at their worst case until the provider reports the actual cost.</span>
              </p>
              {d.ledger.length ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Provider</th>
                        <th scope="col">Call</th>
                        <th scope="col">Status</th>
                        <th scope="col" className="num">
                          Reserved
                        </th>
                        <th scope="col" className="num">
                          Actual
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.ledger.map((l) => (
                        <tr key={l.id}>
                          <td>{l.provider}</td>
                          <td>{l.operation}</td>
                          <td>{l.status}</td>
                          <td className="num">{fmtUsd(Number(l.reserved_usd))}</td>
                          <td className="num">{l.actual_usd === null ? '—' : fmtUsd(Number(l.actual_usd))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="muted">No paid calls yet.</p>
              )}
            </>
          )}

          {d.evidenceSummary.total ? (
            <>
              <h3 style={{ marginTop: '1.5rem' }}>Evidence</h3>
              <p>
                {d.evidenceSummary.ok} of {d.evidenceSummary.total} items collected; {d.evidenceSummary.notOk} blocked, unavailable or errored (these stay unknown and are never read as a weakness of the business).{' '}
                {d.evidenceSummary.expired ? (
                  <strong>{d.evidenceSummary.expired} expired.</strong>
                ) : d.evidenceSummary.earliestExpiry ? (
                  <span className="muted">Earliest expiry {relativeAge(d.evidenceSummary.earliestExpiry)} ({fmtTime(d.evidenceSummary.earliestExpiry)}).</span>
                ) : null}
              </p>
            </>
          ) : null}

          <h3 style={{ marginTop: '1.5rem' }}>History</h3>
          <ul className="timeline">
            {d.events
              .slice()
              .reverse()
              .map((e, i) => {
                const actor = JSON.parse(e.actor_json) as { kind: string; reviewer?: string; component?: string };
                return (
                  <li key={i}>
                    <strong>{STATE_COPY[e.to_state as keyof typeof STATE_COPY]?.label ?? e.to_state}</strong> <span className="muted">{fmtTime(e.at)}</span>
                    <div>{e.reason}</div>
                    <div className="muted">{actor.kind === 'operator' ? `By ${actor.reviewer}` : `System (${actor.component})`}</div>
                  </li>
                );
              })}
            <li>
              <strong>Created</strong> <span className="muted">{fmtTime(a.created_at)}</span>
              {a.rerun_of ? (
                <div>
                  Re-run of <Link href={`/assessments/${a.rerun_of}`}>an earlier assessment</Link>.
                </div>
              ) : null}
            </li>
          </ul>

          {canAct && (running || ['awaiting_scope', 'identity_ambiguous', 'needs_review', 'approved', 'partial'].includes(a.state)) ? (
            <details style={{ marginTop: '1.5rem' }} className="no-print">
              <summary>Cancel this assessment</summary>
              <form action={cancelAction} className="stack">
                <input type="hidden" name="assessmentId" value={a.id} />
                <p className="hint">Stops research immediately. Calls already made are still counted. Approved reports lose their current designation. This cannot be undone; you can run it again later.</p>
                <label>
                  Reason
                  <input type="text" name="reason" required minLength={3} maxLength={500} />
                </label>
                <div>
                  <SubmitButton className="danger" pendingText="Cancelling…">
                    Cancel assessment
                  </SubmitButton>
                </div>
              </form>
            </details>
          ) : null}
        </section>
      </div>
    </>
  );
}
