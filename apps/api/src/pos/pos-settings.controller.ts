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
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import { BranchShared } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';

const MethodBody = z.strictObject({
  name: z.string().trim().min(1).max(40),
  accountId: z.string().uuid(),
});
const MethodPatch = MethodBody.extend({ isActive: z.boolean() }).partial();
const rate = z
  .string()
  .regex(/^\d{1,6}(\.\d{1,6})?$/)
  .refine((v) => Number(v) > 0 && Number(v) <= 1000);
const SettingsBody = z.strictObject({
  cashDifferenceAccountId: z.string().uuid().optional(),
  /** What a cashier may hand back in one shift before a manager must approve. Null: no limit. */
  returnLimit: z
    .string()
    .regex(/^\d{1,12}(\.\d{1,6})?$/)
    .nullable()
    .optional(),
  /** The first two digits of the scale's labels, 20 to 29. Null: no scale. */
  scalePrefix: z.string().regex(/^2\d$/).nullable().optional(),
  /** Loyalty: points per 1 of the currency, and what a point takes off. Null: off. */
  loyaltyEarnRate: rate.nullable().optional(),
  loyaltyPointValue: rate.nullable().optional(),
});

/** Money taken at a till goes to a cash or bank account: never to one fed by documents. */
export async function checkMoneyAccount(tx: TenantTx, id: string): Promise<void> {
  await checkAccount(tx, id, ['asset']);
}

async function checkAccount(tx: TenantTx, id: string, types: string[]): Promise<void> {
  const a = await tx.account.findUnique({
    where: { id },
    select: { type: true, isActive: true, isPostable: true, controlKind: true, currency: true },
  });
  if (!a?.isActive || !a.isPostable || a.controlKind || !types.includes(a.type)) {
    throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
  }
  if (
    (await tx.chequeSettings.count({ where: { collectionAccountId: id } })) ||
    // Retention is owed by customers, not held by the company.
    (await tx.retentionSettings.count({ where: { accountId: id } })) ||
    (await tx.withholdingSettings.count({ where: { receivableAccountId: id } }))
  ) {
    throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
  }
  // A sale into another currency's account would fail after the customer has paid and left.
  if (a.currency) {
    const [t] = await tx.$queryRaw<{ base: string }[]>`
      SELECT base_currency AS base FROM tenants
      WHERE id = current_setting('app.tenant_id')::uuid`;
    if (a.currency !== t!.base) {
      throw new BadRequestException({ code: 'ACCOUNT_CURRENCY_UNSUPPORTED' });
    }
  }
}

/** What the tills offer besides cash, and where a drawer difference is posted. */
@Controller('pos')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('pos')
export class PosSettingsController {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private audit(tx: TenantTx, req: AuthzRequest, action: string, entityId: string, after: object) {
    return writeAudit(tx, {
      tenantId: req.auth!.tenantId!,
      actorId: req.auth!.userId,
      action: `pos.${action}`,
      entity: 'pos_settings',
      entityId,
      after,
    });
  }

  private async nameFree(tx: TenantTx, name: string, except?: string): Promise<void> {
    const taken = await tx.posPaymentMethod.findFirst({
      where: { name, ...(except ? { id: { not: except } } : {}) },
      select: { id: true },
    });
    if (taken) throw new ConflictException({ code: 'PAYMENT_METHOD_NAME_TAKEN' });
  }

  @Get('payment-methods')
  @RequirePermission('pos.devices.manage')
  @BranchShared()
  methods(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) =>
      tx.posPaymentMethod.findMany({
        select: { id: true, name: true, accountId: true, isActive: true, isGiftCard: true },
        orderBy: { createdAt: 'asc' },
      }),
    );
  }

  @Post('payment-methods')
  @HttpCode(201)
  @RequirePermission('pos.devices.manage')
  addMethod(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(MethodBody)) body: z.infer<typeof MethodBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      await checkMoneyAccount(tx, body.accountId);
      await this.nameFree(tx, body.name);
      const m = await tx.posPaymentMethod.create({
        data: { ...body, tenantId: req.auth!.tenantId! },
        select: { id: true },
      });
      await this.audit(tx, req, 'payment_method_create', m.id, body);
      return m;
    });
  }

  /** Never deleted: sales already signed name it. Switched off, the tills stop offering it. */
  @Patch('payment-methods/:id')
  @RequirePermission('pos.devices.manage')
  changeMethod(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MethodPatch)) body: z.infer<typeof MethodPatch>,
  ) {
    return this.inTenant(req, async (tx) => {
      const known = await tx.posPaymentMethod.findUnique({
        where: { id },
        select: { isGiftCard: true, accountId: true },
      });
      if (!known) throw new NotFoundException({ code: 'PAYMENT_METHOD_NOT_FOUND' });
      // Card money passes through its own account; another one would leave it there.
      if (known.isGiftCard && body.accountId && body.accountId !== known.accountId) {
        throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      }
      if (body.accountId) await checkMoneyAccount(tx, body.accountId);
      if (body.name) await this.nameFree(tx, body.name, id);
      await tx.posPaymentMethod.update({ where: { id }, data: body, select: { id: true } });
      await this.audit(tx, req, 'payment_method_update', id, body);
      return { id };
    });
  }

  @Get('settings')
  @RequirePermission('pos.devices.manage')
  @BranchShared()
  settings(@Req() req: AuthzRequest) {
    return this.inTenant(req, async (tx) => {
      const s = await tx.posSettings.findUnique({ where: { tenantId: req.auth!.tenantId! } });
      return {
        cashDifferenceAccountId: s?.cashDifferenceAccountId ?? null,
        // Only when set, so that a company without a limit gets what it got before.
        ...(s?.returnLimit ? { returnLimit: s.returnLimit.toFixed() } : {}),
        ...(s?.scalePrefix ? { scalePrefix: s.scalePrefix } : {}),
        ...(s?.loyaltyEarnRate ? { loyaltyEarnRate: s.loyaltyEarnRate.toFixed() } : {}),
        ...(s?.loyaltyPointValue ? { loyaltyPointValue: s.loyaltyPointValue.toFixed() } : {}),
      };
    });
  }

  /** Loyalty members and their points, highest first. */
  @Get('loyalty-members')
  @RequirePermission('pos.devices.manage')
  @BranchShared()
  members(@Req() req: AuthzRequest) {
    return this.inTenant(
      req,
      (tx) => tx.$queryRaw<{ phone: string; points: number; used: number; sales: number }[]>`
        SELECT m.phone, COALESCE(sum(e.points), 0)::float8 AS points,
               -- What was spent, and on how many sales: a manager sees a till collecting its own.
               COALESCE(-sum(e.points) FILTER (WHERE e.kind IN ('redeem', 'redeem_return')), 0)::float8 AS used,
               count(*) FILTER (WHERE e.kind IN ('earn', 'redeem'))::int AS sales
          FROM loyalty_members m
          LEFT JOIN loyalty_entries e ON e.member_id = m.id
         GROUP BY m.id
         ORDER BY 2 DESC, m.phone
         LIMIT 200`,
    );
  }

  @Put('settings')
  @RequirePermission('pos.devices.manage')
  saveSettings(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      if (body.cashDifferenceAccountId) {
        await checkAccount(tx, body.cashDifferenceAccountId, ['expense', 'revenue']);
      }
      await tx.posSettings.upsert({
        where: { tenantId },
        create: { tenantId, ...body },
        update: body,
      });
      await this.audit(tx, req, 'settings_update', tenantId, body);
      return body;
    });
  }
}
