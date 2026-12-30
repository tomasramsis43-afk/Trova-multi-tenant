import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { FLOAT_SOURCE, floatGap } from './float-gap.js';
import { captureException } from '@sentry/nestjs';
import { createHash, createPublicKey, randomUUID, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, TenantTx } from '@trova/db';
import { add, compare, isZero, mul, offerDiscounts, roundToCurrency, sub } from '@trova/money';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { JOURNAL_DOC, JournalService } from '../accounting/journal.service.js';
import { writeAudit } from '../common/audit.js';
import { isTransientDbError } from '../common/db-errors.js';
import { PrismaService } from '../database/prisma.service.js';
import { GiftCardService } from '../restaurant/gift-card.service.js';
import { SettlementService } from '../restaurant/settlement.service.js';
import { CreditNoteService } from '../sales/credit-note.service.js';
import { notedByLine, type Noted } from '../sales/price-note.js';
import { controlAccount } from '../sales/posting.js';
import { effectivePrice, tillPrices } from '../sales/list-prices.js';
import { offersOn } from '../sales/offers.js';
import { ReceiptService } from '../sales/receipt.service.js';
import { COMPANY_SCOPE } from '../authz/branch-scope.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import { linkPatient } from '../pharmacy/patient-link.js';
import { anyControlled, RxFields, rxComplete, saveRx } from '../pharmacy/rx.js';
import { balanceByPhone, loyaltyOf, recordReturnPoints, recordSalePoints } from './loyalty.js';

export interface Ctx {
  tenantId: string;
  userId: string;
}

const amount = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);

const qty = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const MAX_LINES = 200;

/** Every document the device signs. prevHash chains each to the one before ('' for the first). */
const signedHeader = {
  deviceId: z.string().uuid(),
  shiftId: z.string().uuid(),
  clientTxnId: z.string().uuid(),
  seq: z.number().int().min(1),
  prevHash: z.string().regex(/^([0-9a-f]{64})?$/),
  soldAt: z.iso.datetime(),
  total: amount,
};
const salePayload = z.strictObject({
  ...signedHeader,
  lines: z
    .array(
      z.strictObject({
        itemId: z.string().uuid(),
        qty,
        unitPrice: amount,
        discount: amount.optional(),
        taxCodeId: z.string().uuid(),
        /** Batch or serial number, on tracked items. */
        lotCode: z.string().trim().min(1).max(80).optional(),
        /** `unitPrice` and `discount` are the shelf amounts, with the tax inside. */
        priceIncludesTax: z.literal(true).optional(),
      }),
    )
    .min(1)
    .max(MAX_LINES),
  /** What was paid by other means than cash. The rest of the total is cash in the drawer. */
  payments: z
    .array(
      z.strictObject({
        methodId: z.string().uuid(),
        amount,
        /** The gift card or prepaid balance paid from, on the method that is for cards. */
        card: z.string().trim().min(4).max(40).optional(),
      }),
    )
    .min(1)
    .max(10)
    .optional(),
  /** The restaurant order this sale pays for, and how much of each of its lines. */
  order: z
    .strictObject({
      id: z.string().uuid(),
      lines: z
        .array(z.strictObject({ id: z.string().uuid(), qty: z.number().int().min(1) }))
        .min(1)
        .max(MAX_LINES),
    })
    .optional(),
  /** The loyalty member by phone, and the points spent as a discount on the lines. */
  loyalty: z
    .strictObject({
      phone: z.string().regex(/^\d{7,15}$/),
      points: z.number().int().min(1).max(1_000_000_000).optional(),
    })
    .optional(),
  /** The prescription and recipient, on medicines that call for them. */
  rx: RxFields.optional(),
  /** Puts the sale in the patient's medicine file. */
  patientPhone: z
    .string()
    .regex(/^\d{7,15}$/)
    .optional(),
});
// One card a sale: the books and the card's own record follow a single payment from it.
const SalePayload = salePayload.refine(
  (p) =>
    compare(paidOtherwise(p), p.total) <= 0 && (p.payments?.filter((x) => x.card).length ?? 0) <= 1,
);
type SalePayload = z.infer<typeof salePayload>;

/** Goods taken back from an earlier sale; total is the money handed back. */
const ReturnPayload = z.strictObject({
  kind: z.literal('return'),
  ...signedHeader,
  originalTxnId: z.string().uuid(),
  reason: z.string().trim().min(1).max(200),
  /** The method the whole amount went back through; cash when absent. */
  methodId: z.string().uuid().optional(),
  /** lineNo counts the original sale's lines from 1. */
  lines: z
    .array(z.strictObject({ lineNo: z.number().int().min(1), qty }))
    .min(1)
    .max(MAX_LINES),
});
type ReturnPayload = z.infer<typeof ReturnPayload>;

const Payload = z.union([SalePayload, ReturnPayload]);
type Payload = z.infer<typeof Payload>;

/** The part of a sale's total that was not cash. */
function paidOtherwise(p: Pick<SalePayload, 'payments'>): string {
  return add('0', ...(p.payments ?? []).map((x) => x.amount));
}

type PosDevice = Prisma.PosDeviceGetPayload<object>;

const isReturn = (p: Payload): p is ReturnPayload => 'kind' in p;

export interface SignedSale {
  payload: string;
  signature: string;
}

export type SaleResult =
  | { status: 'posted' | 'failed'; seq: number; id: string; errorCode?: string }
  | { status: 'rejected'; errorCode: string };

export type DifferenceResult = { status: 'posted' } | { status: 'failed'; errorCode: string };

export interface SellableLot {
  code: string;
  qty: string;
  expiryDate: string | null;
}

/** Asked for by mistake: reported to the caller, not recorded on the shift. */
const NOTHING_TO_POST = new Set(['SHIFT_NOT_FOUND', 'SHIFT_NOT_CLOSED', 'NO_CASH_DIFFERENCE']);

/** Offline sales older than this when they arrive are marked late (ZATCA simplified window). */
const LATE_MS = 24 * 60 * 60 * 1000;

/** A long sale on a busy database: far above the 5 second default, which would fail it for good. */
const POST_TX = { timeout: 60_000, maxWait: 10_000 };
/** How often a posting that met a database conflict is tried before the device must come back. */
const POST_ATTEMPTS = 3;
/** A cashier's own discount limit, as a share of the line. Above it the sale is flagged. */
const DISCOUNT_LIMIT = '0.1';

const REVOKED = 'DEVICE_REVOKED';

export function parsePublicKey(spki: string): KeyObject {
  try {
    const key = createPublicKey({ key: Buffer.from(spki, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyDetails?.namedCurve === 'prime256v1') return key;
  } catch {
    // fall through to the one error below
  }
  throw new BadRequestException({ code: 'PUBLIC_KEY_INVALID' });
}

/**
 * Point of sale (docs/POS_OFFLINE.md). A sale is first stored exactly as signed, then posted as
 * an ordinary invoice and its receipts; a return as a credit note and money paid out. The money has
 * already changed hands, so what cannot post is kept as failed for review, never dropped. Only a
 * broken signature or chain is refused, and what was refused is kept too.
 */
/**
 * Batches and serials that may be sold, by item: what the warehouse holds, less what was sold
 * at a till and has not reached the stock yet. First expiring first.
 */
export async function sellableLots(
  tx: TenantTx,
  warehouseId: string,
): Promise<Map<string, SellableLot[]>> {
  const rows = await tx.$queryRaw<(SellableLot & { itemId: string })[]>`
    SELECT m.item_id AS "itemId", m.lot_code AS "code", sum(m.qty)::text AS qty,
           max(m.expiry_date)::text AS "expiryDate"
      FROM stock_moves m
     WHERE m.lot_code IS NOT NULL AND m.warehouse_id = ${warehouseId}::uuid
     GROUP BY m.item_id, m.lot_code
    HAVING sum(m.qty) > 0
     ORDER BY max(m.expiry_date) NULLS LAST, m.lot_code`;
  const devices = await tx.posDevice.findMany({ where: { warehouseId }, select: { id: true } });
  const waiting = await tx.posSale.findMany({
    where: {
      deviceId: { in: devices.map((d) => d.id) },
      kind: 'sale',
      status: { not: 'posted' },
    },
    select: { payload: true },
  });
  const gone = new Map<string, string>();
  const key = (itemId: string, code: string) => `${itemId} ${code}`;
  for (const w of waiting) {
    for (const l of SalePayload.parse(JSON.parse(w.payload)).lines) {
      if (!l.lotCode) continue;
      const k = key(l.itemId, l.lotCode);
      gone.set(k, add(gone.get(k) ?? '0', l.qty));
    }
  }
  const lots = new Map<string, SellableLot[]>();
  for (const { itemId, ...lot } of rows) {
    const qty = sub(lot.qty, gone.get(key(itemId, lot.code)) ?? '0');
    if (compare(qty, '0') <= 0) continue;
    lots.set(itemId, [...(lots.get(itemId) ?? []), { ...lot, qty }]);
  }
  return lots;
}

/** A sold line as a return sees it: all of it, or what a price reduction left. */
function remainingOf(
  line: { qty: { toFixed(): string }; net: { toFixed(): string }; tax: { toFixed(): string } },
  noted: Noted | undefined,
): { qty: string; net: string; tax: string } {
  const [qty, net, tax] = [line.qty.toFixed(), line.net.toFixed(), line.tax.toFixed()];
  if (!noted?.priced) return { qty, net, tax };
  return { qty: sub(qty, noted.qty), net: sub(net, noted.net), tax: sub(tax, noted.tax) };
}

@Injectable()
export class PosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
    private readonly notes: CreditNoteService,
    private readonly journal: JournalService,
    private readonly restaurant: SettlementService,
    private readonly approvals: ApprovalsService,
    private readonly giftCards: GiftCardService,
  ) {}

  /** Sales are taken in order; the first refused one stops the batch so the chain holds. */
  async sync(ctx: Ctx, deviceId: string, sales: SignedSale[]): Promise<SaleResult[]> {
    const results: SaleResult[] = [];
    for (const sale of sales) {
      const stored = await this.prisma.forContext(ctx, (tx) => this.store(tx, ctx, deviceId, sale));
      if ('errorCode' in stored) {
        await this.prisma.forContext(ctx, async (tx) => {
          await this.keepRefused(tx, ctx, deviceId, sale, stored.errorCode);
          await this.audit(tx, ctx, 'sale_rejected', deviceId, { code: stored.errorCode });
        });
        results.push({ status: 'rejected', errorCode: stored.errorCode });
        break;
      }
      results.push(stored.held ?? (await this.process(ctx, stored.id)));
    }
    return results;
  }

  /**
   * Post a stored sale. Safe to call again: a posted sale is returned as it is.
   * A sale that cannot post is marked failed so the ones behind it go on. Only a passing
   * database problem is thrown: the sale stays pending and the device sends it again.
   */
  async process(ctx: Ctx, id: string): Promise<SaleResult> {
    let errorCode = 'POST_FAILED';
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.forContext(ctx, (tx) => this.post(tx, ctx, id), POST_TX);
      } catch (err) {
        if (err instanceof HttpException) {
          errorCode = (err.getResponse() as { code?: string }).code ?? errorCode;
          if (errorCode === 'SALE_NOT_FOUND') throw err;
          break;
        }
        if (!isTransientDbError(err)) {
          captureException(err);
          break;
        }
        if (attempt === POST_ATTEMPTS) throw err;
        await new Promise((r) => setTimeout(r, attempt * 100));
      }
    }
    return this.prisma.forContext(ctx, async (tx) => {
      // Not when another request posted it in the meantime.
      await tx.posSale.updateMany({
        where: { id, status: { not: 'posted' } },
        data: { status: 'failed', errorCode },
      });
      const row = await tx.posSale.findUniqueOrThrow({
        where: { id },
        select: { seq: true, status: true },
      });
      if (row.status === 'posted') return { status: 'posted', seq: row.seq, id };
      return { status: 'failed', seq: row.seq, id, errorCode };
    });
  }

  /**
   * A till that stopped on a refused sale hands over what it could not send, before it is
   * registered again. Nothing here is checked or posted: it is kept for a manager to record.
   */
  async keepUnsent(ctx: Ctx, deviceId: string, sales: SignedSale[]): Promise<{ kept: number }> {
    return this.prisma.forContext(ctx, async (tx) => {
      const device = await tx.posDevice.findUnique({
        where: { id: deviceId },
        select: { id: true },
      });
      if (!device) throw new NotFoundException({ code: 'DEVICE_NOT_FOUND' });
      let kept = 0;
      for (const sale of sales) {
        const hash = createHash('sha256').update(sale.payload).digest('hex');
        // Its answer may have been lost on the way back: it is on the books already.
        if (await tx.posSale.findFirst({ where: { hash }, select: { id: true } })) continue;
        // The one that stopped the till is kept already, under the reason it was refused for.
        const refused = createHash('sha256')
          .update(`${sale.signature}\n${sale.payload}`)
          .digest('hex');
        const seen = await tx.posRefusedSale.findFirst({
          where: { deviceId, hash: refused },
          select: { id: true },
        });
        if (seen) continue;
        await this.keepRefused(tx, ctx, deviceId, sale, 'DEVICE_RETIRED');
        kept++;
      }
      await this.audit(tx, ctx, 'device_unsent_kept', deviceId, { count: kept });
      return { kept };
    });
  }

  /** The same sale refused for the same reason is kept once, however often it is sent. */
  private async keepRefused(
    tx: TenantTx,
    ctx: Ctx,
    deviceId: string,
    sale: SignedSale,
    errorCode: string,
  ): Promise<void> {
    const hash = createHash('sha256').update(`${sale.signature}\n${sale.payload}`).digest('hex');
    await tx.posRefusedSale.createMany({
      data: { tenantId: ctx.tenantId, deviceId, ...sale, hash, errorCode, syncedBy: ctx.userId },
      skipDuplicates: true,
    });
  }

  /** What to look at later. The customer has left with the goods, so none of it refuses the sale. */
  private async flags(
    tx: TenantTx,
    ctx: Ctx,
    customerId: string,
    lines: SalePayload['lines'],
    day: Date,
    at: Date,
    loyalty?: SalePayload['loyalty'],
    rx?: SalePayload['rx'],
  ): Promise<string[]> {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const items = await tx.item.findMany({
      where: { id: { in: lines.map((l) => l.itemId) } },
      select: { id: true, salePrice: true, salePriceGross: true },
    });
    const listed = await tillPrices(
      tx,
      customerId,
      lines.map((l) => l.itemId),
    );
    const current = new Map(items.map((i) => [i.id, effectivePrice(listed.get(i.id), i)]));
    const offers =
      (await tx.restaurantMenuItem.count()) > 0
        ? new Map<string, never[]>()
        : await offersOn(
            tx,
            day,
            lines.map((l) => l.itemId),
            at,
          );
    const offered = offerDiscounts(lines, (id) => offers.get(id) ?? [], tenant.baseCurrency);
    const flags: string[] = [];
    if (
      lines.some((l) => {
        const now = current.get(l.itemId);
        const price = l.priceIncludesTax ? now?.gross : now?.unitPrice;
        return price == null || compare(price, l.unitPrice) !== 0;
      })
    ) {
      flags.push('PRICE_DIFFERS');
    }
    // What points pay for is not the cashier's discount either.
    let spent = '0';
    if (loyalty?.points) {
      const rates = await loyaltyOf(tx, ctx.tenantId);
      if (rates) {
        spent = roundToCurrency(mul(String(loyalty.points), rates.pointValue), tenant.baseCurrency);
      }
      if (!rates || (await balanceByPhone(tx, loyalty.phone, true)) < loyalty.points) {
        flags.push('LOYALTY_OVERDRAWN');
      }
    }
    // A till that was offline, or an older one, may have sold without the register's data.
    if (
      !rxComplete(rx) &&
      (await anyControlled(
        tx,
        lines.map((l) => l.itemId),
      ))
    ) {
      flags.push('RX_MISSING');
    }
    const over = lines.map((l, i) => {
      // Rounded as the device rounds it, so exactly 10% is never flagged for a fraction.
      const limit = mul(mul(l.qty, l.unitPrice), DISCOUNT_LIMIT);
      // What a company offer takes off is not the cashier's discount.
      const excess = sub(
        sub(l.discount ?? '0', offered[i]!),
        roundToCurrency(limit, tenant.baseCurrency),
      );
      return compare(excess, '0') > 0 ? excess : '0';
    });
    if (compare(add('0', ...over), spent) > 0) flags.push('DISCOUNT_HIGH');
    return flags;
  }

  /**
   * A cashier may hand back up to the company's limit in one shift. Beyond it the return is
   * flagged for a manager to approve: the cash has already left, so it is never refused.
   */
  private async returnFlags(tx: TenantTx, ctx: Ctx, p: ReturnPayload): Promise<string[]> {
    const limit = (await tx.posSettings.findUnique({ where: { tenantId: ctx.tenantId } }))
      ?.returnLimit;
    if (!limit) return [];
    const before = await tx.posSale.aggregate({
      where: { shiftId: p.shiftId, kind: 'return' },
      _sum: { total: true },
    });
    const sum = add(before._sum.total?.toFixed() ?? '0', p.total);
    return compare(sum, limit.toFixed()) > 0 ? ['RETURN_OVER_LIMIT'] : [];
  }

  /** A manager has looked at a flagged sale or return. Nothing in the books changes. */
  async approveFlagged(tx: TenantTx, ctx: Ctx, id: string): Promise<{ id: string }> {
    const sale = await tx.posSale.findUnique({
      where: { id },
      select: { flags: true, approvedAt: true, deviceId: true },
    });
    if (!sale) throw new NotFoundException({ code: 'SALE_NOT_FOUND' });
    if (!sale.flags.length) throw new ConflictException({ code: 'SALE_NOT_FLAGGED' });
    if (!sale.approvedAt) {
      await tx.posSale.update({
        where: { id },
        data: { approvedBy: ctx.userId, approvedAt: new Date() },
        select: { id: true },
      });
      await this.audit(tx, ctx, 'flag_approve', sale.deviceId, { saleId: id, flags: sale.flags });
    }
    return { id };
  }

  /**
   * Keep a sale as signed. A revoked device's sales are kept as well, if made before that, but
   * `held` for a manager to post: the device may have been stolen and its clock turned back.
   */
  private async store(
    tx: TenantTx,
    ctx: Ctx,
    deviceId: string,
    sale: SignedSale,
  ): Promise<{ id: string; held?: SaleResult } | { errorCode: string }> {
    await tx.$executeRaw`SELECT 1 FROM pos_devices WHERE id = ${deviceId}::uuid FOR UPDATE`;
    const device = await tx.posDevice.findUnique({ where: { id: deviceId } });
    if (!device) throw new NotFoundException({ code: 'DEVICE_NOT_FOUND' });

    const signed = verify(
      'sha256',
      Buffer.from(sale.payload),
      { key: parsePublicKey(device.publicKey), dsaEncoding: 'ieee-p1363' },
      Buffer.from(sale.signature, 'base64'),
    );
    if (!signed) return { errorCode: 'BAD_SIGNATURE' };
    let parsed: Payload;
    try {
      parsed = Payload.parse(JSON.parse(sale.payload));
    } catch {
      return { errorCode: 'BAD_PAYLOAD' };
    }
    if (parsed.deviceId !== deviceId) return { errorCode: 'WRONG_DEVICE' };

    const hash = createHash('sha256').update(sale.payload).digest('hex');
    const known = await tx.posSale.findFirst({
      where: { clientTxnId: parsed.clientTxnId },
      select: { id: true, hash: true, seq: true, status: true, errorCode: true },
    });
    if (known) {
      if (known.hash !== hash) return { errorCode: 'TXN_REUSED' };
      if (device.isActive || known.status === 'posted') return { id: known.id };
      if (known.status === 'pending') {
        await tx.posSale.update({
          where: { id: known.id },
          data: { status: 'review', errorCode: REVOKED },
          select: { id: true },
        });
      }
      return this.held(known.id, known.seq, known.errorCode ?? REVOKED);
    }

    const last = await tx.posSale.findFirst({
      where: { deviceId },
      orderBy: { seq: 'desc' },
      select: { seq: true, hash: true },
    });
    if (parsed.seq !== (last?.seq ?? 0) + 1 || parsed.prevHash !== (last?.hash ?? '')) {
      return { errorCode: 'CHAIN_BROKEN' };
    }
    const block = await tx.posNumberBlock.findFirst({
      where: { deviceId, rangeStart: { lte: parsed.seq }, rangeEnd: { gte: parsed.seq } },
      select: { id: true },
    });
    if (!block) return { errorCode: 'NUMBER_NOT_RESERVED' };
    // The close takes the same lock, so a sale is either in its figures or marked as after it.
    await tx.$executeRaw`SELECT 1 FROM pos_shifts WHERE id = ${parsed.shiftId}::uuid FOR UPDATE`;
    const shift = await tx.posShift.findFirst({
      where: { id: parsed.shiftId, deviceId },
      select: { id: true, closedAt: true },
    });

    const soldAt = new Date(parsed.soldAt);
    if (device.revokedAt && soldAt > device.revokedAt) return { errorCode: REVOKED };
    const original = isReturn(parsed) ? await this.original(tx, parsed.originalTxnId) : null;
    // Only here, where the sale is new: sending it again must not pay the order again.
    const flags = isReturn(parsed)
      ? [
          ...(await this.returnFlags(tx, ctx, parsed)),
          ...(await this.returnCardFlags(tx, original?.id, parsed.methodId)),
        ]
      : [
          ...(await this.flags(
            tx,
            ctx,
            device.customerId,
            parsed.lines,
            await this.companyDay(tx, ctx, soldAt),
            soldAt,
            parsed.loyalty,
            parsed.rx,
          )),
          ...(await this.cardFlags(tx, parsed)),
          ...(parsed.order
            ? await this.restaurant.settle(tx, parsed.order, {
                branchId: device.branchId,
                lines: parsed.lines,
              })
            : []),
        ];
    const created = await tx.posSale.create({
      data: {
        tenantId: ctx.tenantId,
        deviceId,
        shiftId: shift?.id ?? null,
        afterClose: !!shift?.closedAt,
        clientTxnId: parsed.clientTxnId,
        seq: parsed.seq,
        soldAt,
        total: parsed.total,
        nonCash: isReturn(parsed) ? (parsed.methodId ? parsed.total : '0') : paidOtherwise(parsed),
        kind: isReturn(parsed) ? 'return' : 'sale',
        originalSaleId: original?.id ?? null,
        payload: sale.payload,
        hash,
        signature: sale.signature,
        status: device.isActive ? 'pending' : 'review',
        errorCode: device.isActive ? null : REVOKED,
        late: Date.now() - soldAt.getTime() > LATE_MS,
        flags,
        syncedBy: ctx.userId,
      },
      select: { id: true },
    });
    // Points follow the money: now, and not when the books catch up.
    if (device.isActive) {
      await this.points(tx, ctx, created.id, parsed, original?.id);
      // Money taken leaves the card now; a return puts it back only once it has posted.
      if (!isReturn(parsed)) await this.cards(tx, ctx, created.id, parsed);
    }
    return device.isActive ? created : this.held(created.id, parsed.seq, REVOKED);
  }

  private async points(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    p: Payload,
    originalSaleId: string | undefined,
  ): Promise<void> {
    if (!isReturn(p)) await recordSalePoints(tx, ctx.tenantId, id, p);
    else if (originalSaleId) await recordReturnPoints(tx, ctx.tenantId, id, originalSaleId);
  }

  private async cardFlags(tx: TenantTx, p: SalePayload): Promise<string[]> {
    const flags = [];
    for (const paid of p.payments ?? []) {
      if (paid.card) flags.push(...(await this.giftCards.check(tx, paid.card, paid.amount)));
    }
    return flags;
  }

  /** Money a card paid should go back to the card, not out of the drawer. */
  private async returnCardFlags(
    tx: TenantTx,
    originalSaleId: string | undefined,
    methodId: string | undefined,
  ): Promise<string[]> {
    if (!originalSaleId || !(await this.giftCards.paidByCard(tx, originalSaleId))) return [];
    const toCard = methodId && (await this.method(tx, methodId)).isGiftCard;
    return toCard ? [] : ['GIFT_CARD_CASHED'];
  }

  /** Takes the money off the gift card a sale was paid with. Safe to call again. */
  private async cards(tx: TenantTx, ctx: Ctx, id: string, p: SalePayload): Promise<void> {
    for (const paid of p.payments ?? []) {
      if (paid.card) await this.giftCards.reserve(tx, ctx, id, paid.card, paid.amount);
    }
  }

  /** The books' side of a card payment or its return: off the clearing account, to the balances. */
  private async cardEntries(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    device: PosDevice,
    p: Payload,
    date: Date,
  ): Promise<void> {
    const paid = await tx.restaurantGiftCardEntry.findFirst({
      where: { posSaleId: id, kind: { in: ['redeem', 'return'] } },
    });
    if (!paid) {
      const expected = isReturn(p)
        ? Boolean(p.methodId && (await this.method(tx, p.methodId)).isGiftCard)
        : p.payments?.some((x) => x.card);
      if (expected) throw new ConflictException({ code: 'CARD_NOT_FOUND' });
      return;
    }
    const method = isReturn(p) ? p.methodId : p.payments!.find((x) => x.card)!.methodId;
    await this.giftCards.post(tx, ctx, {
      sourceId: paid.id,
      kind: paid.kind as 'redeem' | 'return',
      amount: paid.amount.abs().toFixed(),
      accountId: await this.methodAccount(tx, method!),
      branchId: device.branchId,
      date,
    });
  }

  /** Reported to the device as failed: it is received, and only a manager can take it further. */
  private held(id: string, seq: number, errorCode: string): { id: string; held: SaleResult } {
    return { id, held: { status: 'failed', seq, id, errorCode } };
  }

  private async post(tx: TenantTx, ctx: Ctx, id: string): Promise<SaleResult> {
    await tx.$executeRaw`SELECT 1 FROM pos_sales WHERE id = ${id}::uuid FOR UPDATE`;
    const sale = await tx.posSale.findUnique({ where: { id } });
    if (!sale) throw new NotFoundException({ code: 'SALE_NOT_FOUND' });
    if (sale.status === 'posted') return { status: 'posted', seq: sale.seq, id };
    if (!sale.shiftId) throw new ConflictException({ code: 'SHIFT_NOT_FOUND' });

    const p = Payload.parse(JSON.parse(sale.payload));
    const device = await tx.posDevice.findUniqueOrThrow({ where: { id: sale.deviceId } });
    const date = await this.companyDay(tx, ctx, sale.soldAt);

    const data = isReturn(p)
      ? await this.postReturn(tx, ctx, id, device, p, date)
      : { invoiceId: await this.postSale(tx, ctx, device, p, date) };
    if (sale.afterClose) await this.addToClosedShift(tx, ctx, device, sale);
    // A sale held for a manager gets its points now; others have them already.
    await this.points(tx, ctx, id, p, sale.originalSaleId ?? undefined);
    if (!isReturn(p)) await this.cards(tx, ctx, id, p);
    else if (p.methodId && sale.originalSaleId && (await this.method(tx, p.methodId)).isGiftCard) {
      await this.giftCards.giveBack(tx, ctx, id, sale.originalSaleId, p.total);
    }
    await this.cardEntries(tx, ctx, id, device, p, date);
    await tx.posSale.update({
      where: { id },
      data: { ...data, status: 'posted', errorCode: null },
      select: { id: true },
    });
    return { status: 'posted', seq: sale.seq, id };
  }

  /**
   * The cash of a sale or return that the close of its shift did not count: the expected cash
   * follows it. Where the difference was already dealt with (posted, or there was none), the
   * correcting entry posts with the sale; a failure here leaves the sale to be retried.
   */
  private async addToClosedShift(
    tx: TenantTx,
    ctx: Ctx,
    device: PosDevice,
    sale: {
      id: string;
      shiftId: string | null;
      kind: string;
      total: Prisma.Decimal;
      nonCash: Prisma.Decimal;
    },
  ): Promise<void> {
    const cash = sub(sale.total.toFixed(), sale.nonCash.toFixed());
    if (isZero(cash)) return;
    const change = sale.kind === 'return' ? sub('0', cash) : cash;
    const shiftId = sale.shiftId!;
    await tx.$executeRaw`SELECT 1 FROM pos_shifts WHERE id = ${shiftId}::uuid FOR UPDATE`;
    const shift = await tx.posShift.findUniqueOrThrow({ where: { id: shiftId } });
    const expected = shift.expectedCash!.toFixed();
    const counted = shift.countedCash!.toFixed();
    const exact = compare(counted, expected) === 0;
    const now = add(expected, change);
    await tx.posShift.update({
      where: { id: shiftId },
      data: {
        expectedCash: now,
        ...(compare(counted, now) === 0 ? { differenceError: null } : {}),
      },
      select: { id: true },
    });
    // Not posted yet: posting it later uses the new expected cash.
    if (!shift.differenceEntryId && !exact) return;

    const settings = await tx.posSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    if (!settings?.cashDifferenceAccountId) {
      throw new ConflictException({ code: 'CASH_DIFFERENCE_ACCOUNT_MISSING' });
    }
    // More expected cash means the drawer was over by less, or short.
    const [debit, credit] =
      compare(change, '0') > 0
        ? [settings.cashDifferenceAccountId, device.cashAccountId]
        : [device.cashAccountId, settings.cashDifferenceAccountId];
    const description = 'POS cash difference correction';
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: await this.companyDay(tx, ctx, shift.closedAt!),
      branchId: device.branchId,
      sourceType: 'pos.cash_difference',
      // The shift's own entry is keyed by the shift; each correction by its sale.
      sourceId: sale.id,
      memo: `POS ${device.code}`,
      lines: [
        { accountId: debit, debit: cash, description },
        { accountId: credit, credit: cash, description },
      ],
    });
    if (!shift.differenceEntryId) {
      await tx.posShift.update({
        where: { id: shiftId },
        data: { differenceEntryId: entry.id },
        select: { id: true },
      });
    }
    await this.audit(tx, ctx, 'cash_difference_correction', device.id, { shiftId, change });
  }

  /** The company's calendar day at that moment, not the server's. */
  async companyDay(tx: TenantTx, ctx: Ctx, at: Date): Promise<Date> {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { timezone: true },
    });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone }).format(at);
    return new Date(`${day}T00:00:00.000Z`);
  }

  /** Where a method's money lands. A method switched off since the sale still counts. */
  private async methodAccount(tx: TenantTx, id: string): Promise<string> {
    return (await this.method(tx, id)).accountId;
  }

  private async method(tx: TenantTx, id: string) {
    const method = await tx.posPaymentMethod.findUnique({
      where: { id },
      select: { accountId: true, isGiftCard: true },
    });
    if (!method) throw new ConflictException({ code: 'PAYMENT_METHOD_NOT_FOUND' });
    return method;
  }

  /** Returns the invoice it became. */
  private async postSale(
    tx: TenantTx,
    ctx: Ctx,
    device: PosDevice,
    p: SalePayload,
    date: Date,
  ): Promise<string> {
    const invoice = await this.invoices.createDraft(tx, ctx, COMPANY_SCOPE, {
      customerId: device.customerId,
      warehouseId: device.warehouseId,
      date,
      memo: `POS ${device.code}-${p.seq}`,
      lines: p.lines,
    });
    const built = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { total: true },
    });
    // The money taken is what the device printed; the server must agree with it.
    if (compare(built.total.toFixed(), p.total) !== 0) {
      throw new ConflictException({ code: 'TOTAL_MISMATCH' });
    }
    await this.invoices.post(tx, ctx, invoice.id, { allowNegativeStock: true, till: true });
    await saveRx(tx, ctx, invoice.id, p.rx);
    await linkPatient(tx, ctx.tenantId, invoice.id, p.patientPhone ?? p.loyalty?.phone);
    const parts = [];
    for (const paid of p.payments ?? []) {
      // The stored sale is locked and posts once, so these receipts need no key of their own.
      const method = await this.method(tx, paid.methodId);
      if (method.isGiftCard !== Boolean(paid.card)) {
        throw new ConflictException({ code: 'CARD_REQUIRED' });
      }
      parts.push({
        requestId: randomUUID(),
        accountId: method.accountId,
        amount: paid.amount,
      });
    }
    const cash = sub(p.total, paidOtherwise(p));
    if (!isZero(cash)) {
      parts.push({ requestId: p.clientTxnId, accountId: device.cashAccountId, amount: cash });
    }
    for (const part of parts) {
      await this.receipts.create(tx, ctx, COMPANY_SCOPE, {
        ...part,
        customerId: device.customerId,
        branchId: device.branchId,
        date,
        reference: `POS ${device.code}-${p.seq}`,
        allocations: [{ invoiceId: invoice.id, amount: part.amount }],
      });
    }
    return invoice.id;
  }

  private original(tx: TenantTx, clientTxnId: string) {
    return tx.posSale.findFirst({
      where: { clientTxnId, kind: 'sale' },
      select: { id: true, invoiceId: true },
    });
  }

  /**
   * A credit note against the original invoice, then the money paid out of the drawer or the
   * method's account. Like a sale it skips the approval policies: the customer already has it.
   */
  private async postReturn(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    device: PosDevice,
    p: ReturnPayload,
    date: Date,
  ) {
    const original = await this.original(tx, p.originalTxnId);
    if (!original) throw new ConflictException({ code: 'ORIGINAL_NOT_FOUND' });
    if (!original.invoiceId) throw new ConflictException({ code: 'ORIGINAL_NOT_POSTED' });
    // Returns of one sale queue up here, so the amounts are worked out from what is posted.
    await tx.$executeRaw`SELECT 1 FROM sales_invoices WHERE id = ${original.invoiceId}::uuid FOR UPDATE`;
    const invoice = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: original.invoiceId },
      select: { warehouseId: true, customerId: true },
    });
    // The credit note puts the goods back where they were sold from.
    if (invoice.warehouseId !== device.warehouseId) {
      throw new ConflictException({ code: 'RETURN_OTHER_WAREHOUSE' });
    }
    const note = await this.notes.createDraft(tx, ctx, COMPANY_SCOPE, {
      invoiceId: original.invoiceId,
      date,
      reason: p.reason,
      lines: p.lines.map((l) => ({ invoiceLineNo: l.lineNo, qty: l.qty })),
    });
    const built = await tx.salesCreditNote.findUniqueOrThrow({
      where: { id: note.id },
      select: { total: true },
    });
    if (compare(built.total.toFixed(), p.total) !== 0) {
      throw new ConflictException({ code: 'TOTAL_MISMATCH' });
    }
    await this.notes.post(tx, ctx, note.id);
    const reference = `POS ${device.code}-${p.seq}`;
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date,
      branchId: device.branchId,
      sourceType: 'pos.refund',
      sourceId: id,
      memo: reference,
      lines: [
        {
          accountId: await controlAccount(tx, 'ar'),
          debit: p.total,
          partyType: 'customer',
          partyId: invoice.customerId,
          description: 'POS refund',
        },
        {
          accountId: p.methodId ? await this.methodAccount(tx, p.methodId) : device.cashAccountId,
          credit: p.total,
          description: 'POS refund',
        },
      ],
    });
    await this.audit(tx, ctx, 'return', device.id, { reference, total: p.total });
    return { originalSaleId: original.id, creditNoteId: note.id, refundEntryId: entry.id };
  }

  /** An earlier sale as a till needs it to take goods back. `number` is printed on the receipt. */
  async returnable(tx: TenantTx, deviceId: string, number: string) {
    const device = await tx.posDevice.findUniqueOrThrow({ where: { id: deviceId } });
    const cut = number.lastIndexOf('-');
    const seller = await tx.posDevice.findFirst({
      where: { code: number.slice(0, cut) },
      select: { id: true },
    });
    const sale =
      seller &&
      (await tx.posSale.findFirst({
        where: { deviceId: seller.id, seq: Number(number.slice(cut + 1)), kind: 'sale' },
        select: { id: true, clientTxnId: true, soldAt: true, invoiceId: true, payload: true },
      }));
    if (!sale) throw new NotFoundException({ code: 'SALE_NOT_FOUND' });
    if (!sale.invoiceId) throw new ConflictException({ code: 'ORIGINAL_NOT_POSTED' });
    const invoice = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: sale.invoiceId },
      select: { warehouseId: true, lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (invoice.warehouseId !== device.warehouseId) {
      throw new ConflictException({ code: 'RETURN_OTHER_WAREHOUSE' });
    }

    const returned = new Map<number, string>();
    const take = (lineNo: number, q: string) =>
      returned.set(lineNo, add(returned.get(lineNo) ?? '0', q));
    const credited = notedByLine(
      await tx.salesCreditNoteLine.findMany({
        where: { creditNote: { invoiceId: sale.invoiceId, status: 'posted' } },
        select: { invoiceLineNo: true, qty: true, net: true, tax: true },
      }),
    );
    // After a price reduction the till is given what is left of the line, as the credit note
    // values a return of it.
    for (const [lineNo, c] of credited) if (!c.priced) take(lineNo, c.qty);
    // Money already went out for these too, although they are not in the books yet.
    const waiting = await tx.posSale.findMany({
      where: { originalSaleId: sale.id, status: { not: 'posted' } },
      select: { payload: true },
    });
    for (const w of waiting) {
      for (const l of ReturnPayload.parse(JSON.parse(w.payload)).lines) take(l.lineNo, l.qty);
    }

    const items = await tx.item.findMany({
      where: { id: { in: invoice.lines.map((l) => l.itemId) } },
      select: { id: true, nameAr: true },
    });
    const names = new Map(items.map((i) => [i.id, i.nameAr]));
    const paid = SalePayload.parse(JSON.parse(sale.payload));
    const [method] = paid.payments ?? [];
    return {
      txnId: sale.clientTxnId,
      number,
      soldAt: sale.soldAt,
      // Paid in full by one method: the till offers to send the money back the same way.
      methodId: method && compare(method.amount, paid.total) === 0 ? method.methodId : null,
      lines: invoice.lines.map((l) => ({
        lineNo: l.lineNo,
        name: names.get(l.itemId) ?? '',
        lotCode: l.lotCode,
        ...remainingOf(l, credited.get(l.lineNo)),
        returned: returned.get(l.lineNo) ?? '0',
        // The till then splits what was paid, as the credit note does.
        ...(l.grossUnitPrice !== null ? { priceIncludesTax: true as const } : {}),
      })),
    };
  }

  /**
   * Cash put into or taken out of an open drawer (change brought in, takings sent to the safe,
   * a small expense): one entry between the till's cash account and the other side.
   */
  async moveCash(
    tx: TenantTx,
    ctx: Ctx,
    shiftId: string,
    input: {
      requestId: string;
      kind: 'in' | 'out';
      amount: string;
      accountId: string;
      note: string;
    },
  ): Promise<{ id: string }> {
    // The close of the shift takes the same lock: a move is in its figures or refused.
    await tx.$executeRaw`SELECT 1 FROM pos_shifts WHERE id = ${shiftId}::uuid FOR UPDATE`;
    const shift = await tx.posShift.findUnique({ where: { id: shiftId } });
    if (!shift) throw new NotFoundException({ code: 'SHIFT_NOT_FOUND' });
    const earlier = await tx.posCashMove.findFirst({ where: { requestId: input.requestId } });
    if (earlier) {
      if (
        earlier.shiftId !== shiftId ||
        earlier.kind !== input.kind ||
        compare(earlier.amount.toFixed(), input.amount) !== 0 ||
        earlier.accountId !== input.accountId ||
        earlier.note !== input.note
      ) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { id: earlier.id };
    }
    if (shift.closedAt) throw new ConflictException({ code: 'SHIFT_CLOSED' });
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    if (
      compare(input.amount, '0') <= 0 ||
      compare(input.amount, roundToCurrency(input.amount, baseCurrency)) !== 0
    ) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    const device = await tx.posDevice.findUniqueOrThrow({ where: { id: shift.deviceId } });
    const other = await tx.account.findUnique({ where: { id: input.accountId } });
    if (
      !other?.isActive ||
      !other.isPostable ||
      other.controlKind ||
      !['asset', 'expense'].includes(other.type) ||
      (other.currency && other.currency !== baseCurrency) ||
      other.id === device.cashAccountId
    ) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    const id = crypto.randomUUID();
    // The entry posts at once, so it must not be one the company wants approved first. Refusing
    // here rolls back the request the line below may have raised.
    const approval = await this.approvals.submit(tx, {
      tenantId: ctx.tenantId,
      docType: JOURNAL_DOC,
      docId: id,
      facts: { amount: input.amount, currency: baseCurrency, branchId: device.branchId },
      requestedBy: ctx.userId,
    });
    if (approval.status === 'pending') {
      throw new ConflictException({ code: 'CASH_MOVE_NEEDS_APPROVAL' });
    }
    const [debit, credit] =
      input.kind === 'in' ? [device.cashAccountId, other.id] : [other.id, device.cashAccountId];
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: await this.companyDay(tx, ctx, new Date()),
      branchId: device.branchId,
      sourceType: 'pos.cash_move',
      sourceId: id,
      memo: `POS ${device.code}: ${input.note}`,
      lines: [
        { accountId: debit, debit: input.amount, description: input.note },
        { accountId: credit, credit: input.amount, description: input.note },
      ],
    });
    await tx.posCashMove.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        shiftId,
        kind: input.kind,
        amount: input.amount,
        accountId: other.id,
        note: input.note,
        requestId: input.requestId,
        entryId: entry.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'cash_move', device.id, {
      shiftId,
      kind: input.kind,
      amount: input.amount,
    });
    return { id };
  }

  /**
   * What the drawer was over or short by at closing, against the company's account for it.
   * Never stops a shift from closing: what cannot post is kept with its reason, for a manager
   * to post again. Safe to repeat: a shift has one such entry at most.
   */
  async postDifference(ctx: Ctx, shiftId: string): Promise<DifferenceResult> {
    let errorCode = 'POST_FAILED';
    try {
      return await this.prisma.forContext(ctx, (tx) => this.writeDifference(tx, ctx, shiftId));
    } catch (err) {
      if (err instanceof HttpException) {
        errorCode = (err.getResponse() as { code?: string }).code ?? errorCode;
        if (NOTHING_TO_POST.has(errorCode)) throw err;
      } else {
        captureException(err);
      }
    }
    await this.prisma.forContext(ctx, (tx) =>
      // Not when another request posted it in the meantime.
      tx.posShift.updateMany({
        where: { id: shiftId, differenceEntryId: null },
        data: { differenceError: errorCode },
      }),
    );
    return { status: 'failed', errorCode };
  }

  /**
   * Books a shift's missing float as capital. The amount is the one the person was shown: if
   * the books moved since, they are asked again.
   */
  async bookFloat(tx: TenantTx, ctx: Ctx, shiftId: string, shown: string) {
    await tx.$executeRaw`SELECT 1 FROM pos_shifts WHERE id = ${shiftId}::uuid FOR UPDATE`;
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const gap = await floatGap(tx, baseCurrency);
    if (!gap || gap.shiftId !== shiftId || compare(gap.amount, shown) !== 0) {
      throw new ConflictException({ code: 'FLOAT_CHANGED' });
    }
    const description = 'POS opening float';
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: await this.companyDay(tx, ctx, new Date()),
      branchId: gap.branchId,
      sourceType: FLOAT_SOURCE,
      sourceId: shiftId,
      memo: `POS ${gap.deviceCode}`,
      lines: [
        { accountId: gap.accountId, debit: gap.amount, description },
        { accountId: gap.capitalId, credit: gap.amount, description },
      ],
    });
    await this.audit(tx, ctx, 'float', shiftId, { amount: gap.amount });
    return { number: entry.number };
  }

  private async writeDifference(
    tx: TenantTx,
    ctx: Ctx,
    shiftId: string,
  ): Promise<DifferenceResult> {
    await tx.$executeRaw`SELECT 1 FROM pos_shifts WHERE id = ${shiftId}::uuid FOR UPDATE`;
    const shift = await tx.posShift.findUnique({ where: { id: shiftId } });
    if (!shift) throw new NotFoundException({ code: 'SHIFT_NOT_FOUND' });
    if (shift.differenceEntryId) return { status: 'posted' };
    if (!shift.closedAt) throw new ConflictException({ code: 'SHIFT_NOT_CLOSED' });
    const difference = sub(shift.countedCash!.toFixed(), shift.expectedCash!.toFixed());
    if (isZero(difference)) throw new ConflictException({ code: 'NO_CASH_DIFFERENCE' });
    const settings = await tx.posSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    if (!settings?.cashDifferenceAccountId) {
      throw new ConflictException({ code: 'CASH_DIFFERENCE_ACCOUNT_MISSING' });
    }

    const device = await tx.posDevice.findUniqueOrThrow({ where: { id: shift.deviceId } });
    const over = compare(difference, '0') > 0;
    const amount = over ? difference : sub('0', difference);
    const description = over ? 'POS cash over' : 'POS cash short';
    const [debit, credit] = over
      ? [device.cashAccountId, settings.cashDifferenceAccountId]
      : [settings.cashDifferenceAccountId, device.cashAccountId];
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: await this.companyDay(tx, ctx, shift.closedAt),
      branchId: device.branchId,
      sourceType: 'pos.cash_difference',
      sourceId: shiftId,
      memo: `POS ${device.code}`,
      lines: [
        { accountId: debit, debit: amount, description },
        { accountId: credit, credit: amount, description },
      ],
    });
    await tx.posShift.update({
      where: { id: shiftId },
      data: { differenceEntryId: entry.id, differenceError: null },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'cash_difference', device.id, { shiftId, difference });
    return { status: 'posted' };
  }

  sellableLots(tx: TenantTx, warehouseId: string): Promise<Map<string, SellableLot[]>> {
    return sellableLots(tx, warehouseId);
  }

  audit(tx: TenantTx, ctx: Ctx, action: string, entityId: string, after: object) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: `pos.${action}`,
      entity: 'pos_device',
      entityId,
      after,
    });
  }
}
