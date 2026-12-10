import Link from 'next/link';
import { liveReadiness } from '../../../src/config/env.js';
import { listAssessments } from '../../../src/service/assessments.js';
import { Flash } from '../../../web/components/Flash';
import { AutoRefresh } from '../../../web/components/AutoRefresh';
import { fmtTime, RUNNING, STATE_COPY } from '../../../web/format';
import { requireSession } from '../../../web/server/session';

export const metadata = { title: 'Assessments' };

type SP = Promise<{ ok?: string; err?: string }>;

export default async function AssessmentsPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const { app, ctx } = await requireSession();
  const rows = await listAssessments(app, ctx);
  const ws = await app.deps.store.getWorkspace(ctx.workspaceId);
  const ready = liveReadiness(app.config);
  const canCreate = ctx.role !== 'viewer';
  return (
    <>
      <div className="case-head">
        <div>
          <h1>Assessments</h1>
          <p className="muted">Every run is kept. Re-running creates a new assessment beside the old one.</p>
        </div>
        {canCreate ? (
          <Link className="button" href="/assessments/new">
            New assessment
          </Link>
        ) : null}
      </div>
      <Flash ok={sp.ok} err={sp.err} />
      {!ready.ready ? (
        <div className="notice warn">
          <p>
            Live research is not available on this server: {ready.missing.join(' and ')} {ready.missing.length > 1 ? 'are' : 'is'} not set. Demo assessments on synthetic data still work. Settings explains how to add credentials.
          </p>
        </div>
      ) : !ws.live_enabled ? (
        <div className="notice warn">
          <p>Live research is turned off for this workspace. {ctx.role === 'owner' ? 'Turn it on and set budgets in Settings.' : 'A workspace owner can turn it on in Settings.'}</p>
        </div>
      ) : null}
      {rows.some((r) => RUNNING.has(r.state)) ? <AutoRefresh everyMs={6000} /> : null}
      {rows.length === 0 ? (
        <div className="empty">
          <h2>No assessments yet</h2>
          <p>Start with a business’s name, website, location and the customer journey you care about. You confirm the business and the pages before any research runs.</p>
          {canCreate ? (
            <Link className="button" href="/assessments/new">
              New assessment
            </Link>
          ) : (
            <p className="muted">You have view-only access; a reviewer or owner can start one.</p>
          )}
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Status</th>
                <th scope="col">Mode</th>
                <th scope="col">Report</th>
                <th scope="col">Started</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const s = STATE_COPY[r.state];
                return (
                  <tr key={r.id} className="row-link">
                    <td>
                      <Link className="cover" href={`/assessments/${r.id}`}>
                        {r.business_name}
                      </Link>
                      <div className="muted">
                        {r.canonical_domain}, {r.location}
                      </div>
                      {r.rerun_of ? <div className="muted">Re-run of an earlier assessment</div> : null}
                    </td>
                    <td>
                      <span className={`state ${s.tone}`}>{s.label}</span>
                    </td>
                    <td>{r.source_mode === 'live' ? <span className="mode live">Live</span> : <span className="mode demo">Demo</span>}</td>
                    <td>{r.latest_version ? `Version ${r.latest_version}${r.state === 'exported' ? ', exported' : r.state === 'approved' ? ', approved' : ''}` : <span className="muted">—</span>}</td>
                    <td>{fmtTime(r.created_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
