import type { Prisma } from '@trova/db';
import { GRACE_DAYS, RETENTION_DAYS } from './modules.js';

export type StoredStatus = 'trialing' | 'active' | 'past_due' | 'suspended' | 'cancelled';
export type EffectiveStatus = StoredStatus;

export interface SubscriptionState {
  status: StoredStatus;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  suspendedAt: Date | null;
  cancelledAt: Date | null;
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * Where the subscription stands right now (docs/SUBSCRIPTIONS.md section 1).
 * Trial end and the grace period are read from dates, so no job is needed
 * for a company to stop being writable on time.
 */
export function effectiveStatus(s: SubscriptionState, now = new Date()): EffectiveStatus {
  switch (s.status) {
    case 'cancelled':
    case 'suspended':
      return s.status;
    case 'trialing':
      return s.trialEndsAt && s.trialEndsAt > now ? 'trialing' : 'suspended';
    case 'active':
    case 'past_due': {
      if (!s.currentPeriodEnd) return 'suspended';
      if (s.currentPeriodEnd > now) return 'active';
      return now.getTime() < s.currentPeriodEnd.getTime() + GRACE_DAYS * DAY
        ? 'past_due'
        : 'suspended';
    }
  }
}

/** Data can be changed. Otherwise: view, export, and manage the subscription only. */
export function isWritable(status: EffectiveStatus): boolean {
  return status === 'trialing' || status === 'active' || status === 'past_due';
}

/** When the company stopped being writable, if it has. */
export function inactiveSince(s: SubscriptionState, now = new Date()): Date | null {
  const eff = effectiveStatus(s, now);
  if (isWritable(eff)) return null;
  if (s.status === 'cancelled') return s.cancelledAt ?? s.suspendedAt;
  if (s.status === 'suspended') return s.suspendedAt;
  if (s.status === 'trialing') return s.trialEndsAt;
  return s.currentPeriodEnd ? new Date(s.currentPeriodEnd.getTime() + GRACE_DAYS * DAY) : null;
}

/** The day the company's data is due for deletion, if it is inactive. */
export function deletionDueAt(s: SubscriptionState, now = new Date()): Date | null {
  const since = inactiveSince(s, now);
  return since ? new Date(since.getTime() + RETENTION_DAYS * DAY) : null;
}

/** Days before deletion when a company shows up in the owner panel's deletion list. */
export const DELETION_SOON_DAYS = 30;

/**
 * The same rules as effectiveStatus and deletionDueAt, as a database filter. Change them
 * together: the owner panel tests in test/billing.e2e.test.ts compare the two.
 */
export function companiesWhere(
  filter: EffectiveStatus | 'deletion_soon',
  now = new Date(),
): Prisma.TenantWhereInput {
  const graceStart = new Date(now.getTime() - GRACE_DAYS * DAY);
  const paid = { status: { in: ['active', 'past_due'] as StoredStatus[] } };
  switch (filter) {
    case 'cancelled':
      return { subscription: { status: 'cancelled' } };
    case 'trialing':
      return { subscription: { status: 'trialing', trialEndsAt: { gt: now } } };
    case 'active':
      return { subscription: { ...paid, currentPeriodEnd: { gt: now } } };
    case 'past_due':
      return { subscription: { ...paid, currentPeriodEnd: { gt: graceStart, lte: now } } };
    case 'suspended':
      return {
        OR: [
          { subscription: { is: null } },
          { subscription: { status: 'suspended' } },
          { subscription: { status: 'trialing', trialEndsAt: null } },
          { subscription: { status: 'trialing', trialEndsAt: { lte: now } } },
          { subscription: { ...paid, currentPeriodEnd: null } },
          { subscription: { ...paid, currentPeriodEnd: { lte: graceStart } } },
        ],
      };
    case 'deletion_soon': {
      const since = new Date(now.getTime() - (RETENTION_DAYS - DELETION_SOON_DAYS) * DAY);
      return {
        OR: [
          { subscription: { status: 'cancelled', cancelledAt: { lte: since } } },
          { subscription: { status: 'cancelled', cancelledAt: null, suspendedAt: { lte: since } } },
          { subscription: { status: 'suspended', suspendedAt: { lte: since } } },
          { subscription: { status: 'trialing', trialEndsAt: { lte: since } } },
          {
            subscription: {
              ...paid,
              currentPeriodEnd: { lte: new Date(since.getTime() - GRACE_DAYS * DAY) },
            },
          },
        ],
      };
    }
  }
}
