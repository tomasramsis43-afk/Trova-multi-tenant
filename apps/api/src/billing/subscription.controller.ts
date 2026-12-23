import {
  Body,
  ConflictException,
  Controller,
  Get,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { MODULES, MODULE_KEYS } from './modules.js';
import { deletionDueAt, effectiveStatus } from './subscription-status.js';

const ModulesBody = z.strictObject({
  modules: z
    .array(z.string().refine((k) => MODULE_KEYS.has(k), 'Unknown module'))
    .max(MODULES.length),
});

const PlansQuery = z.strictObject({ country: z.enum(['SA', 'EG']).optional() });

export interface PlanView {
  id: string;
  key: string;
  nameAr: string;
  nameEn: string;
  countryCode: string;
  currency: string;
  basePrice: string;
  perUserPrice: string;
  includedUsers: number;
  maxUsers: number | null;
  modules: string[];
  billingInterval: string;
}

const PLAN_SELECT = {
  id: true,
  key: true,
  nameAr: true,
  nameEn: true,
  countryCode: true,
  currency: true,
  basePrice: true,
  perUserPrice: true,
  includedUsers: true,
  maxUsers: true,
  modules: true,
  billingInterval: true,
} as const;

export function planView(p: {
  id: string;
  key: string;
  nameAr: string;
  nameEn: string;
  countryCode: string;
  currency: string;
  basePrice: { toFixed(n: number): string };
  perUserPrice: { toFixed(n: number): string };
  includedUsers: number;
  maxUsers: number | null;
  modules: string[];
  billingInterval: string;
}): PlanView {
  return { ...p, basePrice: p.basePrice.toFixed(2), perUserPrice: p.perUserPrice.toFixed(2) };
}

/** Public price list, for the sign-up page and the Trova website. */
@Controller('plans')
export class PlansController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Query(new ZodPipe(PlansQuery)) q: z.infer<typeof PlansQuery>): Promise<PlanView[]> {
    const rows = await this.prisma.forContext({}, (tx) =>
      tx.plan.findMany({
        where: { isActive: true, ...(q.country ? { countryCode: q.country } : {}) },
        select: PLAN_SELECT,
        orderBy: [{ countryCode: 'asc' }, { basePrice: 'asc' }],
      }),
    );
    return rows.map(planView);
  }
}

export interface SubscriptionView {
  status: string;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  deletionDueAt: Date | null;
  plan: PlanView | null;
  userLimit: number | null;
  activeUsers: number;
  modules: string[];
  history: { action: string; toStatus: string; periodEnd: Date | null; at: Date }[];
}

@Controller('subscription')
@UseGuards(SessionGuard, PermissionGuard)
export class SubscriptionController {
  constructor(private readonly prisma: PrismaService) {}

  /** The company's own subscription. Readable even when suspended. */
  @Get()
  @RequirePermission('company.settings.view')
  async get(@Req() req: AuthzRequest): Promise<SubscriptionView> {
    const tenantId = req.auth!.tenantId!;
    return this.prisma.forContext({ tenantId, userId: req.auth!.userId }, async (tx) => {
      const sub = await tx.subscription.findUniqueOrThrow({
        where: { tenantId },
        select: {
          status: true,
          trialEndsAt: true,
          currentPeriodEnd: true,
          suspendedAt: true,
          cancelledAt: true,
          userLimit: true,
          plan: { select: PLAN_SELECT },
        },
      });
      const [activeUsers, modules, history] = await Promise.all([
        tx.membership.count({ where: { status: 'active', expiresAt: null } }),
        tx.tenantModule.findMany({ select: { moduleKey: true }, orderBy: { moduleKey: 'asc' } }),
        tx.subscriptionEvent.findMany({
          select: { action: true, toStatus: true, periodEnd: true, at: true },
          orderBy: { at: 'desc' },
          take: 20,
        }),
      ]);
      return {
        status: effectiveStatus(sub),
        trialEndsAt: sub.trialEndsAt,
        currentPeriodEnd: sub.currentPeriodEnd,
        deletionDueAt: deletionDueAt(sub),
        plan: sub.plan ? planView(sub.plan) : null,
        userLimit: sub.userLimit,
        activeUsers,
        modules: modules.map((m) => m.moduleKey),
        history,
      };
    });
  }

  /** During the trial the company picks which modules to try. After that the plan decides. */
  @Put('modules')
  @RequirePermission('company.settings.manage')
  async setModules(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ModulesBody)) body: z.infer<typeof ModulesBody>,
  ): Promise<{ modules: string[] }> {
    if (req.access!.status !== 'trialing') throw new ConflictException({ code: 'MODULES_LOCKED' });
    const tenantId = req.auth!.tenantId!;
    const modules = [...new Set(body.modules)].sort();
    await this.prisma.forContext({ tenantId, userId: req.auth!.userId }, async (tx) => {
      await tx.tenantModule.deleteMany({});
      await tx.tenantModule.createMany({
        data: modules.map((moduleKey) => ({ tenantId, moduleKey })),
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          actorId: req.auth!.userId,
          actorType: 'user',
          action: 'subscription.modules.set',
          entity: 'tenant',
          entityId: tenantId,
          after: { modules },
        },
        select: { id: true },
      });
    });
    return { modules };
  }
}
