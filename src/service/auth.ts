import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { GiError } from '../domain/errors.js';
import type { MemberRole, Store, UserRow } from '../storage/store.js';

/*
 * Authorization is derived from the authenticated user and server-side
 * membership rows only. Request parameters and model output never name the
 * workspace: the workspace comes from the caller's membership, and every
 * assessment-scoped operation re-checks that the assessment belongs to it.
 */

export interface Principal {
  userId: string;
  email: string;
  displayName: string;
}

export interface WorkspaceContext {
  principal: Principal;
  workspaceId: string;
  workspaceName: string;
  role: MemberRole;
}

const RANK: Record<MemberRole, number> = { viewer: 1, reviewer: 2, owner: 3 };

export function requireRole(ctx: WorkspaceContext, minimum: MemberRole): void {
  if (RANK[ctx.role] < RANK[minimum]) {
    throw new GiError('FORBIDDEN', `This action needs the ${minimum} role; you are a ${ctx.role} in this workspace.`);
  }
}

export function emailAllowed(email: string, allowlist: string[]): boolean {
  if (allowlist.length === 0) return true;
  const e = email.trim().toLowerCase();
  const domain = e.slice(e.lastIndexOf('@'));
  return allowlist.some((a) => (a.startsWith('@') ? a === domain : a === e));
}

/**
 * Map an authenticated identity (Supabase user id, or a local account id) to
 * an application user. A user with no membership gets a new workspace they
 * own, so every account starts isolated.
 */
export async function ensureUser(
  store: Store,
  identity: { subject: string; email: string; displayName?: string },
  allowlist: string[],
): Promise<UserRow> {
  if (!identity.subject || !identity.email) throw new GiError('UNAUTHENTICATED', 'Sign in again.');
  if (!emailAllowed(identity.email, allowlist)) throw new GiError('FORBIDDEN', 'This email address is not allowed to use this workspace.');
  return store.transaction(async () => {
    const user = await store.upsertUser(identity.subject, identity.email.toLowerCase(), identity.displayName?.trim() || identity.email.split('@')[0]!);
    const memberships = await store.membershipsForUser(user.id);
    if (memberships.length === 0) {
      const ws = await store.createWorkspace(`${user.display_name}'s workspace`);
      await store.addMember(ws.id, user.id, 'owner');
      await store.audit({ workspaceId: ws.id, userId: user.id, action: 'workspace.created', target: ws.id });
    }
    return user;
  });
}

/**
 * The workspace for this request. `preferred` (e.g. from a cookie the user
 * chose) is honoured only if the user is a member of it; otherwise the
 * first membership is used.
 */
export async function workspaceContext(store: Store, user: UserRow, preferred?: string | null): Promise<WorkspaceContext> {
  const memberships = await store.membershipsForUser(user.id);
  if (memberships.length === 0) throw new GiError('FORBIDDEN', 'You are not a member of any workspace.');
  const m = memberships.find((x) => x.workspace_id === preferred) ?? memberships[0]!;
  return {
    principal: { userId: user.id, email: user.email, displayName: user.display_name },
    workspaceId: m.workspace_id,
    workspaceName: m.name,
    role: m.role,
  };
}

// ------------------------------------------------------------ local accounts (development only)

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, keylen: number, opts: { N: number; r: number; p: number }) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1 };

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 12) throw new GiError('WEAK_PASSWORD', 'Use at least 12 characters.');
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32, SCRYPT);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, saltHex, keyHex] = stored.split('$');
  if (alg !== 'scrypt' || !saltHex || !keyHex) return false;
  const key = await scrypt(password, Buffer.from(saltHex, 'hex'), 32, SCRYPT);
  const expected = Buffer.from(keyHex, 'hex');
  return expected.length === key.length && timingSafeEqual(expected, key);
}

export const LOCAL_SESSION_COOKIE = 'gi_session';
const SESSION_TTL_MS = 12 * 3600_000;

/** HMAC-signed session token: <accountId>.<expiryMs>.<sig>. No secrets inside. */
export function signSession(secret: string, accountId: string, now: number): string {
  const exp = now + SESSION_TTL_MS;
  const body = `${accountId}.${exp}`;
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function readSession(secret: string, token: string | undefined, now: number): string | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [id, expRaw, sig] = parts as [string, string, string];
  const expected = createHmac('sha256', secret).update(`${id}.${expRaw}`).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < now) return null;
  return /^[a-z]{2,5}_[a-f0-9]{16}$/.test(id) ? id : null;
}
