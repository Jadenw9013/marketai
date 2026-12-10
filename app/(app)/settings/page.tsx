import Link from 'next/link';
import { liveReadiness } from '../../../src/config/env.js';
import { settingsModel } from '../../../src/service/assessments.js';
import { Flash } from '../../../web/components/Flash';
import { SubmitButton } from '../../../web/components/SubmitButton';
import { fmtUsd } from '../../../web/format';
import { addMemberAction, removeMemberAction, updateSettingsAction } from '../../../web/server/actions';
import { requireSession } from '../../../web/server/session';

export const metadata = { title: 'Settings' };

type SP = Promise<{ ok?: string; err?: string }>;

export default async function SettingsPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const { app, ctx } = await requireSession();
  const s = await settingsModel(app, ctx);
  const ready = liveReadiness(app.config);
  const owner = ctx.role === 'owner';
  const hosted = app.config.authMode === 'supabase';
  return (
    <div className="narrow">
      <h1>Settings</h1>
      <Flash ok={sp.ok} err={sp.err} />

      <h2>Research on real businesses</h2>
      {ready.ready ? (
        <form action={updateSettingsAction} className="stack">
          <fieldset disabled={!owner}>
            <label className="check">
              <input type="checkbox" name="liveEnabled" defaultChecked={s.workspace.live_enabled} />
              <span>Allow research on real businesses</span>
            </label>
            <div className="grid-2">
              <label>
                Spending limit per run (USD)
                <input type="number" name="perRunBudgetUsd" min={0} max={5} step={0.01} defaultValue={s.workspace.per_run_budget_usd} />
              </label>
              <label>
                Spending limit per month (USD)
                <input type="number" name="totalBudgetUsd" min={0} max={1000} step={0.01} defaultValue={s.workspace.total_budget_usd} />
              </label>
            </div>
            <p className="hint">
              Used this month: {fmtUsd(s.month.monthUsd)} of {fmtUsd(s.workspace.total_budget_usd)}. A run stops before a call that could exceed its limit.
            </p>
            {owner ? (
              <div>
                <SubmitButton pendingText="Saving…">Save</SubmitButton>
              </div>
            ) : null}
          </fieldset>
        </form>
      ) : (
        <p>
          Not available yet: {ready.missing.join(' and ')} {ready.missing.length > 1 ? 'are' : 'is'} not set. Add {ready.missing.length > 1 ? 'them' : 'it'} to <code>.env.local</code> and restart the server. Until then, demo businesses work without any keys.
        </p>
      )}

      {hosted ? (
        <>
          <h2 className="section-title">People</h2>
          <ul className="cases">
            {s.members.map((m) => (
              <li key={m.user_id}>
                <span>
                  <strong>{m.display_name}</strong>
                  <span className="muted">
                    {m.email}, {m.role}
                  </span>
                </span>
                {owner && m.user_id !== ctx.principal.userId ? (
                  <form action={removeMemberAction}>
                    <input type="hidden" name="userId" value={m.user_id} />
                    <button className="quiet" type="submit">
                      Remove
                    </button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
          {owner ? (
            <form action={addMemberAction} className="start">
              <label htmlFor="member-email">Add someone who has signed in once</label>
              <div className="row">
                <input id="member-email" type="email" name="email" placeholder="Email" required />
                <select name="role" defaultValue="reviewer" aria-label="Role">
                  <option value="viewer">Viewer</option>
                  <option value="reviewer">Reviewer</option>
                  <option value="owner">Owner</option>
                </select>
                <SubmitButton className="secondary" pendingText="Adding…">
                  Add
                </SubmitButton>
              </div>
            </form>
          ) : null}
        </>
      ) : null}

      <h2 className="section-title">Check a report file</h2>
      <p>
        Before sending a report file, <Link href="/verify">check that it is the current approved version</Link>.
      </p>
    </div>
  );
}
