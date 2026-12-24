import { ForbiddenException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import type { AuthzRequest } from './permission.guard.js';

/** How long the owner of a new company works before two-step sign-in is asked for. */
export const MFA_GRACE_DAYS = 3;

/**
 * For an owner without MFA: the moment the grace runs out, or null when setup is required now.
 * It is over after `MFA_GRACE_DAYS`, or as soon as anybody else is in the company or invited.
 */
export async function ownerMfaDueAt(
  tx: TenantTx,
  tenantId: string,
  userId: string,
): Promise<Date | null> {
  const { createdAt } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { createdAt: true },
  });
  const due = new Date(createdAt.getTime() + MFA_GRACE_DAYS * 24 * 60 * 60 * 1000);
  if (due <= new Date()) return null;
  if (await tx.membership.count({ where: { tenantId, userId: { not: userId } } })) return null;
  const invited = await tx.invitation.count({
    where: { tenantId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
  });
  return invited ? null : due;
}

/**
 * For what lets somebody else into the company or takes its data out: an owner needs MFA on
 * already, grace or not. Others are not asked: their company's owner has passed the grace.
 */
export async function requireOwnerMfa(tx: TenantTx, req: AuthzRequest): Promise<void> {
  if (!req.grants!.isOwner) return;
  const user = await tx.user.findUnique({
    where: { id: req.auth!.userId },
    select: { mfaEnabledAt: true },
  });
  if (!user?.mfaEnabledAt) throw new ForbiddenException({ code: 'MFA_SETUP_REQUIRED' });
}
