import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { add } from '@trova/money';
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
import { MONEY_ACCOUNT } from './cash-reports.js';
import { DateOnly, fmt, toDate } from './dates.js';

const uuid = z.string().uuid();
const SettingsBody = z.strictObject({
  enabled: z.boolean(),
  payableAccountId: uuid.nullable(),
  receivableAccountId: uuid.nullable(),
});
const RateBody = z.strictObject({
  name: z.string().trim().min(1).max(100),
  rate: z
    .string()
    .regex(/^\d{1,2}(\.\d{1,4})?$/)
    .refine((v) => Number(v) > 0),
});
const RatePatch = z.strictObject({ isActive: z.boolean() });
const Range = z.strictObject({ from: DateOnly, to: DateOnly });

interface ReportRow {
  side: 'payable' | 'receivable';
  number: string;
  date: Date;
  party: string;
  base: string;
  rate: string;
  rateName: string;
  withheld: string;
  reversal: boolean;
}

@Controller('accounting/withholding')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('accounting')
export class WithholdingController {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private audit(tx: TenantTx, req: AuthzRequest, action: string, after: object) {
    return writeAudit(tx, {
      tenantId: req.auth!.tenantId!,
      actorId: req.auth!.userId,
      action: `accounting.withholding.${action}`,
      entity: 'tenant',
      entityId: req.auth!.tenantId!,
      after,
    });
  }

  @Get()
  @RequirePermission('accounting.accounts.view')
  get(@Req() req: AuthzRequest) {
    return this.inTenant(req, async (tx) => {
      const s = await tx.withholdingSettings.findFirst();
      const rates = await tx.withholdingRate.findMany({ orderBy: { createdAt: 'asc' } });
      return {
        enabled: s?.enabled ?? false,
        payableAccountId: s?.payableAccountId ?? null,
        receivableAccountId: s?.receivableAccountId ?? null,
        rates: rates.map((r) => ({
          id: r.id,
          name: r.name,
          rate: r.rate.toFixed(),
          isActive: r.isActive,
        })),
        accounts: await tx.account.findMany({
          where: { isPostable: true, isActive: true, controlKind: null, currency: null },
          select: { id: true, code: true, nameAr: true, type: true },
          orderBy: { code: 'asc' },
        }),
      };
    });
  }

  @Put()
  @RequirePermission('accounting.accounts.manage')
  async save(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) b: z.infer<typeof SettingsBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    await this.inTenant(req, async (tx) => {
      // What we hold for the authority is a debt; what was held from us is money due to us.
      const sides = [
        ['payableAccountId', 'liability'],
        ['receivableAccountId', 'asset'],
      ] as const;
      for (const [key, type] of sides) {
        const id = b[key];
        if (!id) continue;
        const ok = await tx.account.count({
          where: { id, type, isPostable: true, isActive: true, controlKind: null, currency: null },
        });
        // Tax set aside is neither money in hand nor another feature's holding account.
        const [taken] = await tx.$queryRaw<unknown[]>`
          SELECT 1 FROM accounts a
           WHERE a.id = ${id}::uuid
             AND (${MONEY_ACCOUNT}
               OR EXISTS (SELECT 1 FROM cheque_settings q
                           WHERE a.id IN (q.collection_account_id, q.payable_account_id))
               OR EXISTS (SELECT 1 FROM retention_settings t
                           WHERE a.id IN (t.account_id, t.payable_account_id)))`;
        if (!ok || taken) throw new BadRequestException({ code: 'ACCOUNT_INVALID', account: key });
      }
      if (b.enabled && !b.payableAccountId && !b.receivableAccountId) {
        throw new BadRequestException({ code: 'WITHHOLDING_ACCOUNT_MISSING' });
      }
      await tx.withholdingSettings.upsert({
        where: { tenantId },
        create: { tenantId, ...b },
        update: b,
      });
      await this.audit(tx, req, 'settings', b);
    });
    return { ok: true };
  }

  /** A rate's figure never changes: documents point at it. Switch it off and add another. */
  @Post('rates')
  @HttpCode(201)
  @RequirePermission('accounting.accounts.manage')
  addRate(@Req() req: AuthzRequest, @Body(new ZodPipe(RateBody)) b: z.infer<typeof RateBody>) {
    return this.inTenant(req, async (tx) => {
      const rate = await tx.withholdingRate.create({
        data: { ...b, tenantId: req.auth!.tenantId! },
        select: { id: true },
      });
      await this.audit(tx, req, 'rate.create', b);
      return rate;
    });
  }

  @Patch('rates/:id')
  @RequirePermission('accounting.accounts.manage')
  async setRate(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RatePatch)) b: z.infer<typeof RatePatch>,
  ) {
    await this.inTenant(req, async (tx) => {
      const { count } = await tx.withholdingRate.updateMany({ where: { id }, data: b });
      if (!count) throw new NotFoundException({ code: 'WITHHOLDING_RATE_NOT_FOUND' });
      await this.audit(tx, req, 'rate.update', { id, ...b });
    });
    return { ok: true };
  }

  /** By document date; a reversal takes its amount back in the period it was made. */
  @Get('report')
  @RequirePermission('accounting.reports.view')
  report(@Req() req: AuthzRequest, @Query(new ZodPipe(Range)) q: z.infer<typeof Range>) {
    const from = toDate(q.from);
    const to = toDate(q.to);
    return this.inTenant(req, async (tx) => {
      const rows = await tx.$queryRaw<ReportRow[]>`
        SELECT * FROM (
          SELECT 'payable' AS side, d.number, coalesce(v.date, d.date) AS date, s.name_ar AS party,
                 d.withholding_base::text AS base, trim_scale(r.rate)::text AS rate,
                 r.name AS "rateName", d.withheld::text AS withheld, v.id IS NOT NULL AS reversal
            FROM supplier_payments d
            JOIN suppliers s ON s.id = d.supplier_id
            JOIN withholding_rates r ON r.id = d.withholding_rate_id
            CROSS JOIN (VALUES (false), (true)) x(back)
            LEFT JOIN supplier_payment_reversals v ON v.payment_id = d.id AND x.back
           WHERE d.withheld > 0 AND (NOT x.back OR v.id IS NOT NULL)
          UNION ALL
          SELECT 'receivable', d.number, coalesce(v.date, d.date), c.name_ar,
                 d.withholding_base::text, trim_scale(r.rate)::text, r.name, d.withheld::text,
                 v.id IS NOT NULL
            FROM sales_receipts d
            JOIN customers c ON c.id = d.customer_id
            JOIN withholding_rates r ON r.id = d.withholding_rate_id
            CROSS JOIN (VALUES (false), (true)) x(back)
            LEFT JOIN sales_receipt_reversals v ON v.receipt_id = d.id AND x.back
           WHERE d.withheld > 0 AND (NOT x.back OR v.id IS NOT NULL)
        ) t
         WHERE date BETWEEN ${from} AND ${to}
         ORDER BY side, date, number`;
      const out = rows.map((r) => ({
        ...r,
        date: fmt(r.date),
        base: r.reversal ? `-${r.base}` : r.base,
        withheld: r.reversal ? `-${r.withheld}` : r.withheld,
      }));
      const total = (side: string) =>
        add('0', ...out.filter((r) => r.side === side).map((r) => r.withheld));
      return { rows: out, payableTotal: total('payable'), receivableTotal: total('receivable') };
    });
  }
}
