import { randomBytes } from 'node:crypto';

/**
 * Application-issued identifiers. Only application code creates these; model
 * output can reference them but never mint them (validators check existence).
 */
export const ID_PREFIXES = {
  workspace: 'ws',
  business: 'biz',
  assessment: 'as',
  evidence: 'ev',
  manifest: 'mf',
  collectionStep: 'cs',
  candidate: 'cand',
  approval: 'ap',
  exportRecord: 'ex',
  modelCall: 'mc',
  reviewDecision: 'rd',
  user: 'usr',
  job: 'job',
  ledger: 'led',
} as const;

export type IdKind = keyof typeof ID_PREFIXES;

export function newId(kind: IdKind): string {
  return `${ID_PREFIXES[kind]}_${randomBytes(8).toString('hex')}`;
}

export function idPattern(kind: IdKind): RegExp {
  return new RegExp(`^${ID_PREFIXES[kind]}_[a-f0-9]{16}$`);
}

export function isId(kind: IdKind, value: unknown): value is string {
  return typeof value === 'string' && idPattern(kind).test(value);
}

export const DEFAULT_WORKSPACE_ID = 'ws_0000000000000001';
