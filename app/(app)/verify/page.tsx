import Link from 'next/link';
import { Flash } from '../../../web/components/Flash';
import { SubmitButton } from '../../../web/components/SubmitButton';
import { fmtTime } from '../../../web/format';
import { verifyAction } from '../../../web/server/actions';
import { requireSession } from '../../../web/server/session';

export const metadata = { title: 'Check a report file' };

type SP = Promise<{ ok?: string; err?: string; result?: string }>;
interface Result {
  sha256: string;
  matches: { assessmentId: string; version: number; file: string; exportedAt: string }[];
  isCurrent: boolean;
  current: { assessmentId: string; version: number } | null;
  reasons: string[];
}

export default async function VerifyPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  await requireSession();
  let result: Result | null = null;
  try {
    result = sp.result ? (JSON.parse(sp.result) as Result) : null;
  } catch {
    result = null;
  }
  return (
    <div className="narrow">
      <h1>Check a report file</h1>
      <p>Before sending or relying on a report file, check that it is an approved export from this workspace and that it is still the current version.</p>
      <Flash ok={sp.ok} err={sp.err} />
      <form action={verifyAction} className="stack">
        <label>
          Report file (HTML or JSON)
          <input type="file" name="file" accept=".html,.json,text/html,application/json" required />
        </label>
        <div>
          <SubmitButton pendingText="Checking…">Check file</SubmitButton>
        </div>
      </form>
      {result ? (
        <section style={{ marginTop: '1.5rem' }} aria-live="polite">
          {result.isCurrent ? (
            <div className="notice ok">
              <p>This file is the current approved report (version {result.current?.version}).</p>
            </div>
          ) : result.matches.length ? (
            <div className="notice warn">
              <p>This file is an approved export, but it is not current.</p>
              <ul>
                {result.reasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="notice err">
              <p>{result.reasons[0] ?? 'This file does not match any approved export in this workspace.'}</p>
            </div>
          )}
          {result.matches.map((m, i) => (
            <p key={i}>
              Matches the {m.file} of version {m.version}, exported {fmtTime(m.exportedAt)}. <Link href={`/assessments/${m.assessmentId}/reports`}>Open its reports</Link>
            </p>
          ))}
          <p className="muted id">SHA-256 {result.sha256}</p>
        </section>
      ) : null}
    </div>
  );
}
