import { GiError } from './errors.js';

export const ASSESSMENT_STATES = [
  'created',
  'resolving_identity',
  'identity_ambiguous',
  'awaiting_scope',
  'collecting',
  'analyzing',
  'needs_review',
  'approved',
  'exported',
  'partial',
  'blocked',
  'failed',
  'cancelled',
  'stale',
] as const;
export type AssessmentState = (typeof ASSESSMENT_STATES)[number];

export type Actor =
  | { kind: 'system'; component: string }
  | { kind: 'operator'; reviewer: string; command: string };

const TRANSITIONS: Record<AssessmentState, readonly AssessmentState[]> = {
  created: ['resolving_identity', 'cancelled', 'failed'],
  resolving_identity: ['collecting', 'identity_ambiguous', 'awaiting_scope', 'blocked', 'failed', 'cancelled'],
  identity_ambiguous: ['resolving_identity', 'blocked', 'cancelled'],
  awaiting_scope: ['resolving_identity', 'blocked', 'cancelled'],
  collecting: ['analyzing', 'partial', 'failed', 'cancelled'],
  analyzing: ['needs_review', 'partial', 'failed', 'cancelled'],
  needs_review: ['needs_review', 'approved', 'cancelled', 'stale'],
  approved: ['exported', 'needs_review', 'stale', 'cancelled'],
  exported: ['exported', 'needs_review', 'stale'],
  partial: ['cancelled'],
  blocked: [],
  failed: [],
  cancelled: [],
  stale: [],
};

/** Transitions that only a human operator command may perform. */
const OPERATOR_ONLY: ReadonlyArray<[AssessmentState | '*', AssessmentState, string]> = [
  ['needs_review', 'approved', 'approve'],
  ['identity_ambiguous', 'resolving_identity', 'identity-resolve'],
  ['identity_ambiguous', 'blocked', 'identity-reject'],
  ['awaiting_scope', 'resolving_identity', 'confirm-scope'],
  ['awaiting_scope', 'blocked', 'identity-reject'],
  ['*', 'cancelled', 'cancel'],
  ['approved', 'exported', 'export'],
  ['exported', 'exported', 'export'],
];

export function canTransition(from: AssessmentState, to: AssessmentState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: AssessmentState, to: AssessmentState, actor: Actor): void {
  if (!canTransition(from, to)) {
    throw new GiError('INVALID_TRANSITION', `Transition ${from} → ${to} is not allowed.`);
  }
  for (const [f, t, command] of OPERATOR_ONLY) {
    if ((f === '*' || f === from) && t === to) {
      if (actor.kind !== 'operator' || actor.command !== command) {
        throw new GiError(
          'UNAUTHORIZED_TRANSITION',
          `Transition ${from} → ${to} requires the operator command "${command}".`,
        );
      }
    }
  }
}

export const REVIEWABLE_STATES: ReadonlySet<AssessmentState> = new Set(['needs_review', 'approved', 'exported']);
