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
