import { randomInt, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, roundToCurrency, sub } from '@trova/money';
import { JournalService } from '../accounting/journal.service.js';
import { findOrCreate } from '../accounting/template-accounts.js';
import { isDuplicate, type Ctx } from './common.js';

/** Money paid with a card passes through this account, so the till's receipts stay as they are. */
export const CARD_CLEARING = { code: '1109', type: 'asset' } as const;
/** What the company owes the holders of cards. */
export const CARD_BALANCES = { code: '2118', type: 'liability' } as const;

export type CardEntryKind = 'load' | 'refund' | 'redeem' | 'return';

/** A card code as typed or printed: no spaces, upper case. */
export const cardCode = (code: string) => code.replace(/\s+/g, '').toUpperCase();

/** Ten digits, so that it can be read out or typed on a till. */
const newCode = () => String(randomInt(10_000_000_000)).padStart(10, '0');

@Injectable()
export class GiftCardService {
  constructor(private readonly journal: JournalService) {}

  async balance(tx: TenantTx, cardId: string): Promise<string> {
    const sum = await tx.restaurantGiftCardEntry.aggregate({
      where: { cardId },
      _sum: { amount: true },
    });
    return sum._sum.amount?.toFixed() ?? '0';
  }

  /** Spending from one card queues here, so two tills cannot both spend the same money. */
  async lock(tx: TenantTx, cardId: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM restaurant_gift_cards WHERE id = ${cardId}::uuid FOR UPDATE`;
  }

  find(tx: TenantTx, code: string): Promise<{ id: string; holder: string | null } | null> {
    return tx.restaurantGiftCard.findFirst({
      where: { code: cardCode(code) },
      select: { id: true, holder: true },
    });
  }

  /** The till's payment method for cards, made the first time one is loaded. */
  async method(tx: TenantTx, tenantId: string): Promise<void> {
    if (await tx.posPaymentMethod.count({ where: { isGiftCard: true } })) return;
    const accountId = await findOrCreate(tx, tenantId, CARD_CLEARING.code, CARD_CLEARING.type);
    const taken = await tx.posPaymentMethod.count({ where: { name: 'بطاقة هدية' } });
    await tx.posPaymentMethod.create({
      data: {
        tenantId,
        name: taken ? 'بطاقة هدية أو رصيد' : 'بطاقة هدية',
        accountId,
        isGiftCard: true,
      },
      select: { id: true },
    });
  }

  async amountOk(tx: TenantTx, tenantId: string, amount: string): Promise<void> {
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    if (compare(amount, '0') <= 0 || compare(amount, roundToCurrency(amount, baseCurrency)) !== 0) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
  }

  /** The card being loaded, made when the code is new. */
  async card(
    tx: TenantTx,
    ctx: Ctx,
    input: { code?: string; holder?: string | null; phone?: string | null },
  ): Promise<string> {
    const wanted = input.code ? cardCode(input.code) : null;
    // A card that exists is loaded by choosing it, so that nobody tops up another's by a slip.
    if (wanted && (await this.find(tx, wanted))) {
      throw new ConflictException({ code: 'CARD_CODE_TAKEN' });
    }
    const id = randomUUID();
    try {
      await tx.restaurantGiftCard.create({
        data: {
          id,
          tenantId: ctx.tenantId,
          code: wanted ?? newCode(),
          holder: input.holder ?? null,
          phone: input.phone ?? null,
          createdBy: ctx.userId,
        },
        select: { id: true },
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'CARD_CODE_TAKEN' });
      throw err;
    }
    return id;
  }

  /**
   * One movement of a card and its journal entry against the clearing account or a money account.
   * `amount` is positive; refunds and payments take it off the card.
   */
  async record(
    tx: TenantTx,
    ctx: Ctx,
    input: {
      cardId: string;
      kind: CardEntryKind;
      amount: string;
      branchId: string;
      date: Date;
      /** The other side of the entry: the money account, or the clearing account. */
      accountId: string;
      requestId?: string;
    },
  ): Promise<void> {
    const gives = input.kind === 'load' || input.kind === 'return';
    await this.post(tx, ctx, {
      sourceId: randomUUID(),
      kind: input.kind,
      amount: input.amount,
      accountId: input.accountId,
      branchId: input.branchId,
      date: input.date,
    });
    await tx.restaurantGiftCardEntry.create({
      data: {
        tenantId: ctx.tenantId,
        cardId: input.cardId,
        kind: input.kind,
        amount: gives ? input.amount : sub('0', input.amount),
        accountId: input.accountId,
        requestId: input.requestId ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
  }

  /** The entry: the liability grows when a card is given money, and shrinks when it gives it back. */
  async post(
    tx: TenantTx,
    ctx: Ctx,
    input: {
      sourceId: string;
      kind: CardEntryKind;
      amount: string;
      accountId: string;
      branchId: string;
      date: Date;
    },
  ): Promise<void> {
    const liability = await findOrCreate(tx, ctx.tenantId, CARD_BALANCES.code, CARD_BALANCES.type);
    const gives = input.kind === 'load' || input.kind === 'return';
    const [debit, credit] = gives ? [input.accountId, liability] : [liability, input.accountId];
    const description = `Gift card ${input.kind}`;
    await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: input.branchId,
      sourceType: `restaurant.gift_card`,
      sourceId: input.sourceId,
      memo: description,
      lines: [
        { accountId: debit, debit: input.amount, description },
        { accountId: credit, credit: input.amount, description },
      ],
    });
  }

  /**
   * Before the sale is stored: a card that cannot cover it is flagged, not refused, as the food
   * has already been served. The card stays locked until the money is taken off it.
   */
  async check(tx: TenantTx, code: string, amount: string): Promise<string[]> {
    const card = await this.find(tx, code);
    if (!card) return ['GIFT_CARD_UNKNOWN'];
    await this.lock(tx, card.id);
    return compare(await this.balance(tx, card.id), amount) < 0 ? ['GIFT_CARD_SHORT'] : [];
  }

  /** The money leaves the card when the sale arrives, and not when the books catch up. */
  async reserve(
    tx: TenantTx,
    ctx: Ctx,
    posSaleId: string,
    code: string,
    amount: string,
  ): Promise<void> {
    const card = await this.find(tx, code);
    if (!card) return;
    await this.lock(tx, card.id);
    if (await tx.restaurantGiftCardEntry.count({ where: { posSaleId, kind: 'redeem' } })) return;
    await tx.restaurantGiftCardEntry.create({
      data: {
        tenantId: ctx.tenantId,
        cardId: card.id,
        kind: 'redeem',
        amount: sub('0', amount),
        posSaleId,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
  }

  async paidByCard(tx: TenantTx, posSaleId: string): Promise<boolean> {
    return (await tx.restaurantGiftCardEntry.count({ where: { posSaleId, kind: 'redeem' } })) > 0;
  }

  /** Money back from a card sale goes back onto the card it came from. */
  async giveBack(
    tx: TenantTx,
    ctx: Ctx,
    returnSaleId: string,
    originalSaleId: string,
    amount: string,
  ): Promise<void> {
    const paid = await tx.restaurantGiftCardEntry.findFirst({
      where: { posSaleId: originalSaleId, kind: 'redeem' },
    });
    if (!paid) return;
    if (
      await tx.restaurantGiftCardEntry.count({ where: { posSaleId: returnSaleId, kind: 'return' } })
    ) {
      return;
    }
    await this.lock(tx, paid.cardId);
    // Never more back than the card paid, over all the returns of that sale.
    const returns = await tx.posSale.findMany({
      where: { originalSaleId },
      select: { id: true },
    });
    const back = await tx.restaurantGiftCardEntry.aggregate({
      where: { posSaleId: { in: returns.map((r) => r.id) }, kind: 'return' },
      _sum: { amount: true },
    });
    const left = sub(paid.amount.abs().toFixed(), back._sum.amount?.toFixed() ?? '0');
    if (compare(left, amount) < 0) return;
    await tx.restaurantGiftCardEntry.create({
      data: {
        tenantId: ctx.tenantId,
        cardId: paid.cardId,
        kind: 'return',
        amount,
        posSaleId: returnSaleId,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
  }

  async detail(tx: TenantTx, id: string) {
    const card = await tx.restaurantGiftCard.findUnique({ where: { id } });
    if (!card) throw new NotFoundException({ code: 'CARD_NOT_FOUND' });
    const entries = await tx.restaurantGiftCardEntry.findMany({
      where: { cardId: id },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: { id: true, kind: true, amount: true, createdAt: true },
    });
    return {
      id,
      code: card.code,
      holder: card.holder,
      phone: card.phone,
      balance: await this.balance(tx, id),
      entries: entries.map((e) => ({ ...e, amount: e.amount.toFixed() })),
    };
  }

  async list(tx: TenantTx, search?: string) {
    const q = search?.trim();
    const cards = await tx.restaurantGiftCard.findMany({
      where: q
        ? {
            OR: [
              { code: { contains: cardCode(q) } },
              { phone: { contains: q } },
              { holder: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {},
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const sums = await tx.restaurantGiftCardEntry.groupBy({
      by: ['cardId'],
      where: { cardId: { in: cards.map((c) => c.id) } },
      _sum: { amount: true },
    });
    return cards.map((c) => ({
      id: c.id,
      code: c.code,
      holder: c.holder,
      phone: c.phone,
      balance: add('0', sums.find((s) => s.cardId === c.id)?._sum.amount?.toFixed() ?? '0'),
    }));
  }
}
