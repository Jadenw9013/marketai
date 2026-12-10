import type { AssessmentState } from '../src/domain/states.js';

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' }).format(d);
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(d);
}

export function fmtUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return n === 0 ? '$0' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

export function relativeAge(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const future = ms < 0;
  const m = Math.round(Math.abs(ms) / 60_000);
  const text = m < 1 ? 'less than a minute' : m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
  return future ? `in ${text}` : `${text} ago`;
}

/** What the state means and what the reviewer can do next. */
export const STATE_COPY: Record<AssessmentState, { label: string; tone: 'run' | 'wait' | 'ok' | 'stop' | 'warn'; next: string }> = {
  created: { label: 'Queued', tone: 'run', next: 'Research starts in a moment.' },
  resolving_identity: { label: 'Checking identity', tone: 'run', next: 'Looking up the business and proposing pages to research.' },
  awaiting_scope: { label: 'Needs your confirmation', tone: 'wait', next: 'Confirm which business this is and which pages may be researched. Nothing is collected until you do.' },
  identity_ambiguous: { label: 'Identity unclear', tone: 'wait', next: 'More than one business matches. Choose the right one, or stop the assessment.' },
  collecting: { label: 'Collecting evidence', tone: 'run', next: 'Fetching the confirmed pages and performance tests.' },
  analyzing: { label: 'Analysing', tone: 'run', next: 'Drafting findings from the evidence, then checking them.' },
  needs_review: { label: 'Ready for review', tone: 'wait', next: 'Check each finding against its evidence, then approve at the bottom of the page.' },
  approved: { label: 'Approved', tone: 'ok', next: 'Approved. Create the client report when you are ready to share it.' },
  exported: { label: 'Report ready', tone: 'ok', next: 'Approved and ready to send. Changing any finding cancels the approval.' },
  partial: { label: 'Partial result', tone: 'warn', next: 'The run stopped before a full analysis. See what was collected and why it stopped; run again when the cause is fixed.' },
  blocked: { label: 'Stopped', tone: 'stop', next: 'Identity was rejected or research was not permitted. Start a new assessment if the details were wrong.' },
  failed: { label: 'Failed', tone: 'stop', next: 'Something went wrong that retrying will not fix. The reason is below.' },
  cancelled: { label: 'Cancelled', tone: 'stop', next: 'This assessment was cancelled. Run it again to start fresh.' },
  stale: { label: 'Evidence expired', tone: 'warn', next: 'The evidence is too old to approve or export. Run again for a current report.' },
};

export const RUNNING: ReadonlySet<string> = new Set(['created', 'resolving_identity', 'collecting', 'analyzing']);

export function withParam(path: string, key: string, value: string | null | undefined): string {
  if (!value) return path;
  const hashAt = path.indexOf('#');
  const hash = hashAt >= 0 ? path.slice(hashAt) : '';
  const [base, q = ''] = (hashAt >= 0 ? path.slice(0, hashAt) : path).split('?');
  const sp = new URLSearchParams(q);
  sp.set(key, value.slice(0, 400));
  return `${base}?${sp.toString()}${hash}`;
}

/** Artifact path → app URL (paths are app-issued: <assessmentId>/...). */
export function fileUrl(assessmentId: string, path: string, download = false): string {
  const rest = path.startsWith(`${assessmentId}/`) ? path.slice(assessmentId.length + 1) : path;
  return `/assessments/${assessmentId}/files/${rest.split('/').map(encodeURIComponent).join('/')}${download ? '?download=1' : ''}`;
}
