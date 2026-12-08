import { GiError } from '../domain/errors.js';

export interface Reservation {
  key: string;
  usd: number;
  settled: boolean;
}

/**
 * Reserve worst-case cost before dispatch so concurrent work cannot exceed the
 * run budget. Fixture sources cost 0; live prices are unreviewed and unset in M1.
 */
export class BudgetLedger {
  private reserved = 0;
  private spent = 0;
  private readonly reservations = new Map<string, Reservation>();

  constructor(public readonly limitUsd: number) {}

  reserve(key: string, worstCaseUsd: number): Reservation {
    if (!Number.isFinite(worstCaseUsd) || worstCaseUsd < 0) {
      throw new GiError('PRICE_UNKNOWN', `No reviewed price for ${key}; refusing to dispatch.`);
    }
    if (this.reservations.has(key)) throw new GiError('DUPLICATE_RESERVATION', `Already reserved: ${key}`);
    if (this.reserved + this.spent + worstCaseUsd > this.limitUsd + 1e-9) {
      throw new GiError(
        'BUDGET_EXCEEDED',
        `Reserving $${worstCaseUsd.toFixed(4)} for ${key} would exceed the run budget of $${this.limitUsd.toFixed(2)}.`,
      );
    }
    const r: Reservation = { key, usd: worstCaseUsd, settled: false };
    this.reservations.set(key, r);
    this.reserved += worstCaseUsd;
    return r;
  }

  /** Record actual (or estimated) usage; it may not exceed the reservation silently. */
  settle(r: Reservation, actualUsd: number): void {
    if (r.settled) return;
    r.settled = true;
    this.reserved -= r.usd;
    this.spent += Math.max(actualUsd, 0);
  }

  get reservedUsd(): number {
    return this.reserved;
  }
  get spentUsd(): number {
    return this.spent;
  }
}
