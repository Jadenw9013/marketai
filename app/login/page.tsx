import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Flash } from '../../web/components/Flash';
import { SubmitButton } from '../../web/components/SubmitButton';
import { sendSignInLink, signIn } from '../../web/server/actions';
import { getApp } from '../../web/server/app';
import { getSession } from '../../web/server/session';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign in' };

type SP = Promise<{ mode?: string; ok?: string; err?: string }>;

/** Only hosted (Supabase) servers show this page. Local development has no sign-in and redirects straight in. */
export default async function LoginPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  try {
    await getApp();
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
  const link = sp.mode === 'link';
  return (
    <div className="signin">
      <div className="panel">
        <h1>Growth Intelligence</h1>
        <Flash ok={sp.ok} err={sp.err} />
        {link ? (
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
            <Link href="/login?mode=link">Email me a sign-in link</Link>
          </form>
        )}
      </div>
    </div>
  );
}
