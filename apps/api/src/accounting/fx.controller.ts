import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { isDuplicate } from '../restaurant/common.js';
import { DateOnly, fmt, toDate } from './dates.js';
import { findOrCreate, templateAccount, usable } from './template-accounts.js';

/** The chart template's «فروق صرف محققة». */
const REALIZED_CODE = '4104';

const SettingsBody = z.strictObject({ realizedAccountId: z.string().uuid() });
const LatestQuery = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  date: DateOnly.optional(),
});

/** Whoever writes or reads a document that may be in a foreign currency, on any branch. */
const RATE_READERS = [
  'accounting.journal.view',
  'sales.invoices.view',
  'sales.invoices.create',
  'sales.receipts.create',
  'purchases.invoices.view',
  'purchases.invoices.create',
  'purchases.payments.create',
];

/** The account realised exchange differences go to. */
@Controller('accounting/fx-settings')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('accounting')
export class FxSettingsController {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  /** Before anything is saved, offers the chart's own account when it is there. */
  @Get()
  @RequirePermission('accounting.accounts.view')
  get(@Req() req: AuthzRequest) {
    return this.inTenant(req, async (tx) => {
      const row = await tx.fxSettings.findUnique({ where: { tenantId: req.auth!.tenantId! } });
      if (row) return { saved: true, realizedAccountId: row.realizedAccountId };
      const found = await templateAccount(tx, REALIZED_CODE, 'revenue');
      return { saved: false, realizedAccountId: found.id };
    });
  }

  @Put()
  @RequirePermission('accounting.accounts.manage')
  async save(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>,
  ) {
    await this.inTenant(req, (tx) => this.store(tx, req, body.realizedAccountId));
    return { saved: true, ...body };
  }

  /** Finds the chart's account for exchange differences, or creates it, and saves it. */
  @Post('suggested')
  @HttpCode(200)
  @RequirePermission('accounting.accounts.manage')
  async suggested(@Req() req: AuthzRequest) {
    try {
      return await this.inTenant(req, async (tx) => {
        const id = await findOrCreate(tx, req.auth!.tenantId!, REALIZED_CODE, 'revenue');
        await this.store(tx, req, id);
        return { saved: true, realizedAccountId: id };
      });
    } catch (err) {
      // Two people pressing the button at once.
      if (isDuplicate(err)) throw new ConflictException({ code: 'ACCOUNT_CODE_TAKEN' });
      throw err;
    }
  }

  private async store(tx: TenantTx, req: AuthzRequest, realizedAccountId: string): Promise<void> {
    const tenantId = req.auth!.tenantId!;
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    const account = await tx.account.findFirst({
      where: { id: realizedAccountId, ...usable('revenue') },
      select: { currency: true },
    });
    if (!account || (account.currency && account.currency !== baseCurrency)) {
      throw new BadRequestException({ code: 'FX_ACCOUNT_INVALID' });
    }
    await tx.fxSettings.upsert({
      where: { tenantId },
      create: { tenantId, realizedAccountId },
      update: { realizedAccountId },
    });
    await writeAudit(tx, {
      tenantId,
      actorId: req.auth!.userId,
      action: 'fx_settings.update',
      entity: 'tenant',
      entityId: tenantId,
      after: { realizedAccountId },
    });
  }
}

/** The rate a sales or purchase screen starts from. Not tied to the accounting permissions. */
@Controller('accounting/fx-rates')
@UseGuards(SessionGuard, PermissionGuard)
export class LatestRateController {
  constructor(private readonly prisma: PrismaService) {}

  /** The newest rate on or before `date` (the newest saved without one), with its own date. */
  @Get('latest')
  async latest(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(LatestQuery)) q: z.infer<typeof LatestQuery>,
  ): Promise<{ currency: string; rate: string | null; rateDate: string | null }> {
    const g = req.grants!;
    if (!RATE_READERS.some((k) => g.tenantWide.has(k) || g.byBranch.get(k)?.size)) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission: RATE_READERS[0] });
    }
    const row = await this.prisma.forContext(
      { tenantId: req.auth!.tenantId!, userId: req.auth!.userId },
      (tx) =>
        tx.fxRate.findFirst({
          where: {
            currency: q.currency,
            ...(q.date ? { rateDate: { lte: toDate(q.date) } } : {}),
          },
          select: { rate: true, rateDate: true },
          orderBy: { rateDate: 'desc' },
        }),
    );
    return {
      currency: q.currency,
      rate: row?.rate.toFixed() ?? null,
      rateDate: row ? fmt(row.rateDate) : null,
    };
  }
}
