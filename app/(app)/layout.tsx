import Link from 'next/link';
import { NavLink } from '../../web/components/NavLink';
import { signOut, switchWorkspace } from '../../web/server/actions';
import { requireSession } from '../../web/server/session';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { app, ctx } = await requireSession();
  const memberships = await app.deps.store.membershipsForUser(ctx.principal.userId);
  return (
    <>
      <header className="topbar">
        <Link className="brand" href="/assessments">
          Growth Intelligence <span>{ctx.workspaceName}</span>
        </Link>
        <nav aria-label="Main">
          <NavLink href="/assessments">Assessments</NavLink>
          <NavLink href="/verify">Check a report file</NavLink>
          <NavLink href="/settings">Settings</NavLink>
        </nav>
        <div className="who">
          {memberships.length > 1 ? (
            <form action={switchWorkspace} className="actions">
              <label className="hint" style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                Workspace
                <select name="workspaceId" defaultValue={ctx.workspaceId}>
                  {memberships.map((m) => (
                    <option key={m.workspace_id} value={m.workspace_id}>
                      {m.name} ({m.role})
                    </option>
                  ))}
                </select>
              </label>
              <button className="secondary" type="submit">
                Switch
              </button>
            </form>
          ) : null}
          <span>
            {ctx.principal.email} ({ctx.role})
          </span>
          <form action={signOut}>
            <button className="quiet" type="submit">
              Sign out
            </button>
          </form>
        </div>
      </header>
      <main id="content">{children}</main>
    </>
  );
}
