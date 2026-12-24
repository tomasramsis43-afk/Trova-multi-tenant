import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard.js';
import type { AuthedRequest } from '../auth/auth.types.js';
import {
  effectiveStatus,
  isWritable,
  type EffectiveStatus,
} from '../billing/subscription-status.js';
import { PrismaService } from '../database/prisma.service.js';
import { eInvoicingState } from '../e-invoicing/queue.js';
import { AuthzService } from './authz.service.js';
import { ownerMfaDueAt } from './owner-mfa.js';

export interface AccessView {
  companyId: string;
  company: {
    legalName: string;
    tradeName: string | null;
    countryCode: string;
    baseCurrency: string;
    /** A line of business the web knows, or free text typed before there was a list. */
    sector: string | null;
  };
  isOwner: boolean;
  /** A Trova support visit: read only. */
  support: boolean;
  /** The owner must turn on MFA before any company screen works (docs/SECURITY.md). */
  mfaSetupRequired: boolean;
  /** An owner without MFA still in the grace: when it becomes required. */
  mfaDueAt: string | null;
  /** Company-wide permissions, plus any permission held for at least one branch. */
  permissions: string[];
  /** Those of them held for branches only: what has no branch can at most be read. */
  branchOnly: string[];
  modules: string[];
  subscription: { status: EffectiveStatus; writable: boolean; trialEndsAt: Date | null };
  /** Saudi and Egyptian companies: whether invoices go to the tax authority, or only to its test side. */
  eInvoicing: 'on' | 'test' | 'off' | null;
}

/**
 * What the signed-in user can see and do in the active company. The web app
 * uses it to build its menus only: the server still checks every call.
 */
@Controller('me')
@UseGuards(SessionGuard)
export class AccessController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
  ) {}

  @Get('access')
  async access(@Req() req: AuthedRequest): Promise<{ access: AccessView | null }> {
    const { tenantId, userId } = req.auth!;
    if (!tenantId) return { access: null };
    return this.prisma.forContext({ tenantId, userId }, async (tx) => {
      const grants = await this.authz.grants(tx, tenantId, userId);
      if (!grants) return { access: null };
      // One query at a time: a transaction runs on a single connection.
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: {
          legalName: true,
          tradeName: true,
          countryCode: true,
          baseCurrency: true,
          sector: true,
        },
      });
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { mfaEnabledAt: true },
      });
      const sub = await tx.subscription.findUnique({
        where: { tenantId },
        select: {
          status: true,
          trialEndsAt: true,
          currentPeriodEnd: true,
          suspendedAt: true,
          cancelledAt: true,
        },
      });
      const modules = await tx.tenantModule.findMany({
        select: { moduleKey: true },
        orderBy: { moduleKey: 'asc' },
      });
      const status = sub ? effectiveStatus(sub) : 'suspended';
      const noMfa = grants.isOwner && !user.mfaEnabledAt;
      const mfaDueAt = noMfa ? await ownerMfaDueAt(tx, tenantId, userId) : null;
      const permissions = new Set(grants.tenantWide);
      for (const k of grants.byBranch.keys()) permissions.add(k);
      return {
        access: {
          companyId: tenantId,
          company: tenant,
          isOwner: grants.isOwner,
          support: Boolean(grants.support),
          mfaSetupRequired: noMfa && !mfaDueAt,
          mfaDueAt: mfaDueAt?.toISOString() ?? null,
          permissions: [...permissions].sort(),
          branchOnly: [...grants.byBranch.keys()].filter((k) => !grants.tenantWide.has(k)).sort(),
          modules: modules.map((m) => m.moduleKey),
          subscription: {
            status,
            writable: isWritable(status),
            trialEndsAt: sub?.trialEndsAt ?? null,
          },
          eInvoicing: await eInvoicingState(tx, tenantId, tenant.countryCode),
        },
      };
    });
  }
}
