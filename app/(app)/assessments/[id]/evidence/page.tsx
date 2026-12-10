import { orNotFound } from '../../../../../web/server/guard';
import { CaseHeader } from '../../../../../web/components/CaseHeader';
import type { EvidenceRecord } from '../../../../../src/domain/schemas.js';
import { EVIDENCE_STATUS_LABEL, PAGE_ROLE_LABEL, SOURCE_TYPE_LABEL, SUBJECT_ROLE_LABEL, UNKNOWN_EVIDENCE_STATUSES } from '../../../../../src/reports/labels.js';
import { assessmentDetail, evidenceFor } from '../../../../../src/service/assessments.js';
import { fmtTime, relativeAge } from '../../../../../web/format';
import { requireSession } from '../../../../../web/server/session';

export const metadata = { title: 'Evidence' };

type Params = Promise<{ id: string }>;

function statusPill(e: EvidenceRecord) {
  const cls = e.status === 'ok' ? 'ok' : UNKNOWN_EVIDENCE_STATUSES.has(e.status) ? 'unknown' : 'bad';
  return <span className={`pill ${cls}`}>{EVIDENCE_STATUS_LABEL[e.status] ?? e.status}</span>;
}

function EvidenceItem({ e, subjectName, now }: { e: EvidenceRecord; subjectName: string; now: number }) {
  const expired = Date.parse(e.expiresAt) <= now;
  const ps = e.data.pagespeed;
  return (
    <article className="evidence" id={e.id}>
      <header>
        <h3 style={{ fontSize: 'var(--step-0)', margin: 0 }}>
          {SOURCE_TYPE_LABEL[e.sourceType] ?? e.sourceType}
          {e.data.pageRole ? `, ${PAGE_ROLE_LABEL[e.data.pageRole]}` : ''}
          {e.sampleConditions.device ? ` (${e.sampleConditions.device})` : ''}
        </h3>
        {statusPill(e)}
      </header>
      <dl className="fields" style={{ fontSize: 'var(--step--1)' }}>
        <dt>Evidence id</dt>
        <dd className="id" style={{ fontFamily: 'inherit' }}>
          {e.id}
        </dd>
        <dt>About</dt>
        <dd style={{ fontFamily: 'inherit' }}>
          {subjectName} ({SUBJECT_ROLE_LABEL[e.subjectRole]})
        </dd>
        {e.requestedUrl ? (
          <>
            <dt>Requested</dt>
            <dd style={{ fontFamily: 'inherit', overflowWrap: 'anywhere' }}>{e.requestedUrl}</dd>
          </>
        ) : null}
        {e.finalUrl && e.finalUrl !== e.requestedUrl ? (
          <>
            <dt>Ended at</dt>
            <dd style={{ fontFamily: 'inherit', overflowWrap: 'anywhere' }}>{e.finalUrl}</dd>
          </>
        ) : null}
        <dt>Collected</dt>
        <dd style={{ fontFamily: 'inherit' }}>
          {e.collectionMode === 'fixture' ? 'Synthetic fixture (demo)' : 'Live'}, provider {e.providerStatus.replace('_', ' ')}
          {e.targetStatus !== null ? `, website answered HTTP ${e.targetStatus}` : ''}
          {e.retrievedAt ? `, ${fmtTime(e.retrievedAt)}` : ''}
          {e.cacheStatus === 'cached' ? `, served from provider cache${e.cacheAgeSeconds !== null ? ` (${Math.round(e.cacheAgeSeconds / 60)} min old)` : ''}` : ''}
        </dd>
        {e.statusDetail ? (
          <>
            <dt>Detail</dt>
            <dd style={{ fontFamily: 'inherit' }}>{e.statusDetail}</dd>
          </>
        ) : null}
        <dt>Expires</dt>
        <dd style={{ fontFamily: 'inherit' }}>
          {expired ? <strong style={{ color: 'var(--red)' }}>Expired {relativeAge(e.expiresAt, now)}</strong> : `${fmtTime(e.expiresAt)} (${relativeAge(e.expiresAt, now)})`}
        </dd>
        {e.data.title ? (
          <>
            <dt>Page title</dt>
            <dd>{e.data.title}</dd>
          </>
        ) : null}
        {ps ? (
          <>
            <dt>Lab test</dt>
            <dd style={{ fontFamily: 'inherit' }}>{ps.lab ? `LCP ${(ps.lab.lcpMs / 1000).toFixed(1)} s, CLS ${ps.lab.cls}, TBT ${ps.lab.tbtMs} ms (one simulated ${ps.strategy} load)` : 'No lab result'}</dd>
            <dt>Real-user data</dt>
            <dd style={{ fontFamily: 'inherit' }}>{ps.field ? `LCP p75 ${(ps.field.lcpP75Ms / 1000).toFixed(1)} s, CLS p75 ${ps.field.clsP75} (${ps.field.scope === 'origin' ? 'whole site' : 'this page'}, ${ps.field.window})` : 'Not available (too little traffic in the Chrome UX Report). Unknown, not a problem.'}</dd>
          </>
        ) : null}
        {e.data.listing ? (
          <>
            <dt>Listing</dt>
            <dd style={{ fontFamily: 'inherit' }}>
              {e.data.listing.name}, {e.data.listing.domain}, {e.data.listing.location}
              {e.data.listing.phone ? `, ${e.data.listing.phone}` : ''} ({e.data.listing.source})
            </dd>
          </>
        ) : null}
        {e.data.operator ? (
          <>
            <dt>Operator check</dt>
            <dd>
              {e.data.operator.statement} <span className="muted">({e.data.operator.method})</span>
            </dd>
          </>
        ) : null}
        {e.data.links?.length ? (
          <>
            <dt>Links found</dt>
            <dd style={{ fontFamily: 'inherit' }}>{e.data.links.length}</dd>
          </>
        ) : null}
        {e.flags.length ? (
          <>
            <dt>Flags</dt>
            <dd style={{ fontFamily: 'inherit' }}>{e.flags.join(', ')}</dd>
          </>
        ) : null}
        {e.contentHash ? (
          <>
            <dt>Content hash</dt>
            <dd className="id" style={{ fontFamily: 'inherit', overflowWrap: 'anywhere' }}>
              {e.contentHash}
            </dd>
          </>
        ) : null}
      </dl>
      {e.excerpt ? (
        <details>
          <summary>Captured text (internal only, never sent to clients)</summary>
          <div className="excerpt">{e.excerpt}</div>
        </details>
      ) : null}
      {e.data.links?.length ? (
        <details>
          <summary>Links on the page</summary>
          <ul style={{ fontSize: 'var(--step--1)', overflowWrap: 'anywhere' }}>
            {e.data.links.slice(0, 100).map((l, i) => (
              <li key={i}>
                {l.text || <span className="muted">(no text)</span>} <span className="muted">{l.href}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </article>
  );
}

export default async function EvidencePage({ params }: { params: Params }) {
  const { id } = await params;
  const { app, ctx } = await requireSession();
  const [d, evidence] = await orNotFound(Promise.all([assessmentDetail(app, ctx, id), evidenceFor(app, ctx, id)]));
  const now = app.deps.now().getTime();
  const names = new Map<string, string>([[d.business.id, d.business.name]]);
  for (const bid of new Set(evidence.map((e) => e.subjectBusinessId))) {
    if (!names.has(bid)) names.set(bid, (await app.deps.store.getBusiness(bid)).name);
  }
  const target = evidence.filter((e) => e.subjectRole === 'target');
  const comparators = evidence.filter((e) => e.subjectRole !== 'target');
  if (evidence.length === 0) {
    return (
      <>
        <CaseHeader app={app} ctx={ctx} id={id} />
        <div className="empty">
        <h2>No evidence yet</h2>
        <p>{d.assessment.state === 'awaiting_scope' ? 'Evidence is collected after you confirm the business and pages on the Overview tab.' : 'Evidence appears here as it is collected.'}</p>
      </div>
      </>
    );
  }
  return (
    <>
      <CaseHeader app={app} ctx={ctx} id={id} />
      <p>
        Everything the findings may cite. Each item records where it came from, when, and what the provider and the website returned. Blocked or unavailable items are shown as unknown; they are never evidence that something is missing.
        Website addresses are shown as text only; open them yourself only if you need to.
      </p>
      <h2 className="section-title">{d.business.name}</h2>
      {target.map((e) => (
        <EvidenceItem key={e.id} e={e} subjectName={names.get(e.subjectBusinessId) ?? 'Unknown'} now={now} />
      ))}
      {comparators.length ? (
        <>
          <h2 className="section-title">Declared comparators</h2>
          <p className="muted">Evidence about other businesses. It can support comparisons only and is never attributed to {d.business.name}.</p>
          {comparators.map((e) => (
            <EvidenceItem key={e.id} e={e} subjectName={names.get(e.subjectBusinessId) ?? 'Unknown'} now={now} />
          ))}
        </>
      ) : null}
    </>
  );
}
