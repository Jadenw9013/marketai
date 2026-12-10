import Link from 'next/link';
import { NavLink } from '../../web/components/NavLink';
import { signOut, switchWorkspace } from '../../web/server/actions';
import { requireSession } from '../../web/server/session';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { app, ctx } = await requireSession();
  const hosted = app.config.authMode === 'supabase';
  const memberships = hosted ? await app.deps.store.membershipsForUser(ctx.principal.userId) : [];
  return (
    <>
      <header className="topbar">
        <Link className="brand" href="/assessments">
          Growth Intelligence
        </Link>
        <nav aria-label="Main">
          <NavLink href="/assessments">Assessments</NavLink>
          <NavLink href="/settings">Settings</NavLink>
        </nav>
        {hosted ? (
          <div className="who">
            {memberships.length > 1 ? (
              <form action={switchWorkspace} className="actions">
                <select name="workspaceId" defaultValue={ctx.workspaceId} aria-label="Workspace">
                  {memberships.map((m) => (
                    <option key={m.workspace_id} value={m.workspace_id}>
                      {m.name}
                    </option>
                  ))}
                </select>
                <button className="secondary" type="submit">
                  Switch
                </button>
              </form>
            ) : null}
            <span>{ctx.principal.email}</span>
            <form action={signOut}>
              <button className="quiet" type="submit">
                Sign out
              </button>
            </form>
          </div>
        ) : null}
      </header>
      <main id="content">{children}</main>
    </>
  );
}
