import Link from 'next/link';
import { liveReadiness } from '../../../src/config/env.js';
import { listAssessments } from '../../../src/service/assessments.js';
import { AutoRefresh } from '../../../web/components/AutoRefresh';
import { Flash } from '../../../web/components/Flash';
import { SubmitButton } from '../../../web/components/SubmitButton';
import { fmtDate, RUNNING, STATE_COPY } from '../../../web/format';
import { createAssessmentAction } from '../../../web/server/actions';
import { requireSession } from '../../../web/server/session';

export const metadata = { title: 'Assessments' };

type SP = Promise<{ ok?: string; err?: string }>;

/** Home: start an assessment, and see the ones already run. */
export default async function AssessmentsPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const { app, ctx } = await requireSession();
  const rows = await listAssessments(app, ctx);
  const ws = await app.deps.store.getWorkspace(ctx.workspaceId);
  const liveOk = liveReadiness(app.config).ready && ws.live_enabled;
  const canCreate = ctx.role !== 'viewer';
  const fixtures = app.listFixtures();
  return (
    <div className="narrow">
      <h1>Assessments</h1>
      <Flash ok={sp.ok} err={sp.err} />

      {canCreate && liveOk ? (
        <form action={createAssessmentAction} className="stack start">
          <input type="hidden" name="mode" value="live" />
          <label>
            Business name
            <input type="text" name="businessName" maxLength={200} required />
          </label>
          <div className="grid-2">
            <label>
              Website
              <input type="text" name="website" inputMode="url" maxLength={500} placeholder="example.com" required />
            </label>
            <label>
              City and region
              <input type="text" name="location" maxLength={200} required />
            </label>
          </div>
          <label>
            What should a new customer be able to do?
            <select name="journey" defaultValue="request_quote">
              <option value="request_quote">Request a quote or consultation</option>
              <option value="book_appointment">Book an appointment</option>
            </select>
          </label>
          <label>
            What does the owner want to understand?
            <textarea name="objective" minLength={10} maxLength={600} required />
          </label>
          <div className="actions">
            <SubmitButton pendingText="Starting…">Start assessment</SubmitButton>
            <span className="hint">You confirm the business and pages before anything is fetched.</span>
          </div>
        </form>
      ) : null}

      {canCreate ? (
        <form action={createAssessmentAction} className="start">
          <input type="hidden" name="mode" value="demo" />
          <label htmlFor="fixture">{liveOk ? 'Or try a demo business' : 'Pick a demo business'}</label>
          <div className="row">
            <select id="fixture" name="fixture" defaultValue={fixtures[0]?.id}>
              {fixtures.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.title.replace(/^SYNTHETIC:\s*/i, '')}
                </option>
              ))}
            </select>
            <SubmitButton className={liveOk ? 'secondary' : undefined} pendingText="Starting…">
              Start demo
            </SubmitButton>
          </div>
          {!liveOk ? (
            <p className="hint">
              Demo businesses are fictional. Research on real businesses turns on in <Link href="/settings">Settings</Link>.
            </p>
          ) : null}
        </form>
      ) : null}

      {rows.some((r) => RUNNING.has(r.state)) ? <AutoRefresh everyMs={6000} /> : null}
      {rows.length ? (
        <ul className="cases">
          {rows.map((r) => {
            const s = STATE_COPY[r.state];
            return (
              <li key={r.id}>
                <Link href={`/assessments/${r.id}`}>
                  <strong>{r.business_name}</strong>
                  <span className="muted">
                    {r.source_mode === 'live' ? r.canonical_domain : 'Demo'}, {fmtDate(r.created_at)}
                  </span>
                </Link>
                <span className={`state ${s.tone}`}>{s.label}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
