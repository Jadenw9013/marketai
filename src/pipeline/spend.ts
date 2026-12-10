import { GiError } from '../domain/errors.js';
import type { Store } from '../storage/store.js';

export interface SpendReservation {
  id: string | null;
  key: string;
  usd: number;
}

export interface SpendCaps {
  perRunUsd: number;
  monthlyUsd: number;
}

/**
 * Persistent spend guard. Before any paid provider or model call, the
 * worst-case cost is reserved in gi.usage_ledger while holding the workspace
 * row lock, so concurrent runs (several workers, several tabs) cannot together
 * exceed the per-run or monthly cap. After the call the reservation is settled
 * with the observed cost (or released if nothing was dispatched).
 *
 * Fixture runs never touch the ledger: they cost nothing and make no calls.
 */
export class SpendGuard {
  constructor(
    private readonly store: Store,
    private readonly workspaceId: string,
    private readonly assessmentId: string,
    private readonly caps: SpendCaps,
    private readonly priceVersion: string,
    private readonly now: () => Date,
    private readonly enabled: boolean,
  ) {}

  private monthStart(): string {
    const d = this.now();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
  }

  async reserve(provider: string, operation: string, key: string, worstCaseUsd: number): Promise<SpendReservation> {
    if (!Number.isFinite(worstCaseUsd) || worstCaseUsd < 0) {
      throw new GiError('PRICE_UNKNOWN', `No reviewed price for ${provider} ${operation}; refusing to dispatch.`);
    }
    if (!this.enabled) return { id: null, key, usd: 0 };
    return this.store.transaction(async () => {
      await this.store.lockWorkspace(this.workspaceId);
      const existing = await this.store.getReservationByKey(key);
      if (existing) throw new GiError('DUPLICATE_RESERVATION', `A call with this idempotency key was already reserved (${existing.status}); not dispatched again.`);
      const run = await this.store.ledgerTotals(this.workspaceId, this.assessmentId);
      const runSpent = run.reserved + run.settled;
      if (runSpent + worstCaseUsd > this.caps.perRunUsd + 1e-9) {
        throw new GiError('BUDGET_EXCEEDED', `Reserving $${worstCaseUsd.toFixed(4)} would exceed this run's budget of $${this.caps.perRunUsd.toFixed(2)} (already $${runSpent.toFixed(4)}).`);
      }
      const month = await this.monthTotals();
      if (month + worstCaseUsd > this.caps.monthlyUsd + 1e-9) {
        throw new GiError('BUDGET_EXCEEDED', `Reserving $${worstCaseUsd.toFixed(4)} would exceed the workspace monthly budget of $${this.caps.monthlyUsd.toFixed(2)} (already $${month.toFixed(4)}).`);
      }
      const id = await this.store.insertReservation({
        workspaceId: this.workspaceId,
        assessmentId: this.assessmentId,
        provider,
        operation,
        idempotencyKey: key,
        reservedUsd: worstCaseUsd,
        priceVersion: this.priceVersion,
      });
      return { id, key, usd: worstCaseUsd };
    });
  }

  /**
   * Reserve under a key that may already have been used by an interrupted
   * attempt (worker killed mid-call). The earlier reservation is settled at its
   * worst case (the provider may have billed it) and a numbered key is used, at
   * most `maxRetries` times.
   */
  async reserveRetrying(provider: string, operation: string, key: string, worstCaseUsd: number, maxRetries = 2): Promise<SpendReservation> {
    for (let n = 0; n <= maxRetries; n++) {
      const k = n === 0 ? key : `${key}|retry${n}`;
      const prior = await this.store.getReservationByKey(k);
      if (!prior) return this.reserve(provider, operation, k, worstCaseUsd);
      if (prior.status === 'reserved') await this.store.settleReservation(prior.id, Number(prior.reserved_usd), { assumed: 'worst_case_after_interruption' });
    }
    throw new GiError('RETRY_LIMIT', `${provider} ${operation} was interrupted ${maxRetries + 1} times; not dispatched again.`);
  }

  private async monthTotals(): Promise<number> {
    const rows = await this.store.db.query<{ usd: number }>(
      `SELECT COALESCE(SUM(CASE WHEN status = 'settled' THEN actual_usd ELSE reserved_usd END), 0)::float8 AS usd
       FROM gi.usage_ledger WHERE workspace_id = $1 AND status <> 'released' AND created_at >= $2`,
      [this.workspaceId, this.monthStart()],
    );
    return Number(rows[0]?.usd ?? 0);
  }

  async settle(r: SpendReservation, actualUsd: number, units: Record<string, unknown>): Promise<void> {
    if (!r.id) return;
    // Observed cost above the reservation is recorded as observed (never hidden), and flagged.
    const flagged = actualUsd > r.usd + 1e-9 ? { ...units, exceededReservation: true } : units;
    await this.store.settleReservation(r.id, actualUsd, flagged);
  }

  async release(r: SpendReservation, reason: string): Promise<void> {
    if (!r.id) return;
    await this.store.releaseReservation(r.id, reason);
  }
}

export async function spendSummary(store: Store, workspaceId: string, now: Date): Promise<{ monthUsd: number; openReservationsUsd: number; monthStart: string }> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const rows = await store.db.query<{ settled: number; reserved: number }>(
    `SELECT COALESCE(SUM(CASE WHEN status = 'settled' THEN actual_usd ELSE 0 END), 0)::float8 AS settled,
            COALESCE(SUM(CASE WHEN status = 'reserved' THEN reserved_usd ELSE 0 END), 0)::float8 AS reserved
     FROM gi.usage_ledger WHERE workspace_id = $1 AND created_at >= $2`,
    [workspaceId, monthStart],
  );
  return { monthUsd: Number(rows[0]?.settled ?? 0), openReservationsUsd: Number(rows[0]?.reserved ?? 0), monthStart };
}
