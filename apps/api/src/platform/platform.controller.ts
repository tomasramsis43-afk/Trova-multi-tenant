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
import { companiesWhere, deletionDueAt, effectiveStatus } from '../billing/subscription-status.js';
import { paymentRow, type PaymentRow } from '../payments/payments.service.js';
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
  discount: {
    titleAr: 'تغيّر الخصم الخاص باشتراكك',
    titleEn: 'Your subscription discount changed',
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
const COMPANY_FILTERS = [
  'trialing',
  'active',
  'past_due',
  'suspended',
  'cancelled',
  'deletion_soon',
] as const;
// isActive again without its default: a default survives partial(), so changing only the
// price of a draft would publish it.
const PlanPatch = PlanBody.omit({ key: true, countryCode: true })
  .extend({ isActive: z.boolean() })
  .partial();

const ListQuery = z.strictObject({
  search: z.string().trim().max(100).optional(),
  filter: z.enum(COMPANY_FILTERS).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const EventsQuery = ListQuery.omit({ search: true, filter: true });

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
  z.strictObject({
    action: z.literal('discount'),
    percent: z.string().regex(/^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/),
    reason,
  }),
]);

export interface CompanyRow {
  id: string;
  legalName: string;
  countryCode: string;
  createdAt: Date;
  status: string;
  planKey: string | null;
  planNameAr: string | null;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  deletionDueAt: Date | null;
  activeUsers: number;
}

export type PlatformOverview = Record<(typeof COMPANY_FILTERS)[number] | 'total', number> & {
  openTickets: number;
  users: number;
};

interface HistoryRow {
  action: string;
  fromStatus: string | null;
  toStatus: string;
  periodEnd: Date | null;
  reason: string;
  paymentRef: string | null;
  actorId: string;
  actorEmail: string | null;
  at: Date;
}

export type PlatformEventRow = HistoryRow & { id: string; companyId: string; companyName: string };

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
    plan: { id: string; key: string; nameAr: string } | null;
    trialEndsAt: Date | null;
    currentPeriodEnd: Date | null;
    userLimit: number | null;
    discountPercent: string;
    deletionDueAt: Date | null;
  } | null;
  history: HistoryRow[];
  payments: PaymentRow[];
}

const EVENT_SELECT = {
  action: true,
  fromStatus: true,
  toStatus: true,
  periodEnd: true,
  reason: true,
  paymentRef: true,
  actorId: true,
  at: true,
} as const;

/** Adds who did it. The actor has no foreign key, so a missing account reads as null. */
async function withActors<T extends { actorId: string }>(
  tx: TenantTx,
  rows: T[],
): Promise<(T & { actorEmail: string | null })[]> {
  const users = await tx.user.findMany({
    where: { id: { in: [...new Set(rows.map((r) => r.actorId))] } },
    select: { id: true, email: true },
  });
  const email = new Map(users.map((u) => [u.id, u.email]));
  return rows.map((r) => ({ ...r, actorEmail: email.get(r.actorId) ?? null }));
}

const checkUserLimits = (includedUsers: number, maxUsers: number | null): void => {
  if (maxUsers !== null && maxUsers < includedUsers)
    throw new BadRequestException({ code: 'PLAN_LIMITS_INVALID' });
};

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

  @Get('overview')
  overview(@Req() req: AuthedRequest): Promise<PlatformOverview> {
    const now = new Date();
    return this.run(req, async (tx) => {
      const out = {
        total: await tx.tenant.count(),
        openTickets: await tx.supportTicket.count({ where: { status: 'open' } }),
        users: await tx.user.count(),
      } as PlatformOverview;
      for (const f of COMPANY_FILTERS)
        out[f] = await tx.tenant.count({ where: companiesWhere(f, now) });
      return out;
    });
  }

  /** The background queue by name: counts only, never what a job holds. */
  @Get('health')
  health(@Req() req: AuthedRequest) {
    return this.run(req, async (tx) => {
      const rows = await tx.$queryRaw<
        { queue: string; dead: bigint; waiting: bigint; late: bigint; oldest_late: Date | null }[]
      >`SELECT * FROM platform_job_health()`;
      return rows.map((r) => ({
        queue: r.queue,
        dead: Number(r.dead),
        waiting: Number(r.waiting),
        late: Number(r.late),
        oldestLate: r.oldest_late,
      }));
    });
  }

  /** Every subscription change staff made, newest first. */
  @Get('events')
  events(
    @Req() req: AuthedRequest,
    @Query(new ZodPipe(EventsQuery)) q: z.infer<typeof EventsQuery>,
  ): Promise<PlatformEventRow[]> {
    return this.run(req, async (tx) => {
      const rows = await tx.subscriptionEvent.findMany({
        select: {
          ...EVENT_SELECT,
          id: true,
          tenantId: true,
          tenant: { select: { legalName: true } },
        },
        orderBy: [{ at: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      });
      return (await withActors(tx, rows)).map(({ tenantId, tenant, ...e }) => ({
        ...e,
        companyId: tenantId,
        companyName: tenant.legalName,
      }));
    });
  }

  // ---------- companies ----------

  @Get('companies')
  async companies(
    @Req() req: AuthedRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ): Promise<CompanyRow[]> {
    const rows = await this.run(req, (tx) =>
      tx.tenant.findMany({
        where: {
          AND: [
            q.filter ? companiesWhere(q.filter) : {},
            q.search
              ? {
                  OR: [
                    { legalName: { contains: q.search, mode: 'insensitive' } },
                    { tradeName: { contains: q.search, mode: 'insensitive' } },
                    { vatNumber: q.search },
                    { crNumber: q.search },
                  ],
                }
              : {},
          ],
        },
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
              plan: { select: { key: true, nameAr: true } },
            },
          },
          _count: { select: { memberships: { where: { status: 'active', expiresAt: null } } } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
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
      planNameAr: t.subscription?.plan?.nameAr ?? null,
      trialEndsAt: t.subscription?.trialEndsAt ?? null,
      currentPeriodEnd: t.subscription?.currentPeriodEnd ?? null,
      deletionDueAt: t.subscription ? deletionDueAt(t.subscription) : null,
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
              discountPercent: true,
              plan: { select: { id: true, key: true, nameAr: true } },
            },
          },
          modules: { select: { moduleKey: true } },
          paymentOrders: {
            where: { OR: [{ status: { not: 'pending' } }, { providerOrderId: { not: null } }] },
            orderBy: { createdAt: 'desc' },
            take: 20,
          },
          subscriptionEvents: {
            select: EVENT_SELECT,
            orderBy: { at: 'desc' },
            take: 50,
          },
          _count: { select: { memberships: { where: { status: 'active', expiresAt: null } } } },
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
              discountPercent: sub.discountPercent.toFixed(),
              deletionDueAt: deletionDueAt(sub),
            }
          : null,
        history: await withActors(tx, t.subscriptionEvents),
        payments: t.paymentOrders.map((p) =>
          paymentRow({
            id: p.id,
            amount: p.amount,
            currency: p.currency,
            seats: p.seats,
            status: p.status,
            isTest: p.isTest,
            needsReview: p.needsReview,
            createdAt: p.createdAt,
            paidAt: p.paidAt,
          }),
        ),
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
        toStatus: 'trialing' | 'active' | 'past_due' | 'suspended' | 'cancelled';
        planId?: string;
        periodEnd?: Date;
        paymentRef?: string;
      };

      switch (body.action) {
        // Applies to what is paid online from now on; the status stays.
        case 'discount': {
          await tx.subscription.update({
            where: { tenantId: id },
            data: { discountPercent: body.percent },
            select: { id: true },
          });
          event = { toStatus: sub.status };
          break;
        }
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
          reason: body.action === 'discount' ? `${body.percent}% - ${body.reason}` : body.reason,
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

  // ---------- jobs and usage ----------

  /** Failed jobs by id: never their payload or error text. */
  @Get('jobs/dead')
  deadJobs(@Req() req: AuthedRequest) {
    return this.run(req, async (tx) => {
      const rows = await tx.$queryRaw<
        {
          id: string;
          queue: string;
          tenant_id: string | null;
          attempts: number;
          failed_at: Date;
        }[]
      >`SELECT * FROM platform_dead_jobs()`;
      const names = new Map(
        (
          await tx.tenant.findMany({
            where: { id: { in: rows.flatMap((r) => r.tenant_id ?? []) } },
            select: { id: true, legalName: true },
          })
        ).map((t) => [t.id, t.legalName]),
      );
      return rows.map((r) => ({
        id: r.id,
        queue: r.queue,
        companyName: (r.tenant_id && names.get(r.tenant_id)) || null,
        attempts: r.attempts,
        failedAt: r.failed_at,
      }));
    });
  }

  @Post('jobs/:id/retry')
  @HttpCode(204)
  async retryJob(
    @Req() req: AuthedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.run(req, async (tx) => {
      const [r] = await tx.$queryRaw<{ ok: boolean }[]>`
        SELECT platform_retry_job(${id}::uuid) AS ok`;
      if (!r?.ok) throw new NotFoundException({ code: 'JOB_NOT_FOUND' });
    });
  }

  @Get('companies/:id/usage')
  usage(@Req() req: AuthedRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.run(req, async (tx) => {
      const [r] = await tx.$queryRaw<
        {
          sales_invoices: bigint;
          purchase_invoices: bigint;
          journal_entries: bigint;
          attachment_bytes: bigint;
          image_bytes: bigint;
        }[]
      >`SELECT * FROM platform_company_usage(${id}::uuid)`;
      return {
        salesInvoices: Number(r?.sales_invoices ?? 0),
        purchaseInvoices: Number(r?.purchase_invoices ?? 0),
        journalEntries: Number(r?.journal_entries ?? 0),
        storageBytes: Number(r?.attachment_bytes ?? 0) + Number(r?.image_bytes ?? 0),
      };
    });
  }

  // ---------- plans ----------

  private async keepPrice(tx: TenantTx, actorId: string, planId: string): Promise<void> {
    const p = await tx.plan.findUniqueOrThrow({
      where: { id: planId },
      select: { basePrice: true, perUserPrice: true, includedUsers: true, currency: true },
    });
    await tx.planPriceEvent.create({ data: { ...p, planId, actorId }, select: { id: true } });
  }

  @Get('plans/:id/prices')
  prices(@Req() req: AuthedRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.run(req, async (tx) => {
      const rows = await tx.planPriceEvent.findMany({
        where: { planId: id },
        orderBy: [{ at: 'desc' }, { id: 'desc' }],
        take: 100,
      });
      return (await withActors(tx, rows)).map((r) => ({
        id: r.id,
        basePrice: r.basePrice.toFixed(2),
        perUserPrice: r.perUserPrice.toFixed(2),
        includedUsers: r.includedUsers,
        currency: r.currency,
        at: r.at,
        actorEmail: r.actorEmail,
      }));
    });
  }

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
    checkUserLimits(body.includedUsers, body.maxUsers);
    try {
      return await this.run(req, async (tx) => {
        const made = await tx.plan.create({
          data: { ...body, modules: [...new Set(body.modules)] },
          select: { id: true },
        });
        await this.keepPrice(tx, req.auth!.userId, made.id);
        return made;
      });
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
      const plan = await tx.plan.findUnique({
        where: { id },
        select: {
          includedUsers: true,
          maxUsers: true,
          basePrice: true,
          perUserPrice: true,
          currency: true,
        },
      });
      if (!plan) throw new NotFoundException({ code: 'PLAN_NOT_FOUND' });
      checkUserLimits(
        body.includedUsers ?? plan.includedUsers,
        body.maxUsers === undefined ? plan.maxUsers : body.maxUsers,
      );
      await tx.plan.updateMany({
        where: { id },
        data: { ...body, ...(body.modules ? { modules: [...new Set(body.modules)] } : {}) },
      });
      const repriced =
        (body.basePrice !== undefined && Number(body.basePrice) !== Number(plan.basePrice)) ||
        (body.perUserPrice !== undefined &&
          Number(body.perUserPrice) !== Number(plan.perUserPrice)) ||
        (body.includedUsers !== undefined && body.includedUsers !== plan.includedUsers) ||
        (body.currency !== undefined && body.currency !== plan.currency);
      if (repriced) await this.keepPrice(tx, req.auth!.userId, id);
      return { id };
    });
  }
}
