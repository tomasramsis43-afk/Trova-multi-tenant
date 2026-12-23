import { describe, expect, it } from 'vitest';
import {
  deletionDueAt,
  effectiveStatus,
  isWritable,
  type SubscriptionState,
} from '../src/billing/subscription-status.js';

const NOW = new Date('2027-03-10T12:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const base: SubscriptionState = {
  status: 'trialing',
  trialEndsAt: null,
  currentPeriodEnd: null,
  suspendedAt: null,
  cancelledAt: null,
};

describe('effective subscription status', () => {
  it('a trial is writable until it ends, then suspended', () => {
    expect(effectiveStatus({ ...base, trialEndsAt: day(1) }, NOW)).toBe('trialing');
    expect(effectiveStatus({ ...base, trialEndsAt: day(-1) }, NOW)).toBe('suspended');
    expect(isWritable(effectiveStatus({ ...base, trialEndsAt: day(-1) }, NOW))).toBe(false);
  });

  it('a paid period gets 7 days of grace, then is suspended', () => {
    const paid = { ...base, status: 'active' as const };
    expect(effectiveStatus({ ...paid, currentPeriodEnd: day(5) }, NOW)).toBe('active');
    expect(effectiveStatus({ ...paid, currentPeriodEnd: day(-3) }, NOW)).toBe('past_due');
    expect(isWritable('past_due')).toBe(true);
    expect(effectiveStatus({ ...paid, currentPeriodEnd: day(-8) }, NOW)).toBe('suspended');
    expect(effectiveStatus({ ...paid, currentPeriodEnd: null }, NOW)).toBe('suspended');
  });

  it('manual suspension and cancellation win over dates', () => {
    expect(effectiveStatus({ ...base, status: 'suspended', trialEndsAt: day(10) }, NOW)).toBe(
      'suspended',
    );
    expect(effectiveStatus({ ...base, status: 'cancelled', currentPeriodEnd: day(10) }, NOW)).toBe(
      'cancelled',
    );
  });

  it('deletion is due 90 days after the company stopped being writable', () => {
    expect(deletionDueAt({ ...base, trialEndsAt: day(3) }, NOW)).toBeNull();
    expect(deletionDueAt({ ...base, trialEndsAt: day(-10) }, NOW)).toEqual(day(80));
    expect(deletionDueAt({ ...base, status: 'active', currentPeriodEnd: day(-20) }, NOW)).toEqual(
      day(-13 + 90),
    );
    expect(deletionDueAt({ ...base, status: 'suspended', suspendedAt: day(-1) }, NOW)).toEqual(
      day(89),
    );
  });
});
