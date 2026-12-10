import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Flash } from '../../web/components/Flash';
import { SubmitButton } from '../../web/components/SubmitButton';
import { createLocalAccount, sendSignInLink, signIn } from '../../web/server/actions';
import { getApp } from '../../web/server/app';
import { getSession } from '../../web/server/session';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign in' };

type SP = Promise<{ mode?: string; ok?: string; err?: string }>;

export default async function LoginPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  let app;
  try {
    app = await getApp();
  } catch {
    return (
      <div className="signin">
        <div className="panel">
          <h1>Server not configured</h1>
          <p>The server refused to start because required settings are missing. The operator can see which ones in the deployment logs and in the runbook (docs/runbook.md).</p>
        </div>
      </div>
    );
  }
  if (await getSession()) redirect('/assessments');
  const local = app.config.authMode === 'local';
  const mode = sp.mode === 'create' && local ? 'create' : sp.mode === 'link' && !local ? 'link' : 'password';
  return (
    <div className="signin">
      <div className="panel">
        <h1>Growth Intelligence</h1>
        <p className="muted">Evidence-backed assessments, reviewed by a person before anything reaches a client.</p>
        <Flash ok={sp.ok} err={sp.err} />
        {mode === 'create' ? (
          <form action={createLocalAccount} className="stack">
            <p className="hint">Local development account. Stored only in this machine’s database and disabled in production.</p>
            <label>
              Email
              <input type="email" name="email" autoComplete="email" required />
            </label>
            <label>
              Password <span className="hint">At least 12 characters.</span>
              <input type="password" name="password" autoComplete="new-password" minLength={12} required />
            </label>
            <SubmitButton pendingText="Creating account…">Create account</SubmitButton>
            <Link href="/login">I already have an account</Link>
          </form>
        ) : mode === 'link' ? (
          <form action={sendSignInLink} className="stack">
            <label>
              Email
              <input type="email" name="email" autoComplete="email" required />
            </label>
            <SubmitButton pendingText="Sending…">Email me a sign-in link</SubmitButton>
            <Link href="/login">Sign in with a password instead</Link>
          </form>
        ) : (
          <form action={signIn} className="stack">
            <label>
              Email
              <input type="email" name="email" autoComplete="email" required />
            </label>
            <label>
              Password
              <input type="password" name="password" autoComplete="current-password" required />
            </label>
            <SubmitButton pendingText="Signing in…">Sign in</SubmitButton>
            {local ? (
              <p className="hint">
                Local mode. <Link href="/login?mode=create">Create a local account</Link>
              </p>
            ) : (
              <p className="hint">
                <Link href="/login?mode=link">Email me a sign-in link</Link>. Accounts are created by the workspace owner in Supabase.
              </p>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
