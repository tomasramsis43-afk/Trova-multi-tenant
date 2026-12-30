import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { z } from 'zod';
import { SessionGuard } from '../auth/session.guard.js';
import { BranchScoped, branchScope, inBranchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { findOrCreate } from '../accounting/template-accounts.js';
import { ownDrawerAccounts } from '../pos/pos.controller.js';
import { PosService } from '../pos/pos.service.js';
import { receivingAccounts } from '../sales/receipt.service.js';
import { audit, ctxOf, inTenant, text, uuid, type Ctx } from './common.js';
import { CARD_CLEARING, GiftCardService } from './gift-card.service.js';

const money = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);
const LoadBody = z.strictObject({
  requestId: uuid,
  branchId: uuid,
  cardId: uuid.optional(),
  /** Empty: the card gets a number of its own. A phone number works as the code too. */
  code: z.string().trim().min(4).max(40).optional(),
  holder: text(80).optional(),
  phone: text(40).optional(),
  amount: money,
  accountId: uuid,
});
const RefundBody = z.strictObject({
  requestId: uuid,
  branchId: uuid,
  amount: money,
  accountId: uuid,
});
const ListQuery = z.strictObject({ search: z.string().max(80).optional() });

@Controller('restaurant/gift-cards')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('restaurant')
export class GiftCardController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cards: GiftCardService,
    private readonly pos: PosService,
  ) {}

  @Get()
  @RequirePermission('restaurant.giftcards.manage')
  @BranchScoped()
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return inTenant(this.prisma, req, (tx) => this.cards.list(tx, q.search));
  }

  /** Where the money can be taken or given back. */
  @Get('accounts')
  @RequirePermission('restaurant.giftcards.manage')
  @BranchScoped()
  accounts(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.moneyAccounts(tx, req));
  }

  @Get(':id')
  @RequirePermission('restaurant.giftcards.manage')
  @BranchScoped()
  detail(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return inTenant(this.prisma, req, (tx) => this.cards.detail(tx, id));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('restaurant.giftcards.manage')
  @BranchScoped()
  load(@Req() req: AuthzRequest, @Body(new ZodPipe(LoadBody)) body: z.infer<typeof LoadBody>) {
    return inTenant(this.prisma, req, async (tx) => {
      const ctx = ctxOf(req);
      const done = await this.repeated(tx, body.requestId, 'load', body.amount);
      if (done) return this.cards.detail(tx, done);
      await this.cards.amountOk(tx, ctx.tenantId, body.amount);
      const cardId = body.cardId ?? (await this.cards.card(tx, ctx, body));
      await this.exists(tx, cardId);
      await this.cards.lock(tx, cardId);
      await this.cards.method(tx, ctx.tenantId);
      await this.move(tx, req, ctx, 'load', cardId, body);
      await audit(tx, ctx, 'gift_card.load', 'restaurant_gift_card', cardId, {
        amount: body.amount,
      });
      return this.cards.detail(tx, cardId);
    });
  }

  @Post(':id/refund')
  @HttpCode(201)
  @RequirePermission('restaurant.giftcards.manage')
  @BranchScoped()
  refund(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RefundBody)) body: z.infer<typeof RefundBody>,
  ) {
    return inTenant(this.prisma, req, async (tx) => {
      const ctx = ctxOf(req);
      const done = await this.repeated(tx, body.requestId, 'refund', body.amount);
      if (done) return this.cards.detail(tx, done);
      await this.cards.amountOk(tx, ctx.tenantId, body.amount);
      await this.exists(tx, id);
      await this.cards.lock(tx, id);
      if (compare(await this.cards.balance(tx, id), body.amount) < 0) {
        throw new BadRequestException({ code: 'CARD_BALANCE_SHORT' });
      }
      await this.move(tx, req, ctx, 'refund', id, body);
      await audit(tx, ctx, 'gift_card.refund', 'restaurant_gift_card', id, {
        amount: body.amount,
      });
      return this.cards.detail(tx, id);
    });
  }

  private async exists(tx: TenantTx, id: string): Promise<void> {
    if (!(await tx.restaurantGiftCard.count({ where: { id } }))) {
      throw new NotFoundException({ code: 'CARD_NOT_FOUND' });
    }
  }

  /** The card of a request already done: a lost reply must not load the money twice. */
  private async repeated(tx: TenantTx, requestId: string, kind: string, amount: string) {
    const known = await tx.restaurantGiftCardEntry.findFirst({ where: { requestId } });
    if (!known) return null;
    if (known.kind !== kind || compare(known.amount.abs().toFixed(), amount) !== 0) {
      throw new BadRequestException({ code: 'REQUEST_ID_REUSED' });
    }
    return known.cardId;
  }

  private async moneyAccounts(tx: TenantTx, req: AuthzRequest) {
    const scope = branchScope(req);
    const found = await receivingAccounts(tx, scope);
    const own = scope.kind === 'company' ? null : new Set(await ownDrawerAccounts(tx, scope));
    const clearing = await tx.posPaymentMethod.findMany({
      where: { isGiftCard: true },
      select: { accountId: true },
    });
    const passing = new Set(clearing.map((c) => c.accountId));
    return found
      .filter((a) => a.isActive && !passing.has(a.id) && (!own || own.has(a.id)))
      .map((a) => ({ id: a.id, name: a.nameAr }));
  }

  /**
   * The money side. Into or out of a till drawer with an open shift it is a cash move of that
   * shift, so that the count at its close still agrees.
   */
  private async move(
    tx: TenantTx,
    req: AuthzRequest,
    ctx: Ctx,
    kind: 'load' | 'refund',
    cardId: string,
    body: { requestId: string; branchId: string; amount: string; accountId: string },
  ): Promise<void> {
    if (!(await this.moneyAccounts(tx, req)).some((a) => a.id === body.accountId)) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    const devices = await tx.posDevice.findMany({ where: { cashAccountId: body.accountId } });
    const shift = await tx.posShift.findFirst({
      where: { deviceId: { in: devices.map((d) => d.id) }, closedAt: null },
      orderBy: { openedAt: 'desc' },
      select: { id: true, deviceId: true },
    });
    if (!inBranchScope(branchScope(req), body.branchId)) {
      throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    }
    let other = body.accountId;
    let branchId = body.branchId;
    if (shift) {
      branchId = devices.find((d) => d.id === shift.deviceId)!.branchId;
      if (!inBranchScope(branchScope(req), branchId)) {
        throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      }
      other = await findOrCreate(tx, ctx.tenantId, CARD_CLEARING.code, CARD_CLEARING.type);
      await this.pos.moveCash(tx, ctx, shift.id, {
        requestId: body.requestId,
        kind: kind === 'load' ? 'in' : 'out',
        amount: body.amount,
        accountId: other,
        note: kind === 'load' ? 'شحن بطاقة هدية' : 'استرداد رصيد بطاقة',
      });
    }
    await this.cards.record(tx, ctx, {
      cardId,
      kind,
      amount: body.amount,
      accountId: other,
      branchId,
      date: await this.pos.companyDay(tx, ctx, new Date()),
      requestId: body.requestId,
    });
  }
}
