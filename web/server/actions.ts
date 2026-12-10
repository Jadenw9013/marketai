'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { GiError } from '../../src/domain/errors.js';
import { hashPassword, LOCAL_SESSION_COOKIE, signSession, verifyPassword, emailAllowed } from '../../src/service/auth.js';
import * as svc from '../../src/service/assessments.js';
import { withParam } from '../format.js';
import { getApp } from './app.js';
import { kickWorker } from './kick.js';
import { requireSession, sessionSecret, supabaseServerClient, WORKSPACE_COOKIE, type Session } from './session.js';

/*
 * Form actions. Each one authenticates from the request cookies, derives the
 * workspace from membership (never from form fields), calls the service, and
 * redirects back with a short message. Errors raised by our own code carry a
 * plain explanation; anything else is logged and reported generically.
 */

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === 'string' ? v.trim() : '';
};
const lines = (f: FormData, k: string) =>
  str(f, k)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

function messageFor(err: unknown, log: (e: string, f?: Record<string, unknown>) => void): string {
  if (err instanceof GiError) {
    return [err.message, ...err.details.slice(0, 3)].join(' ').slice(0, 400);
  }
  log('action.error', { error: err instanceof Error ? err.message : String(err) });
  return 'The action could not be completed because of an unexpected server error. It has been logged; try again, and check Settings → Health if it repeats.';
}

async function act(back: string, fn: (s: Session) => Promise<string | void>, okMsg?: string): Promise<never> {
  const s = await requireSession();
  let target: string;
  try {
    const dest = await fn(s);
    target = withParam(typeof dest === 'string' ? dest : back, 'ok', okMsg);
  } catch (err) {
    target = withParam(back, 'err', messageFor(err, s.app.deps.log));
  }
  redirect(target);
}

const assessmentPath = (id: string, tab = '') => `/assessments/${encodeURIComponent(id)}${tab}`;

// ------------------------------------------------------------------ sign-in

export async function signIn(form: FormData): Promise<void> {
  const app = await getApp();
  const email = str(form, 'email').toLowerCase();
  const password = String(form.get('password') ?? '');
  let error: string | null = null;
  if (!email || !password) error = 'Enter your email and password.';
  else if (!emailAllowed(email, app.config.allowedEmails)) error = 'This email address is not allowed to use this workspace.';
  else if (app.config.authMode === 'supabase') {
    const supabase = await supabaseServerClient(app.config);
    const { error: e } = await supabase.auth.signInWithPassword({ email, password });
    if (e) error = 'Email or password is incorrect, or the account is not confirmed yet.';
  } else {
    if (app.config.production) error = 'Local accounts are disabled in production.';
    else {
      const acct = await app.deps.store.getLocalAccount(email);
      if (!acct || !(await verifyPassword(password, acct.password_hash))) error = 'Email or password is incorrect.';
      else {
        (await cookies()).set(LOCAL_SESSION_COOKIE, signSession(sessionSecret(app.config), acct.id, Date.now()), {
          httpOnly: true,
          sameSite: 'lax',
          secure: app.config.production,
          path: '/',
          maxAge: 12 * 3600,
        });
      }
    }
  }
  if (error) {
    app.deps.log('auth.sign_in_failed', { mode: app.config.authMode });
    redirect(withParam('/login', 'err', error));
  }
  redirect('/assessments');
}

/** Development only: create a local account (the first account becomes owner of its own workspace). */
export async function createLocalAccount(form: FormData): Promise<void> {
  const app = await getApp();
  const email = str(form, 'email').toLowerCase();
  const password = String(form.get('password') ?? '');
  if (app.config.authMode !== 'local' || app.config.production) redirect(withParam('/login', 'err', 'Local accounts are not available on this server.'));
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) redirect(withParam('/login?mode=create', 'err', 'Enter a valid email address.'));
  if (!emailAllowed(email, app.config.allowedEmails)) redirect(withParam('/login?mode=create', 'err', 'This email address is not allowed to use this workspace.'));
  if (await app.deps.store.getLocalAccount(email)) redirect(withParam('/login', 'err', 'An account with that email already exists. Sign in instead.'));
  let hash: string;
  try {
    hash = await hashPassword(password);
  } catch {
    redirect(withParam('/login?mode=create', 'err', 'Use a password of at least 12 characters.'));
  }
  await app.deps.store.createLocalAccount(email, hash);
  redirect(withParam('/login', 'ok', 'Account created. Sign in to continue.'));
}

export async function sendSignInLink(form: FormData): Promise<void> {
  const app = await getApp();
  const email = str(form, 'email').toLowerCase();
  if (app.config.authMode !== 'supabase') redirect('/login');
  if (!emailAllowed(email, app.config.allowedEmails)) redirect(withParam('/login?mode=link', 'err', 'This email address is not allowed to use this workspace.'));
  const supabase = await supabaseServerClient(app.config);
  const base = app.config.appUrl ?? '';
  const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: `${base}/auth/callback` } });
  // Same answer whether or not the account exists.
  if (error) app.deps.log('auth.link_failed', { status: (error as { status?: number }).status ?? null });
  redirect(withParam('/login?mode=link', 'ok', 'If that address has an account, a sign-in link is on its way. It expires in one hour.'));
}

export async function signOut(): Promise<void> {
  const app = await getApp();
  if (app.config.authMode === 'supabase') {
    const supabase = await supabaseServerClient(app.config);
    await supabase.auth.signOut();
  }
  const jar = await cookies();
  jar.delete(LOCAL_SESSION_COOKIE);
  jar.delete(WORKSPACE_COOKIE);
  redirect('/login');
}

export async function switchWorkspace(form: FormData): Promise<void> {
  const s = await requireSession();
  const wanted = str(form, 'workspaceId');
  const memberships = await s.app.deps.store.membershipsForUser(s.ctx.principal.userId);
  if (memberships.some((m) => m.workspace_id === wanted)) {
    (await cookies()).set(WORKSPACE_COOKIE, wanted, { httpOnly: true, sameSite: 'lax', secure: s.app.config.production, path: '/' });
  }
  redirect('/assessments');
}

// ------------------------------------------------------------------ assessments

export async function createAssessmentAction(form: FormData): Promise<void> {
  const mode = str(form, 'mode');
  await act(
    '/assessments/new',
    async ({ app, ctx }) => {
      let id: string;
      if (mode === 'demo') id = await svc.createDemoAssessment(app, ctx, str(form, 'fixture'));
      else {
        const journey = str(form, 'journey');
        if (journey === 'other') throw new GiError('UNSUPPORTED_JOURNEY', 'Only quote/consultation requests and appointment booking are supported. Other business models (e-commerce checkout, memberships, donations, marketplaces) would be assessed against the wrong journey, so they are refused rather than guessed.');
        id = await svc.createLiveAssessment(app, ctx, {
          businessName: str(form, 'businessName'),
          website: str(form, 'website'),
          location: str(form, 'location'),
          journey,
          objective: str(form, 'objective'),
          phone: str(form, 'phone') || undefined,
          address: str(form, 'address') || undefined,
        });
      }
      kickWorker(app);
      return assessmentPath(id);
    },
    mode === 'demo' ? 'Demo assessment started.' : 'Assessment created. Identity and page proposals are being prepared.',
  );
}

export async function confirmScopeAction(form: FormData): Promise<void> {
  const id = str(form, 'assessmentId');
  await act(
    assessmentPath(id),
    async ({ app, ctx }) => {
      const pages: { key: string; url: string; role: string }[] = [];
      const count = Math.min(Number(str(form, 'pageCount')) || 0, 12);
      for (let i = 0; i < count; i++) {
        if (form.get(`page_${i}_include`) !== 'on') continue;
        pages.push({ key: str(form, `page_${i}_key`), url: str(form, `page_${i}_url`), role: str(form, `page_${i}_role`) });
      }
      for (let i = 0; i < 2; i++) {
        const url = str(form, `extra_${i}_url`);
        if (url) pages.push({ key: `extra-${i + 1}`, url, role: str(form, `extra_${i}_role`) || 'service' });
      }
      const comparators = [];
      for (let i = 0; i < 2; i++) {
        const name = str(form, `cmp_${i}_name`);
        if (!name) continue;
        const website = str(form, `cmp_${i}_website`);
        comparators.push({
          name,
          website,
          location: str(form, `cmp_${i}_location`),
          rationale: str(form, `cmp_${i}_rationale`),
          pages: [{ key: 'home', url: str(form, `cmp_${i}_page`) || website, role: 'home' }],
        });
      }
      await svc.confirmScope(app, ctx, id, { candidateId: str(form, 'candidateId'), pages, comparators, note: str(form, 'note') });
      kickWorker(app);
    },
    'Scope confirmed. Research has started.',
  );
}

export async function resolveIdentityAction(form: FormData): Promise<void> {
  const id = str(form, 'assessmentId');
  await act(
    assessmentPath(id),
    async ({ app, ctx }) => {
      await svc.resolveIdentity(app, ctx, id, str(form, 'candidateId'), str(form, 'note'));
      kickWorker(app);
    },
    'Identity confirmed. Research continues.',
  );
}

export async function rejectIdentityAction(form: FormData): Promise<void> {
  const id = str(form, 'assessmentId');
  await act(assessmentPath(id), ({ app, ctx }) => svc.rejectIdentity(app, ctx, id, str(form, 'note') || 'Identity rejected by the reviewer.'), 'Assessment stopped. No research was done.');
}

export async function cancelAction(form: FormData): Promise<void> {
  const id = str(form, 'assessmentId');
  await act(assessmentPath(id), ({ app, ctx }) => svc.cancel(app, ctx, id, str(form, 'reason') || 'Cancelled by the reviewer.'), 'Assessment cancelled.');
}

export async function retryAction(form: FormData): Promise<void> {
  const id = str(form, 'assessmentId');
  await act(
    assessmentPath(id),
    async ({ app, ctx }) => {
      await svc.retryRun(app, ctx, id);
      kickWorker(app);
    },
    'Resumed. Work already recorded will not be repeated or billed again.',
  );
}

export async function rerunAction(form: FormData): Promise<void> {
  const id = str(form, 'assessmentId');
  await act(
    assessmentPath(id),
    async ({ app, ctx }) => {
      const next = await svc.rerunAssessment(app, ctx, id);
      kickWorker(app);
      return assessmentPath(next);
    },
    'New run started. The previous assessment and its reports are unchanged.',
  );
}

// ------------------------------------------------------------------ review

async function assertBase(s: Session, id: string, form: FormData) {
  const base = Number(str(form, 'baseVersion'));
  const m = await svc.reviewModel(s.app, s.ctx, id);
  if (!m.latest || m.latest.version !== base) {
    throw new GiError('STALE_VIEW', `The report changed to version ${m.latest?.version ?? '—'} since you opened it (you were looking at version ${base}). Your change was not applied; review the current version.`);
  }
  return m;
}

export async function reviewDecisionAction(form: FormData): Promise<void> {
  const id = str(form, 'assessmentId');
  const decision = str(form, 'decision');
  const findingId = str(form, 'findingId');
  await act(
    assessmentPath(id, `/review#${findingId || 'outcome'}`),
    async (s) => {
      await assertBase(s, id, form);
      if (decision === 'accept') await svc.review(s.app, s.ctx, id, { type: 'accept', findingIds: [findingId], reason: str(form, 'reason') || null });
      else if (decision === 'reject') await svc.review(s.app, s.ctx, id, { type: 'reject', findingIds: [findingId], reason: str(form, 'reason') || 'Rejected by the reviewer.' });
      else if (decision === 'accept_pending') await svc.review(s.app, s.ctx, id, { type: 'accept_pending', reason: str(form, 'reason') || 'Accepted after review.' });
      else throw new GiError('INPUT_INVALID', 'Unknown review decision.');
    },
    decision === 'reject' ? `${findingId} rejected; it will not appear in the client report.` : decision === 'accept_pending' ? 'All valid pending findings accepted.' : `${findingId} accepted.`,
  );
}

const OBS_FIELDS = ['statement', 'limitations'] as const;
const OPP_FIELDS = [
  'title',
  'hypothesis.statement',
  'hypothesis.mechanism',
  'alternativeExplanations',
  'missingInformation',
  'intervention.action',
  'intervention.status',
  'intervention.deliveryOptions',
  'cheapestTest',
  'successMeasure',
  'disconfirmationMeasure',
  'effort',
] as const;
const LIST_FIELDS = new Set(['limitations', 'alternativeExplanations', 'missingInformation']);

function getPath(o: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o);
}

export async function editFindingAction(form: FormData): Promise<void> {
  const id = str(form, 'assessmentId');
  const findingId = str(form, 'findingId');
  await act(
    assessmentPath(id, `/review#${findingId}`),
    async (s) => {
      const m = await assertBase(s, id, form);
      const content = m.latest!.content;
      const finding = findingId.startsWith('P') ? content.opportunities.find((p) => p.id === findingId) : content.observations.find((o) => o.id === findingId);
      if (!finding) throw new GiError('NOT_FOUND', `${findingId} is not in the current version.`);
      const fields = findingId.startsWith('P') ? OPP_FIELDS : OBS_FIELDS;
      const changes: Record<string, unknown> = {};
      for (const f of fields) {
        let next: unknown;
        if (f === 'intervention.deliveryOptions') next = form.getAll('intervention.deliveryOptions').map(String);
        else if (LIST_FIELDS.has(f)) next = lines(form, f);
        else next = str(form, f);
        if (JSON.stringify(next) !== JSON.stringify(getPath(finding, f))) changes[f] = next;
      }
      if (Object.keys(changes).length === 0) throw new GiError('NO_CHANGE', 'Nothing was changed.');
      await svc.review(s.app, s.ctx, id, { type: 'edit', findingId, changes, reason: str(form, 'reason') || 'Edited by the reviewer.' });
    },
    `${findingId} edited. A new version was created; any earlier approval no longer applies.`,
  );
}

export async function outcomeAction(form: FormData): Promise<void> {
  const id = str(form, 'assessmentId');
  await act(
    assessmentPath(id, '/review#outcome'),
    async (s) => {
      await assertBase(s, id, form);
      await svc.review(s.app, s.ctx, id, { type: 'outcome', disposition: str(form, 'disposition') as 'no_action_justified', rationale: str(form, 'rationale') });
    },
    'Outcome updated.',
  );
}

export async function approveAction(form: FormData): Promise<void> {
  const id = str(form, 'assessmentId');
  await act(
    assessmentPath(id, '/review#approve'),
    async ({ app, ctx }) => {
      const minutes = str(form, 'reviewMinutes');
      const r = await svc.approveVersion(app, ctx, id, {
        version: Number(str(form, 'version')),
        hash: str(form, 'hash'),
        reviewMinutes: minutes ? Math.max(0, Math.min(1000, Math.round(Number(minutes)))) : null,
        note: str(form, 'note') || null,
      });
      return withParam(assessmentPath(id, '/reports'), 'ok', `Version ${r.version} approved. Export it to produce the client report.`);
    },
  );
}

export async function exportAction(form: FormData): Promise<void> {
  const id = str(form, 'assessmentId');
  await act(assessmentPath(id, '/reports'), async ({ app, ctx }) => {
    const r = await svc.exportReport(app, ctx, id);
    return withParam(assessmentPath(id, '/reports'), 'ok', `Client report for version ${r.version} exported.`);
  });
}

export async function verifyAction(form: FormData): Promise<void> {
  const file = form.get('file');
  await act('/verify', async ({ app, ctx }) => {
    if (!(file instanceof File) || file.size === 0) throw new GiError('INPUT_INVALID', 'Choose an exported report file to check.');
    const r = await svc.verifyUpload(app, ctx, Buffer.from(await file.arrayBuffer()));
    const sp = new URLSearchParams({ result: JSON.stringify(r).slice(0, 1500) });
    return `/verify?${sp.toString()}`;
  });
}

// ------------------------------------------------------------------ settings

export async function updateSettingsAction(form: FormData): Promise<void> {
  await act(
    '/settings',
    ({ app, ctx }) =>
      svc.updateSettings(app, ctx, {
        perRunBudgetUsd: str(form, 'perRunBudgetUsd'),
        totalBudgetUsd: str(form, 'totalBudgetUsd'),
        liveEnabled: form.get('liveEnabled') === 'on',
      }),
    'Settings saved.',
  );
}

export async function addMemberAction(form: FormData): Promise<void> {
  await act('/settings', ({ app, ctx }) => svc.addMemberByEmail(app, ctx, str(form, 'email'), (str(form, 'role') || 'viewer') as 'viewer'), 'Member added.');
}

export async function removeMemberAction(form: FormData): Promise<void> {
  await act('/settings', ({ app, ctx }) => svc.removeMember(app, ctx, str(form, 'userId')), 'Member removed.');
}
