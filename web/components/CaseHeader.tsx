import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { App } from '../../src/app.js';
import { GiError } from '../../src/domain/errors.js';
import type { WorkspaceContext } from '../../src/service/auth.js';
import { assessmentDetail } from '../../src/service/assessments.js';
import { STATE_COPY } from '../format';

/**
 * Assessment header. Rendered by each page (not a layout) so the state is
 * recomputed on every request and after every action. `sub` names a page
 * below the assessment (the evidence list) and turns the header into the way back.
 */
export async function CaseHeader({ app, ctx, id, sub }: { app: App; ctx: WorkspaceContext; id: string; sub?: string }) {
  let d;
  try {
    d = await assessmentDetail(app, ctx, id);
  } catch (err) {
    if (err instanceof GiError && err.code === 'NOT_FOUND') notFound();
    throw err;
  }
  const a = d.assessment;
  const s = STATE_COPY[a.state];
  return (
    <>
      <p className="no-print">{sub ? <Link href={`/assessments/${a.id}`}>Back to {d.business.name}</Link> : <Link href="/assessments">All assessments</Link>}</p>
      {a.synthetic ? (
        <div className="demo-band" role="note">
          Demo. This business is fictional and nothing here describes a real company.
        </div>
      ) : null}
      <div className="case-head">
        <div>
          <h1>{sub ? `${sub}: ${d.business.name}` : d.business.name}</h1>
          <div className="meta">
            <span>{d.business.canonical_domain}</span>
            <span>{d.business.location}</span>
          </div>
        </div>
        <span className={`state ${s.tone}`}>{s.label}</span>
      </div>
    </>
  );
}
