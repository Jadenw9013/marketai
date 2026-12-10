import { describeConfig, liveReadiness } from '../../../src/config/env.js';
import { settingsModel } from '../../../src/service/assessments.js';
import { Flash } from '../../../web/components/Flash';
import { SubmitButton } from '../../../web/components/SubmitButton';
import { fmtTime, fmtUsd } from '../../../web/format';
import { addMemberAction, removeMemberAction, updateSettingsAction } from '../../../web/server/actions';
import { requireSession } from '../../../web/server/session';

export const metadata = { title: 'Settings' };

type SP = Promise<{ ok?: string; err?: string }>;

export default async function SettingsPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const { app, ctx } = await requireSession();
  const s = await settingsModel(app, ctx);
  const cfg = describeConfig(app.config);
  const ready = liveReadiness(app.config);
  const owner = ctx.role === 'owner';
  const jobs = await app.deps.store.jobStats();
  return (
    <>
      <h1>Settings</h1>
      <Flash ok={sp.ok} err={sp.err} />
      <div className="two-col">
        <section aria-labelledby="budget-h">
          <h2 id="budget-h">Live research and spending</h2>
          <p>
            This month: {fmtUsd(s.month.monthUsd)} of {fmtUsd(s.workspace.total_budget_usd)} used
            {s.month.openReservationsUsd > 0 ? `, including ${fmtUsd(s.month.openReservationsUsd)} reserved for calls in progress` : ''}. The month runs from {fmtTime(s.month.monthStart)}.
          </p>
          <form action={updateSettingsAction} className="stack">
            <fieldset disabled={!owner}>
              <legend>Workspace limits</legend>
              <label className="check">
                <input type="checkbox" name="liveEnabled" defaultChecked={s.workspace.live_enabled} />
                <span>
                  Allow live research in this workspace
                  <span className="hint" style={{ display: 'block' }}>
                    When off, only demo assessments on synthetic data can run.
                  </span>
                </span>
              </label>
              <div className="grid-2" style={{ marginTop: '0.75rem' }}>
                <label>
                  Limit per run (USD) <span className="hint">0 to 5. A run stops before a call that could exceed it.</span>
                  <input type="number" name="perRunBudgetUsd" min={0} max={5} step={0.01} defaultValue={s.workspace.per_run_budget_usd} />
                </label>
                <label>
                  Limit per calendar month (USD) <span className="hint">0 to 1,000, across all runs.</span>
                  <input type="number" name="totalBudgetUsd" min={0} max={1000} step={0.01} defaultValue={s.workspace.total_budget_usd} />
                </label>
              </div>
              <p className="hint">Each paid call reserves its worst-case cost first and is settled with the provider’s reported cost. A run’s limit is fixed when the run starts.</p>
              {owner ? (
                <div>
                  <SubmitButton pendingText="Saving…">Save limits</SubmitButton>
                </div>
              ) : (
                <p className="hint">Only owners can change limits.</p>
              )}
            </fieldset>
          </form>

          <h2 style={{ marginTop: '2rem' }}>Members</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Person</th>
                  <th scope="col">Role</th>
                  {owner ? <th scope="col"></th> : null}
                </tr>
              </thead>
              <tbody>
                {s.members.map((m) => (
                  <tr key={m.user_id}>
                    <td>
                      {m.display_name}
                      <div className="muted">{m.email}</div>
                    </td>
                    <td>{m.role}</td>
                    {owner ? (
                      <td>
                        {m.user_id !== ctx.principal.userId ? (
                          <form action={removeMemberAction}>
                            <input type="hidden" name="userId" value={m.user_id} />
                            <button className="quiet" type="submit">
                              Remove
                            </button>
                          </form>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {owner ? (
            <form action={addMemberAction} className="stack" style={{ marginTop: '1rem' }}>
              <div className="grid-2">
                <label>
                  Email <span className="hint">They must have signed in once.</span>
                  <input type="email" name="email" required />
                </label>
                <label>
                  Role
                  <select name="role" defaultValue="reviewer">
                    <option value="viewer">Viewer: can read</option>
                    <option value="reviewer">Reviewer: can run, review, approve and export</option>
                    <option value="owner">Owner: also manages limits and members</option>
                  </select>
                </label>
              </div>
              <div>
                <SubmitButton className="secondary" pendingText="Adding…">
                  Add member
                </SubmitButton>
              </div>
            </form>
          ) : null}
        </section>

        <section aria-labelledby="prov-h">
          <h2 id="prov-h">Server configuration</h2>
          <p className="muted">Set by the operator in the server environment (.env.local for local use, or the hosting platform’s secret settings). Values are never shown here.</p>
          <dl className="fields" style={{ fontSize: 'var(--step--1)' }}>
            <dt>Live research</dt>
            <dd style={{ fontFamily: 'inherit' }}>{ready.ready ? 'Ready' : `Not available: set ${ready.missing.join(' and ')}`}</dd>
            <dt>Analysis model</dt>
            <dd style={{ fontFamily: 'inherit' }}>{cfg.providers.anthropic}</dd>
            <dt>Website collection</dt>
            <dd style={{ fontFamily: 'inherit' }}>Firecrawl: {cfg.providers.firecrawl}</dd>
            <dt>Performance tests</dt>
            <dd style={{ fontFamily: 'inherit' }}>PageSpeed Insights: {cfg.providers.pagespeed}</dd>
            <dt>Search lookup</dt>
            <dd style={{ fontFamily: 'inherit' }}>DataForSEO: {cfg.providers.dataforseo}</dd>
            <dt>Database</dt>
            <dd style={{ fontFamily: 'inherit' }}>{cfg.database}</dd>
            <dt>Sign-in</dt>
            <dd style={{ fontFamily: 'inherit' }}>{cfg.auth === 'supabase' ? 'Supabase Auth' : 'Local development accounts'}</dd>
            <dt>Background worker</dt>
            <dd style={{ fontFamily: 'inherit' }}>{cfg.worker}</dd>
            <dt>Job queue</dt>
            <dd style={{ fontFamily: 'inherit' }}>{jobs.length ? jobs.map((j) => `${j.n} ${j.status}`).join(', ') : 'empty'}</dd>
          </dl>

          <h2 style={{ marginTop: '2rem' }}>Activity</h2>
          {s.audit.length === 0 ? (
            <p className="muted">No activity yet.</p>
          ) : (
            <ul className="timeline">
              {s.audit.map((e, i) => (
                <li key={i}>
                  {e.action.replace(/[._]/g, ' ')} <span className="muted">{fmtTime(e.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
