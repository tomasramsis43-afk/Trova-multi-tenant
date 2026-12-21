import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import type { AuthedRequest } from '../auth/auth.types.js';
import { SessionGuard } from '../auth/session.guard.js';
import { MODULES, MODULE_KEYS } from '../billing/modules.js';
import { planView, type PlanView } from '../billing/subscription.controller.js';
import { deletionDueAt, effectiveStatus } from '../billing/subscription-status.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotifyService } from '../notifications/notify.service.js';
import { PlatformGuard } from './platform.guard.js';

const DAY = 24 * 60 * 60 * 1000;

const SUBSCRIPTION_NOTICES = {
  activate: { titleAr: 'تم تفعيل اشتراكك', titleEn: 'Your subscription is active' },
  extend_trial: { titleAr: 'تم تمديد الفترة التجريبية', titleEn: 'Your trial was extended' },
  suspend: {
    titleAr: 'تم إيقاف اشتراكك',
    titleEn: 'Your subscription is suspended',
    bodyAr: 'بياناتك متاحة للعرض والتصدير. تواصل معنا لإعادة التفعيل.',
    bodyEn: 'You can still view and export your data. Contact us to reactivate.',
  },
  cancel: {
    titleAr: 'تم إلغاء اشتراكك',
    titleEn: 'Your subscription was cancelled',
    bodyAr: 'بياناتك متاحة للعرض والتصدير لمدة 90 يومًا.',
    bodyEn: 'You can view and export your data for 90 days.',
  },
} as const;
const money = z.string().regex(/^\d{1,10}(\.\d{1,2})?$/);
const moduleList = z
  .array(z.string().refine((k) => MODULE_KEYS.has(k), 'Unknown module'))
  .max(MODULES.length);

const PlanBody = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
  nameAr: z.string().trim().min(1).max(80),
  nameEn: z.string().trim().min(1).max(80),
  countryCode: z.enum(['SA', 'EG']),
  currency: z.enum(['SAR', 'EGP', 'USD']),
  basePrice: money,
  perUserPrice: money,
  includedUsers: z.number().int().min(1).max(10_000),
  maxUsers: z.number().int().min(1).max(10_000).nullable(),
  modules: moduleList,
  billingInterval: z.enum(['month', 'year']),
  isActive: z.boolean().default(true),
});
const PlanPatch = PlanBody.omit({ key: true, countryCode: true }).partial();

const ListQuery = z.strictObject({
  search: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const reason = z.string().trim().min(3).max(500);
const SubAction = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('activate'),
    planId: z.string().uuid(),
    periodEnd: z.coerce.date(),
    reason,
    paymentRef: z.string().trim().min(1).max(200),
  }),
  z.strictObject({
    action: z.literal('extend_trial'),
    days: z.number().int().min(1).max(60),
    reason,
  }),
  z.strictObject({ action: z.literal('suspend'), reason }),
  z.strictObject({ action: z.literal('cancel'), reason }),
]);

export interface CompanyRow {
  id: string;
  legalName: string;
  countryCode: string;
  createdAt: Date;
  status: string;
  planKey: string | null;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  activeUsers: number;
}

export interface CompanyDetail {
  id: string;
  legalName: string;
  tradeName: string | null;
  countryCode: string;
  vatNumber: string | null;
  crNumber: string | null;
  sector: string | null;
  createdAt: Date;
  ownerEmails: string[];
  activeUsers: number;
  modules: string[];
  subscription: {
    status: string;
    storedStatus: string;
    plan: { id: string; key: string } | null;
    trialEndsAt: Date | null;
    currentPeriodEnd: Date | null;
    userLimit: number | null;
    deletionDueAt: Date | null;
  } | null;
  history: {
    action: string;
    fromStatus: string | null;
    toStatus: string;
    periodEnd: Date | null;
    reason: string;
    paymentRef: string | null;
    actorId: string;
    at: Date;
  }[];
}

@Controller('platform')
@UseGuards(SessionGuard, PlatformGuard)
export class PlatformController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: NotifyService,
  ) {}

  private run<T>(req: AuthedRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ userId: req.auth!.userId, platform: true }, fn);
  }

  // ---------- companies ----------

  @Get('companies')
  async companies(
    @Req() req: AuthedRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ): Promise<CompanyRow[]> {
    const rows = await this.run(req, (tx) =>
      tx.tenant.findMany({
        where: q.search
          ? {
              OR: [
                { legalName: { contains: q.search, mode: 'insensitive' } },
                { tradeName: { contains: q.search, mode: 'insensitive' } },
                { vatNumber: q.search },
                { crNumber: q.search },
              ],
            }
          : {},
        select: {
          id: true,
          legalName: true,
          countryCode: true,
          createdAt: true,
          subscription: {
            select: {
              status: true,
              trialEndsAt: true,
              currentPeriodEnd: true,
              suspendedAt: true,
              cancelledAt: true,
              plan: { select: { key: true } },
            },
          },
          _count: { select: { memberships: { where: { status: 'active' } } } },
        },
        orderBy: { createdAt: 'desc' },
        take: q.limit,
        skip: q.offset,
      }),
    );
    return rows.map((t) => ({
      id: t.id,
      legalName: t.legalName,
      countryCode: t.countryCode,
      createdAt: t.createdAt,
      status: t.subscription ? effectiveStatus(t.subscription) : 'suspended',
      planKey: t.subscription?.plan?.key ?? null,
      trialEndsAt: t.subscription?.trialEndsAt ?? null,
      currentPeriodEnd: t.subscription?.currentPeriodEnd ?? null,
      activeUsers: t._count.memberships,
    }));
  }

  @Get('companies/:id')
  async company(
    @Req() req: AuthedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<CompanyDetail> {
    return this.run(req, async (tx) => {
      const t = await tx.tenant.findUnique({
        where: { id },
        select: {
          id: true,
          legalName: true,
          tradeName: true,
          countryCode: true,
          vatNumber: true,
          crNumber: true,
          sector: true,
          createdAt: true,
          subscription: {
            select: {
              status: true,
              trialEndsAt: true,
              currentPeriodEnd: true,
              suspendedAt: true,
              cancelledAt: true,
              userLimit: true,
              plan: { select: { id: true, key: true } },
            },
          },
          modules: { select: { moduleKey: true } },
          subscriptionEvents: {
            select: {
              action: true,
              fromStatus: true,
              toStatus: true,
              periodEnd: true,
              reason: true,
              paymentRef: true,
              actorId: true,
              at: true,
            },
            orderBy: { at: 'desc' },
            take: 50,
          },
          _count: { select: { memberships: { where: { status: 'active' } } } },
        },
      });
      if (!t) throw new NotFoundException({ code: 'COMPANY_NOT_FOUND' });
      const owners = await tx.user.findMany({
        where: {
          memberships: {
            some: {
              tenantId: id,
              status: 'active',
              roles: { some: { scopeType: 'tenant', role: { key: 'owner' } } },
            },
          },
        },
        select: { email: true },
      });
      const sub = t.subscription;
      return {
        id: t.id,
        legalName: t.legalName,
        tradeName: t.tradeName,
        countryCode: t.countryCode,
        vatNumber: t.vatNumber,
        crNumber: t.crNumber,
        sector: t.sector,
        createdAt: t.createdAt,
        ownerEmails: owners.map((o) => o.email),
        activeUsers: t._count.memberships,
        modules: t.modules.map((m) => m.moduleKey).sort(),
        subscription: sub
          ? {
              status: effectiveStatus(sub),
              storedStatus: sub.status,
              plan: sub.plan,
              trialEndsAt: sub.trialEndsAt,
              currentPeriodEnd: sub.currentPeriodEnd,
              userLimit: sub.userLimit,
              deletionDueAt: deletionDueAt(sub),
            }
          : null,
        history: t.subscriptionEvents,
      };
    });
  }

  /** Manual activation until online payment exists (owner's decision). Every change is logged. */
  @Post('companies/:id/subscription')
  @HttpCode(200)
  async changeSubscription(
    @Req() req: AuthedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SubAction)) body: z.infer<typeof SubAction>,
  ): Promise<{ status: string }> {
    const actorId = req.auth!.userId;
    return this.run(req, async (tx) => {
      const sub = await tx.subscription.findUnique({
        where: { tenantId: id },
        select: { status: true, trialEndsAt: true },
      });
      if (!sub) throw new NotFoundException({ code: 'COMPANY_NOT_FOUND' });
      const now = new Date();
      let event: {
        toStatus: 'trialing' | 'active' | 'suspended' | 'cancelled';
        planId?: string;
        periodEnd?: Date;
        paymentRef?: string;
      };

      switch (body.action) {
        case 'activate': {
          if (body.periodEnd <= now) throw new BadRequestException({ code: 'PERIOD_END_IN_PAST' });
          const plan = await tx.plan.findUnique({
            where: { id: body.planId },
            select: { id: true, maxUsers: true, modules: true, isActive: true },
          });
          if (!plan || !plan.isActive) throw new BadRequestException({ code: 'PLAN_NOT_FOUND' });
          await tx.subscription.update({
            where: { tenantId: id },
            data: {
              status: 'active',
              planId: plan.id,
              currentPeriodEnd: body.periodEnd,
              userLimit: plan.maxUsers,
              suspendedAt: null,
              cancelledAt: null,
            },
            select: { id: true },
          });
          await tx.tenantModule.deleteMany({ where: { tenantId: id } });
          await tx.tenantModule.createMany({
            data: plan.modules.map((moduleKey) => ({ tenantId: id, moduleKey })),
          });
          await tx.tenant.update({
            where: { id },
            data: { status: 'active' },
            select: { id: true },
          });
          event = {
            toStatus: 'active',
            planId: plan.id,
            periodEnd: body.periodEnd,
            paymentRef: body.paymentRef,
          };
          break;
        }
        case 'extend_trial': {
          if (sub.status !== 'trialing' && sub.status !== 'suspended') {
            throw new ConflictException({ code: 'NOT_IN_TRIAL' });
          }
          const from = sub.trialEndsAt && sub.trialEndsAt > now ? sub.trialEndsAt : now;
          const trialEndsAt = new Date(from.getTime() + body.days * DAY);
          await tx.subscription.update({
            where: { tenantId: id },
            data: { status: 'trialing', trialEndsAt, suspendedAt: null },
            select: { id: true },
          });
          await tx.tenant.update({
            where: { id },
            data: { status: 'trialing' },
            select: { id: true },
          });
          event = { toStatus: 'trialing', periodEnd: trialEndsAt };
          break;
        }
        case 'suspend':
        case 'cancel': {
          const toStatus = body.action === 'suspend' ? 'suspended' : 'cancelled';
          await tx.subscription.update({
            where: { tenantId: id },
            data:
              toStatus === 'suspended'
                ? { status: toStatus, suspendedAt: now }
                : { status: toStatus, cancelledAt: now },
            select: { id: true },
          });
          await tx.tenant.update({
            where: { id },
            data: { status: 'suspended' },
            select: { id: true },
          });
          event = { toStatus };
          break;
        }
      }
      await tx.subscriptionEvent.create({
        data: {
          tenantId: id,
          action: body.action,
          fromStatus: sub.status,
          reason: body.reason,
          actorId,
          ...event,
        },
        select: { id: true },
      });
      const notice = SUBSCRIPTION_NOTICES[body.action];
      await this.notifier.notify(tx, id, await this.notifier.owners(tx, id), {
        kind: `subscription.${body.action}`,
        ...notice,
        link: '/settings/subscription',
        email: true,
      });
      return { status: event.toStatus };
    });
  }

  // ---------- plans ----------

  @Get('plans')
  async plans(@Req() req: AuthedRequest): Promise<(PlanView & { isActive: boolean })[]> {
    const rows = await this.run(req, (tx) =>
      tx.plan.findMany({ orderBy: [{ countryCode: 'asc' }, { key: 'asc' }] }),
    );
    return rows.map((p) => ({ ...planView(p), isActive: p.isActive }));
  }

  @Post('plans')
  @HttpCode(201)
  async createPlan(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(PlanBody)) body: z.infer<typeof PlanBody>,
  ): Promise<{ id: string }> {
    try {
      return await this.run(req, (tx) =>
        tx.plan.create({
          data: { ...body, modules: [...new Set(body.modules)] },
          select: { id: true },
        }),
      );
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002')
        throw new ConflictException({ code: 'PLAN_KEY_TAKEN' });
      throw err;
    }
  }

  /** Price changes apply to new activations; active companies keep theirs until renewal. */
  @Patch('plans/:id')
  async updatePlan(
    @Req() req: AuthedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PlanPatch)) body: z.infer<typeof PlanPatch>,
  ): Promise<{ id: string }> {
    return this.run(req, async (tx) => {
      const res = await tx.plan.updateMany({
        where: { id },
        data: { ...body, ...(body.modules ? { modules: [...new Set(body.modules)] } : {}) },
      });
      if (res.count === 0) throw new NotFoundException({ code: 'PLAN_NOT_FOUND' });
      return { id };
    });
  }
}
