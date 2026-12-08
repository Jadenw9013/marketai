import type { CheckResult, ObservationState } from '../domain/schemas.js';

export const DETERMINATE_STATES: ReadonlySet<ObservationState> = new Set([
  'observed_present',
  'not_observed_within_scope',
  'not_applicable',
]);

export const UNKNOWN_EVIDENCE_STATES: ReadonlySet<ObservationState> = new Set([
  'blocked_by_target',
  'blocked_by_policy',
  'unavailable',
  'untested',
]);

export interface CheckDef {
  id: string;
  criticality: 'critical' | 'supporting';
  testableByExtraction: boolean;
}

export interface DerivableObservation {
  id: string;
  checkId: string;
  kind: 'single_subject' | 'comparison';
  subjectIds: string[];
  state: ObservationState;
}

/**
 * A check's result is derived only from accepted (non-rejected) observations.
 * A check nobody addressed stays `unknown` (or `untested` when extraction cannot
 * perform it); removing a check from scope is not possible after the manifest
 * is frozen, so blocked checks cannot silently improve coverage.
 */
export function deriveCheckResult(
  check: CheckDef,
  observations: DerivableObservation[],
  targetId: string,
): { result: CheckResult; observationIds: string[] } {
  const relevant = observations.filter((o) => {
    if (o.checkId !== check.id) return false;
    if (check.id === 'comparator_context') return true;
    return o.kind === 'single_subject' && o.subjectIds[0] === targetId;
  });
  const ids = relevant.map((o) => o.id);
  if (relevant.length === 0) return { result: check.testableByExtraction ? 'unknown' : 'untested', observationIds: ids };
  const states = relevant.map((o) => o.state);
  if (states.includes('conflicting')) return { result: 'conflicting', observationIds: ids };
  if (states.includes('observed_present')) return { result: 'observed_present', observationIds: ids };
  const determinate = states.find((s) => DETERMINATE_STATES.has(s));
  if (determinate) return { result: determinate, observationIds: ids };
  return { result: states[0]!, observationIds: ids };
}

export function isDeterminate(result: CheckResult): boolean {
  return result !== 'unknown' && DETERMINATE_STATES.has(result);
}
