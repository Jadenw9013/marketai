import Link from 'next/link';
import { PAGE_ROLE_LABEL } from '../../../../src/reports/labels.js';
import { assessmentDetail, reportsModel, reviewModel } from '../../../../src/service/assessments.js';
import { AutoRefresh } from '../../../../web/components/AutoRefresh';
import { CaseHeader } from '../../../../web/components/CaseHeader';
import { Findings } from '../../../../web/components/Findings';
import { Flash } from '../../../../web/components/Flash';
import { SubmitButton } from '../../../../web/components/SubmitButton';
import { fileUrl, fmtTime, fmtUsd, RUNNING, STATE_COPY } from '../../../../web/format';
import { cancelAction, confirmScopeAction, exportAction, rejectIdentityAction, rerunAction, resolveIdentityAction, retryAction } from '../../../../web/server/actions';
import { orNotFound } from '../../../../web/server/guard';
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
  source: string;
}

/** One page per assessment: what to do next, the findings to check, the client report, and the run's details. */
export default async function AssessmentPage({ params, searchParams }: { params: Params; searchParams: SP }) {
  const { id } = await params;
  const sp = await searchParams;
  const { app, ctx } = await requireSession();
  const d = await orNotFound(assessmentDetail(app, ctx, id));
  const m = await reviewModel(app, ctx, id);
  const r = await reportsModel(app, ctx, id);
  const a = d.assessment;
  const s = STATE_COPY[a.state];
  const canAct = ctx.role !== 'viewer';
  const running = RUNNING.has(a.state);
  const limits = JSON.parse(a.limits_json) as { perRunBudgetUsd?: number };
  const candidates = d.candidates.map((c) => ({ row: c, rec: JSON.parse(c.record_json) as Candidate }));
  const proposal = a.scope_proposal_json
    ? (JSON.parse(a.scope_proposal_json) as { pages: { key: string; url: string; role: string }[]; notes: string[]; discovery: string; identity: { status: string; reasons: string[]; recommendedKey: string | null } })
    : null;
  const jobStuck = running && d.job && (d.job.status === 'failed' || (d.job.status === 'queued' && Date.parse(d.job.run_after) < Date.now() - 5 * 60_000));

  const approvalInForce = (a.state === 'approved' || a.state === 'exported') && Boolean(m.approval?.valid);
  const current = r.current.current;
  const pastExports = r.exports.filter((e) => e.kind === 'approved' && e.id !== current?.export.id).reverse();
  const internal = r.artifacts.filter((x) => x.audience === 'internal');
  const closedReason = a.state === 'stale' ? 'The evidence has expired, so this version can no longer be approved. Run the assessment again.' : !m.reviewable && !approvalInForce ? 'This assessment is not open for review.' : null;

  return (
    <>
      <CaseHeader app={app} ctx={ctx} id={id} />
      <Flash ok={sp.ok} err={sp.err} />

      <div className="statusline">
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
          {canAct && ['partial', 'failed', 'cancelled', 'stale', 'blocked'].includes(a.state) ? (
            <form action={rerunAction}>
              <input type="hidden" name="assessmentId" value={a.id} />
              <SubmitButton pendingText="Starting…">Run again</SubmitButton>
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
        <section>
          <h2>Confirm the business and pages</h2>
          <p>Nothing has been fetched yet. Research covers the pages you confirm here, plus at most two more pages linked from them on the same website when they could answer an open check.</p>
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
                <div className="choices">
                  {candidates.map(({ row, rec }) => (
                    <label key={row.id} className="radio-card">
                      <input type="radio" name="candidateId" value={row.id} required defaultChecked={rec.candidateKey === proposal.identity.recommendedKey} />
                      <span>
                        <strong>{rec.name}</strong> {rec.domain}, {rec.location}
                        {rec.phone ? `, ${rec.phone}` : ''}
                        <span className="hint block">
                          Source: {rec.source}. {row.reason}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <fieldset>
                <legend>Pages to research (up to 6)</legend>
                {proposal.discovery !== 'ok' ? <p className="hint">The site map was not available, so only the pages you named are listed. Add the booking or quote page below if you know it.</p> : null}
                <input type="hidden" name="pageCount" value={proposal.pages.length} />
                <div className="choices">
                  {proposal.pages.map((p, i) => (
                    <div key={p.key} className="page-row">
                      <label className="check">
                        <input type="checkbox" name={`page_${i}_include`} defaultChecked />
                        <span className="wrap">{p.url}</span>
                      </label>
                      <input type="hidden" name={`page_${i}_key`} value={p.key} />
                      <input type="hidden" name={`page_${i}_url`} value={p.url} />
                      <select name={`page_${i}_role`} defaultValue={p.role} aria-label={`What ${p.url} is`}>
                        {Object.entries(PAGE_ROLE_LABEL).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
                {proposal.notes.length ? <p className="hint">{proposal.notes.join(' ')}</p> : null}
              </fieldset>
              <details>
                <summary>Add a missing page or a competitor to compare with</summary>
                <div className="stack">
                  {[0, 1].map((i) => (
                    <div key={i} className="grid-2">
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
                  {[0, 1].map((i) => (
                    <fieldset key={i}>
                      <legend>Competitor {i + 1} (home page only)</legend>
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
                        <label>
                          Why this competitor <span className="hint">At least 20 characters.</span>
                          <input type="text" name={`cmp_${i}_rationale`} maxLength={600} />
                        </label>
                      </div>
                    </fieldset>
                  ))}
                </div>
              </details>
              <label>
                How do you know this is the right business?
                <input type="text" name="note" required minLength={3} maxLength={1000} />
              </label>
              <div className="actions">
                <SubmitButton pendingText="Starting research…">Confirm and start research</SubmitButton>
                <span className="hint">Spending limit for this run: {fmtUsd(limits.perRunBudgetUsd ?? null)}.</span>
              </div>
            </form>
          ) : (
            <p className="muted">A reviewer or owner needs to confirm this.</p>
          )}
          {canAct ? (
            <details className="more">
              <summary>None of these is the right business</summary>
              <form action={rejectIdentityAction} className="inline">
                <input type="hidden" name="assessmentId" value={a.id} />
                <input type="text" name="note" required minLength={3} maxLength={1000} placeholder="What is wrong?" aria-label="What is wrong" />
                <SubmitButton className="danger" pendingText="Stopping…">
                  Stop without researching
                </SubmitButton>
              </form>
            </details>
          ) : null}
        </section>
      ) : null}

      {a.state === 'identity_ambiguous' && canAct ? (
        <section>
          <h2>Choose the right business</h2>
          <form action={resolveIdentityAction} className="stack">
            <input type="hidden" name="assessmentId" value={a.id} />
            <div className="choices">
              {candidates.map(({ row, rec }) => (
                <label key={row.id} className="radio-card">
                  <input type="radio" name="candidateId" value={row.id} required />
                  <span>
                    <strong>{rec.name}</strong> {rec.domain}, {rec.location}
                    {rec.phone ? `, ${rec.phone}` : ''}
                    <span className="hint block">{row.reason}</span>
                  </span>
                </label>
              ))}
            </div>
            <label>
              How do you know?
              <input type="text" name="note" required minLength={3} maxLength={1000} />
            </label>
            <div>
              <SubmitButton pendingText="Confirming…">Confirm this business</SubmitButton>
            </div>
          </form>
          <form action={rejectIdentityAction} className="more">
            <input type="hidden" name="assessmentId" value={a.id} />
            <input type="hidden" name="note" value="None of the candidates is the business." />
            <SubmitButton className="danger" pendingText="Stopping…">
              None of these; stop
            </SubmitButton>
          </form>
        </section>
      ) : null}

      <section id="report">
        {current ? (
          <div className="notice ok">
            <p>The client report is ready (version {current.version}).</p>
            <div className="actions">
              <a className="button" href={fileUrl(a.id, current.export.html_path)} target="_blank" rel="noopener">
                Open client report
              </a>
              <a className="button secondary" href={fileUrl(a.id, current.export.html_path, true)}>
                Download
              </a>
            </div>
          </div>
        ) : approvalInForce && canAct ? (
          <form action={exportAction} className="actions">
            <input type="hidden" name="assessmentId" value={a.id} />
            <SubmitButton pendingText="Creating…">Create the client report</SubmitButton>
          </form>
        ) : r.current.reasons.length && r.approvals.length ? (
          <div className="notice warn">
            <p>There is no current client report: {r.current.reasons.join(' ')}</p>
          </div>
        ) : null}
      </section>

      {m.latest ? (
        <Findings
          assessmentId={a.id}
          content={m.latest.content}
          version={m.latest.version}
          hash={m.latest.hash}
          editable={m.reviewable && canAct && a.state !== 'stale'}
          blockers={m.blockers}
          approved={approvalInForce}
          closedReason={closedReason}
        />
      ) : null}

      <details className="more">
        <summary>Run details</summary>
        <p>
          <Link href={`/assessments/${a.id}/evidence`}>Evidence collected ({d.evidenceSummary.total})</Link>
          {d.evidenceSummary.notOk ? <span className="muted"> {d.evidenceSummary.notOk} blocked or unavailable; these stay unknown.</span> : null}
        </p>
        {a.source_mode === 'live' ? (
          <p>
            Cost: {fmtUsd(d.spentUsd)} of a {fmtUsd(limits.perRunBudgetUsd ?? null)} limit.
          </p>
        ) : null}
        {d.steps.some((st) => st.failure_reason) ? (
          <ul>
            {d.steps
              .filter((st) => st.failure_reason)
              .map((st) => (
                <li key={st.id}>
                  {st.source_id}: {st.failure_reason}
                </li>
              ))}
          </ul>
        ) : null}
        <ul className="timeline">
          {d.events
            .slice()
            .reverse()
            .map((e, i) => (
              <li key={i}>
                <strong>{STATE_COPY[e.to_state as keyof typeof STATE_COPY]?.label ?? e.to_state}</strong> <span className="muted">{fmtTime(e.at)}</span>
                <div>{e.reason}</div>
              </li>
            ))}
          <li>
            <strong>Created</strong> <span className="muted">{fmtTime(a.created_at)}</span>
            {a.rerun_of ? (
              <>
                {' '}
                <Link href={`/assessments/${a.rerun_of}`}>Re-run of an earlier assessment</Link>
              </>
            ) : null}
          </li>
        </ul>
        {pastExports.length || internal.length ? (
          <>
            <h3>Files</h3>
            <ul>
              {pastExports.map((e) => (
                <li key={e.id}>
                  <a href={fileUrl(a.id, e.html_path)} target="_blank" rel="noopener">
                    Client report, version {e.report_version}
                  </a>{' '}
                  <span className="muted">superseded; do not send</span>
                </li>
              ))}
              {internal.map((x) => (
                <li key={x.path}>
                  <a href={fileUrl(a.id, x.path, !x.path.endsWith('.html'))} target={x.path.endsWith('.html') ? '_blank' : undefined} rel="noopener">
                    {x.path.slice(a.id.length + 1)}
                  </a>{' '}
                  <span className="muted">internal; never send to a client</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {canAct ? (
          <div className="actions no-print">
            {['needs_review', 'approved', 'exported'].includes(a.state) ? (
              <form action={rerunAction}>
                <input type="hidden" name="assessmentId" value={a.id} />
                <SubmitButton className="secondary" pendingText="Starting…">
                  Run again
                </SubmitButton>
              </form>
            ) : null}
            {running || ['awaiting_scope', 'identity_ambiguous', 'needs_review', 'approved', 'partial'].includes(a.state) ? (
              <form action={cancelAction}>
                <input type="hidden" name="assessmentId" value={a.id} />
                <input type="hidden" name="reason" value="Cancelled by the reviewer." />
                <SubmitButton className="danger" pendingText="Cancelling…">
                  Cancel assessment
                </SubmitButton>
              </form>
            ) : null}
          </div>
        ) : null}
      </details>
    </>
  );
}
