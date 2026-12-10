import { notFound } from 'next/navigation';
import type { App } from '../../src/app.js';
import { GiError } from '../../src/domain/errors.js';
import type { WorkspaceContext } from '../../src/service/auth.js';
import { assessmentDetail } from '../../src/service/assessments.js';
import { STATE_COPY } from '../format';
import { NavLink } from './NavLink';

/**
 * Assessment header and tabs. Rendered by each page (not a layout) so the
 * state and counts are recomputed on every request and after every action.
 */
export async function CaseHeader({ app, ctx, id }: { app: App; ctx: WorkspaceContext; id: string }) {
  let d;
  try {
    d = await assessmentDetail(app, ctx, id);
  } catch (err) {
    if (err instanceof GiError && err.code === 'NOT_FOUND') notFound();
    throw err;
  }
  const a = d.assessment;
  const s = STATE_COPY[a.state];
  const base = `/assessments/${a.id}`;
  return (
    <>
      {a.synthetic ? (
        <div className="demo-band" role="note">
          Demo on synthetic data. This business is fictional, no live research was done, and nothing here describes a real company.
        </div>
      ) : null}
      <div className="case-head">
        <div>
          <h1>{d.business.name}</h1>
          <div className="meta">
            <span>{d.business.canonical_domain}</span>
            <span>{d.business.location}</span>
            <span>{a.journey === 'book_appointment' ? 'Journey: book an appointment' : 'Journey: request a quote'}</span>
            {a.source_mode === 'live' ? <span className="mode live">Live</span> : <span className="mode demo">Demo</span>}
          </div>
        </div>
        <span className={`state ${s.tone}`}>{s.label}</span>
      </div>
      <nav className="tabs" aria-label="Assessment sections">
        <NavLink href={base} exact>
          Overview
        </NavLink>
        <NavLink href={`${base}/evidence`}>
          Evidence<span className="count">{d.evidenceSummary.total}</span>
        </NavLink>
        <NavLink href={`${base}/review`}>
          Findings and review{d.versions.length ? <span className="count">v{d.versions[0]!.version}</span> : null}
        </NavLink>
        <NavLink href={`${base}/reports`}>
          Reports<span className="count">{d.exports.filter((e) => e.kind === 'approved').length}</span>
        </NavLink>
      </nav>
    </>
  );
}
