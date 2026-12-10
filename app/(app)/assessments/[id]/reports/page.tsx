import { orNotFound } from '../../../../../web/server/guard';
import { CaseHeader } from '../../../../../web/components/CaseHeader';
import Link from 'next/link';
import { reportsModel, reviewModel } from '../../../../../src/service/assessments.js';
import { Flash } from '../../../../../web/components/Flash';
import { SubmitButton } from '../../../../../web/components/SubmitButton';
import { fileUrl, fmtTime } from '../../../../../web/format';
import { exportAction } from '../../../../../web/server/actions';
import { requireSession } from '../../../../../web/server/session';

export const metadata = { title: 'Reports' };

type Params = Promise<{ id: string }>;
type SP = Promise<{ ok?: string; err?: string }>;

export default async function ReportsPage({ params, searchParams }: { params: Params; searchParams: SP }) {
  const { id } = await params;
  const sp = await searchParams;
  const { app, ctx } = await requireSession();
  const r = await orNotFound(reportsModel(app, ctx, id));
  const m = await reviewModel(app, ctx, id);
  const a = r.assessment;
  const canAct = ctx.role !== 'viewer';
  const current = r.current.current;
  const approvedExports = r.exports.filter((e) => e.kind === 'approved').reverse();
  const latestVersion = r.versions[0]?.version ?? null;
  const canExport = canAct && a.state === 'approved' && m.approval?.valid;
  const internal = r.artifacts.filter((x) => x.audience === 'internal');

  return (
    <>
      <CaseHeader app={app} ctx={ctx} id={id} />
      <Flash ok={sp.ok} err={sp.err} />
      <section aria-labelledby="cur-h">
        <h2 id="cur-h">Current client report</h2>
        {current ? (
          <div className="notice ok">
            <p>
              Version {current.version} is the current approved report, approved by {current.approval.reviewer.replace(/\s*<.*>$/, '')} on {fmtTime(current.approval.approved_at)}.
              {current.validUntil ? ` Its evidence stays valid until ${fmtTime(current.validUntil)}; after that it is marked stale.` : ''}
            </p>
            <div className="actions">
              <a className="button" href={fileUrl(a.id, current.export.html_path)} target="_blank" rel="noopener">
                Open client report
              </a>
              <a className="button secondary" href={fileUrl(a.id, current.export.html_path, true)}>
                Download HTML
              </a>
              <a className="button secondary" href={fileUrl(a.id, current.export.json_path, true)}>
                Download JSON
              </a>
            </div>
          </div>
        ) : (
          <div className={`notice ${approvedExports.length ? 'warn' : ''}`}>
            <p>{approvedExports.length ? 'There is no current client report. Earlier exports below are kept for the record but must not be sent as current:' : 'No client report has been exported yet.'}</p>
            {r.current.reasons.length ? (
              <ul>
                {r.current.reasons.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            ) : null}
          </div>
        )}
        {canExport ? (
          <form action={exportAction} className="actions">
            <input type="hidden" name="assessmentId" value={a.id} />
            <SubmitButton pendingText="Exporting…">Export client report for version {m.approval?.approval?.report_version}</SubmitButton>
            <span className="hint">Creates write-once client files containing only accepted findings, without raw page text.</span>
          </form>
        ) : a.state === 'needs_review' ? (
          <p>
            <Link href={`/assessments/${a.id}/review#approve`}>Review and approve a version</Link> to export a client report.
          </p>
        ) : null}
      </section>

      <section aria-labelledby="exp-h">
        <h2 id="exp-h" className="section-title">
          Exported client reports
        </h2>
        {approvedExports.length === 0 ? (
          <p className="muted">None yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Version</th>
                  <th scope="col">Exported</th>
                  <th scope="col">Status</th>
                  <th scope="col">Files</th>
                </tr>
              </thead>
              <tbody>
                {approvedExports.map((e) => {
                  const isCurrent = current?.export.id === e.id;
                  return (
                    <tr key={e.id}>
                      <td>{e.report_version}</td>
                      <td>
                        {fmtTime(e.exported_at)}
                        <div className="muted">{e.exported_by ? 'by a workspace member' : 'from the command line'}</div>
                      </td>
                      <td>{isCurrent ? <span className="pill ok">current</span> : <span className="pill unknown">superseded or invalid</span>}</td>
                      <td>
                        <div className="actions">
                          <a href={fileUrl(a.id, e.html_path)} target="_blank" rel="noopener">
                            HTML
                          </a>
                          <a href={fileUrl(a.id, e.json_path, true)}>JSON</a>
                        </div>
                        <div className="muted id">sha256 {e.html_sha256?.slice(0, 12)}…</div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="ver-h">
        <h2 id="ver-h" className="section-title">
          Versions and approvals
        </h2>
        <p className="muted">Every review change creates a new version. An approval belongs to one version and its exact content; it stops applying when anything changes.</p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Version</th>
                <th scope="col">Change</th>
                <th scope="col">Approval</th>
              </tr>
            </thead>
            <tbody>
              {r.versions.map((v) => {
                const ap = r.approvals.find((x) => x.report_version === v.version);
                const valid = ap && m.approval?.valid && m.approval.approval?.id === ap.id;
                return (
                  <tr key={v.version}>
                    <td>
                      {v.version}
                      {v.version === latestVersion ? <div className="muted">latest</div> : null}
                    </td>
                    <td>
                      {v.change_reason}
                      <div className="muted">
                        {v.created_by.replace(/\s*<.*>$/, '')}, {fmtTime(v.created_at)}
                      </div>
                    </td>
                    <td>
                      {ap ? (
                        valid ? (
                          <span className="pill ok">approved</span>
                        ) : (
                          <span className="pill unknown">approved, no longer applies</span>
                        )
                      ) : (
                        <span className="muted">—</span>
                      )}
                      {ap ? (
                        <div className="muted">
                          {ap.reviewer.replace(/\s*<.*>$/, '')}, {fmtTime(ap.approved_at)}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {m.approval && !m.approval.valid && r.approvals.length ? (
          <div className="notice warn" style={{ marginTop: '1rem' }}>
            <p>Why the latest approval no longer applies:</p>
            <ul>
              {m.approval.reasons.map((x, i) => (
                <li key={i}>{x}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <section aria-labelledby="int-h">
        <h2 id="int-h" className="section-title">
          Internal records
        </h2>
        <p className="muted">For the agency only: drafts and the approved assessment record include internal notes and evidence detail. Never send these to a client.</p>
        {internal.length === 0 ? (
          <p className="muted">None yet.</p>
        ) : (
          <ul>
            {internal.map((x) => (
              <li key={x.path}>
                <a href={fileUrl(a.id, x.path, !x.path.endsWith('.html'))} target={x.path.endsWith('.html') ? '_blank' : undefined} rel="noopener">
                  {x.path.slice(a.id.length + 1)}
                </a>{' '}
                <span className="muted">{x.immutable ? 'write-once' : 're-rendered with each version'}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
