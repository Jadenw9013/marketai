import Link from 'next/link';
import { liveReadiness } from '../../../../src/config/env.js';
import { Flash } from '../../../../web/components/Flash';
import { SubmitButton } from '../../../../web/components/SubmitButton';
import { fmtUsd } from '../../../../web/format';
import { createAssessmentAction } from '../../../../web/server/actions';
import { requireSession } from '../../../../web/server/session';

export const metadata = { title: 'New assessment' };

type SP = Promise<{ ok?: string; err?: string }>;

export default async function NewAssessmentPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const { app, ctx } = await requireSession();
  if (ctx.role === 'viewer') {
    return (
      <div className="narrow">
        <h1>New assessment</h1>
        <p>You have view-only access to this workspace. Ask an owner for the reviewer role to start assessments.</p>
      </div>
    );
  }
  const ws = await app.deps.store.getWorkspace(ctx.workspaceId);
  const ready = liveReadiness(app.config);
  const liveOk = ready.ready && ws.live_enabled;
  const fixtures = app.listFixtures();
  return (
    <div className="narrow">
      <p>
        <Link href="/assessments">Assessments</Link>
      </p>
      <h1>New assessment</h1>
      <Flash ok={sp.ok} err={sp.err} />
      <form action={createAssessmentAction} className="stack">
        <fieldset>
          <legend>Research mode</legend>
          <div className="grid-2">
            <label className="radio-card">
              <input type="radio" name="mode" value="live" defaultChecked={liveOk} disabled={!liveOk} />
              <span>
                Live research
                <span className="hint" style={{ display: 'block' }}>
                  {liveOk
                    ? `Fetches public pages you confirm, runs PageSpeed tests, and analyses them with Claude. Limited to ${fmtUsd(ws.per_run_budget_usd)} per run and ${fmtUsd(ws.total_budget_usd)} per month.`
                    : !ready.ready
                      ? `Unavailable: ${ready.missing.join(' and ')} not configured on this server.`
                      : 'Unavailable: turned off for this workspace (Settings).'}
                </span>
              </span>
            </label>
            <label className="radio-card">
              <input type="radio" name="mode" value="demo" defaultChecked={!liveOk} />
              <span>
                Demo on synthetic data
                <span className="hint" style={{ display: 'block' }}>No network calls and no cost. Uses a fictional business; the report is marked synthetic everywhere.</span>
              </span>
            </label>
          </div>
        </fieldset>

        <fieldset>
          <legend>Business (live research)</legend>
          <div className="stack" style={{ display: 'grid', gap: '1rem' }}>
            <label>
              Business name
              <input type="text" name="businessName" maxLength={200} disabled={!liveOk} />
            </label>
            <label>
              Website <span className="hint">The business’s own site, e.g. example.com. Only pages on this domain can be researched.</span>
              <input type="text" name="website" inputMode="url" maxLength={500} disabled={!liveOk} />
            </label>
            <label>
              Location <span className="hint">City and region, used to tell similarly named businesses apart.</span>
              <input type="text" name="location" maxLength={200} disabled={!liveOk} />
            </label>
            <div className="grid-2">
              <label>
                Phone <span className="hint">Optional, helps confirm identity.</span>
                <input type="text" name="phone" maxLength={40} disabled={!liveOk} />
              </label>
              <label>
                Address <span className="hint">Optional.</span>
                <input type="text" name="address" maxLength={300} disabled={!liveOk} />
              </label>
            </div>
            <label>
              Customer journey
              <select name="journey" defaultValue="request_quote" disabled={!liveOk}>
                <option value="request_quote">Request a quote or consultation</option>
                <option value="book_appointment">Book an appointment</option>
                <option value="other">Something else (online checkout, memberships, donations…)</option>
              </select>
              <span className="hint">
                The assessment checks whether a new customer can find and complete this journey. Other business models are not supported yet and are refused rather than assessed against the wrong journey.
              </span>
            </label>
            <label>
              Objective <span className="hint">What the business owner wants to understand, in a sentence.</span>
              <textarea name="objective" maxLength={600} disabled={!liveOk} />
            </label>
          </div>
        </fieldset>

        <fieldset>
          <legend>Demo case</legend>
          <label>
            Synthetic business
            <select name="fixture" defaultValue={fixtures[0]?.id}>
              {fixtures.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.title.replace(/^SYNTHETIC:\s*/i, '')}
                </option>
              ))}
            </select>
          </label>
        </fieldset>

        <div className="actions">
          <SubmitButton pendingText="Starting…">Start assessment</SubmitButton>
          <span className="hint">For live research, you confirm the business and the exact pages before anything is fetched.</span>
        </div>
      </form>
    </div>
  );
}
