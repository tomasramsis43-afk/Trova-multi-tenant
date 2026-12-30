import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, mul, roundToCurrency, taxFromGross } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { lineAmounts } from '../sales/line-math.js';
import { today } from '../projects/projects.service.js';
import { audit, type Ctx } from './common.js';
import { lockOrder } from './orders.service.js';

export interface QuoteLine {
  description: string;
  qty: string;
  unitPrice: string;
}

export interface QuoteInput {
  lines: QuoteLine[];
  taxCodeId: string;
  pricesIncludeTax: boolean;
  validUntil: string;
  notes?: string | null;
}

export interface QuoteDecision {
  approved: boolean;
  approverName?: string;
  method?: 'in_person' | 'phone' | 'message';
  reason?: string;
}

/** Work does not start or finish while the customer has not answered. */
export async function expectNoPendingQuote(tx: TenantTx, orderId: string): Promise<void> {
  if (await tx.maintQuote.count({ where: { orderId, status: 'pending' } })) {
    throw new ConflictException({ code: 'QUOTE_PENDING' });
  }
}

/** The quote that stands, or else the last one refused. */
export async function quoteOf(tx: TenantTx, orderId: string) {
  const quotes = await tx.maintQuote.findMany({
    where: { orderId },
    include: { taxCode: { select: { nameAr: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const q = quotes.find((x) => x.status !== 'rejected') ?? quotes[0];
  if (!q) return null;
  return {
    id: q.id,
    status: q.status as 'pending' | 'approved' | 'rejected',
    lines: q.lines as unknown as QuoteLine[],
    taxCodeId: q.taxCodeId,
    taxName: q.taxCode.nameAr,
    pricesIncludeTax: q.pricesIncludeTax,
    net: q.net.toFixed(),
    tax: q.tax.toFixed(),
    total: q.total.toFixed(),
    validUntil: q.validUntil.toISOString().slice(0, 10),
    notes: q.notes,
    approverName: q.approverName,
    method: q.method,
    reason: q.reason,
    decidedAt: q.decidedAt?.toISOString() ?? null,
    createdAt: q.createdAt.toISOString(),
  };
}

@Injectable()
export class MaintQuotesService {
  async create(
    tx: TenantTx,
    ctx: Ctx,
    orderId: string,
    input: QuoteInput,
  ): Promise<{ id: string }> {
    const order = await this.openOrder(tx, orderId);
    if (!order.customerId) throw new ConflictException({ code: 'ORDER_NO_CUSTOMER' });
    if (await tx.maintQuote.count({ where: { orderId, status: { not: 'rejected' } } })) {
      throw new ConflictException({ code: 'QUOTE_EXISTS' });
    }
    const tax = await tx.taxCode.findUnique({
      where: { id: input.taxCodeId },
      select: { isActive: true, rate: true },
    });
    if (!tax?.isActive) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
    toDate(input.validUntil);
    if (input.validUntil < (await today(tx, ctx.tenantId))) {
      throw new BadRequestException({ code: 'QUOTE_DATE_PAST' });
    }
    // Named: the policy also shows the other companies this user belongs to.
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const rate = tax.rate.toFixed();
    let net = '0';
    let taxed = '0';
    for (const l of input.lines) {
      const amounts = input.pricesIncludeTax
        ? taxFromGross(
            roundToCurrency(mul(l.qty, l.unitPrice), baseCurrency),
            div(rate, '100', 5),
            baseCurrency,
          )
        : lineAmounts(l.qty, l.unitPrice, '0', rate, baseCurrency);
      net = add(net, amounts.net);
      taxed = add(taxed, amounts.tax);
    }
    const total = add(net, taxed);
    if (compare(total, '0') <= 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    const made = await tx.maintQuote.create({
      data: {
        tenantId: ctx.tenantId,
        orderId,
        lines: input.lines.map((l) => ({ ...l })),
        taxCodeId: input.taxCodeId,
        pricesIncludeTax: input.pricesIncludeTax,
        net,
        tax: taxed,
        total,
        validUntil: toDate(input.validUntil),
        notes: input.notes ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'quote.create', 'maint_order', orderId, { number: order.number, total });
    return made;
  }

  /** The customer's answer, as whoever heard it records it. An approval may be taken back. */
  async decide(
    tx: TenantTx,
    ctx: Ctx,
    orderId: string,
    quoteId: string,
    input: QuoteDecision,
  ): Promise<void> {
    const order = await this.openOrder(tx, orderId);
    const quote = await this.find(tx, orderId, quoteId);
    if (quote.status === 'rejected' || (input.approved && quote.status !== 'pending')) {
      throw new ConflictException({ code: 'QUOTE_DECIDED' });
    }
    if (input.approved) {
      if (quote.validUntil.toISOString().slice(0, 10) < (await today(tx, ctx.tenantId))) {
        throw new ConflictException({ code: 'QUOTE_EXPIRED' });
      }
      if (!input.approverName || !input.method) {
        throw new BadRequestException({ code: 'APPROVER_REQUIRED' });
      }
    }
    await tx.maintQuote.update({
      where: { id: quoteId },
      data: {
        status: input.approved ? 'approved' : 'rejected',
        approverName: input.approved ? input.approverName : quote.approverName,
        method: input.approved ? input.method : quote.method,
        reason: input.approved ? null : (input.reason ?? null),
        decidedAt: new Date(),
        decidedBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(
      tx,
      ctx,
      input.approved ? 'quote.approve' : 'quote.reject',
      'maint_order',
      orderId,
      {
        number: order.number,
        total: quote.total.toFixed(),
      },
    );
  }

  /** A quote not yet answered is taken back to be written again. */
  async withdraw(tx: TenantTx, ctx: Ctx, orderId: string, quoteId: string): Promise<void> {
    const order = await this.openOrder(tx, orderId);
    const quote = await this.find(tx, orderId, quoteId);
    if (quote.status !== 'pending') throw new ConflictException({ code: 'QUOTE_DECIDED' });
    await tx.maintQuote.delete({ where: { id: quoteId }, select: { id: true } });
    await audit(tx, ctx, 'quote.withdraw', 'maint_order', orderId, {
      number: order.number,
      total: quote.total.toFixed(),
    });
  }

  private async openOrder(tx: TenantTx, orderId: string) {
    const order = await lockOrder(tx, orderId);
    if (order.status !== 'open' && order.status !== 'in_progress') {
      throw new ConflictException({ code: 'ORDER_NOT_OPEN' });
    }
    return order;
  }

  private async find(tx: TenantTx, orderId: string, id: string) {
    const quote = await tx.maintQuote.findFirst({ where: { id, orderId } });
    if (!quote) throw new NotFoundException({ code: 'QUOTE_NOT_FOUND' });
    return quote;
  }
}
