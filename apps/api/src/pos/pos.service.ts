import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { captureException } from '@sentry/nestjs';
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { compare, mul, roundToCurrency } from '@trova/money';
import { writeAudit } from '../common/audit.js';
import { isTransientDbError } from '../common/db-errors.js';
import { PrismaService } from '../database/prisma.service.js';
import { ReceiptService } from '../sales/receipt.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';

export interface Ctx {
  tenantId: string;
  userId: string;
}

const amount = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);

/** What the device signs. prevHash chains each sale to the one before it ('' for the first). */
const Payload = z.strictObject({
  deviceId: z.string().uuid(),
  shiftId: z.string().uuid(),
  clientTxnId: z.string().uuid(),
  seq: z.number().int().min(1),
  prevHash: z.string().regex(/^([0-9a-f]{64})?$/),
  soldAt: z.iso.datetime(),
  total: amount,
  lines: z
    .array(
      z.strictObject({
        itemId: z.string().uuid(),
        qty: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/),
        unitPrice: amount,
        discount: amount.optional(),
        taxCodeId: z.string().uuid(),
      }),
    )
    .min(1)
    .max(200),
});
type Payload = z.infer<typeof Payload>;

export interface SignedSale {
  payload: string;
  signature: string;
}

export type SaleResult =
  | { status: 'posted' | 'failed'; seq: number; id: string; errorCode?: string }
  | { status: 'rejected'; errorCode: string };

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
 * an ordinary invoice and cash receipt. The money is already taken, so a sale that cannot post is
 * kept as failed for review, never dropped. Only a broken signature or chain is refused, and what
 * was refused is kept too.
 */
@Injectable()
export class PosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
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
  private async flags(tx: TenantTx, ctx: Ctx, lines: Payload['lines']): Promise<string[]> {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const items = await tx.item.findMany({
      where: { id: { in: lines.map((l) => l.itemId) } },
      select: { id: true, salePrice: true },
    });
    const prices = new Map(items.map((i) => [i.id, i.salePrice?.toFixed()]));
    const flags: string[] = [];
    if (
      lines.some((l) => {
        const price = prices.get(l.itemId);
        return price === undefined || compare(price, l.unitPrice) !== 0;
      })
    ) {
      flags.push('PRICE_DIFFERS');
    }
    if (
      lines.some((l) => {
        // Rounded as the device rounds it, so exactly 10% is never flagged for a fraction.
        const limit = mul(mul(l.qty, l.unitPrice), DISCOUNT_LIMIT);
        return compare(l.discount ?? '0', roundToCurrency(limit, tenant.baseCurrency)) > 0;
      })
    ) {
      flags.push('DISCOUNT_HIGH');
    }
    return flags;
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
    const shift = await tx.posShift.findFirst({
      where: { id: parsed.shiftId, deviceId },
      select: { id: true },
    });

    const soldAt = new Date(parsed.soldAt);
    if (device.revokedAt && soldAt > device.revokedAt) return { errorCode: REVOKED };
    const created = await tx.posSale.create({
      data: {
        tenantId: ctx.tenantId,
        deviceId,
        shiftId: shift?.id ?? null,
        clientTxnId: parsed.clientTxnId,
        seq: parsed.seq,
        soldAt,
        total: parsed.total,
        payload: sale.payload,
        hash,
        signature: sale.signature,
        status: device.isActive ? 'pending' : 'review',
        errorCode: device.isActive ? null : REVOKED,
        late: Date.now() - soldAt.getTime() > LATE_MS,
        flags: await this.flags(tx, ctx, parsed.lines),
        syncedBy: ctx.userId,
      },
      select: { id: true },
    });
    return device.isActive ? created : this.held(created.id, parsed.seq, REVOKED);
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
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { timezone: true },
    });
    // The sale belongs to the company's calendar day, not the server's.
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone }).format(sale.soldAt);
    const date = new Date(`${day}T00:00:00.000Z`);

    const invoice = await this.invoices.createDraft(tx, ctx, {
      customerId: device.customerId,
      warehouseId: device.warehouseId,
      date,
      memo: `POS ${device.code}-${sale.seq}`,
      lines: p.lines,
    });
    const built = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { total: true },
    });
    // The cash in the drawer is what the device printed; the server must agree with it.
    if (compare(built.total.toFixed(), p.total) !== 0) {
      throw new ConflictException({ code: 'TOTAL_MISMATCH' });
    }
    await this.invoices.post(tx, ctx, invoice.id, { allowNegativeStock: true });
    await this.receipts.create(tx, ctx, {
      requestId: sale.clientTxnId,
      customerId: device.customerId,
      branchId: device.branchId,
      accountId: device.cashAccountId,
      date,
      amount: p.total,
      reference: `POS ${device.code}-${sale.seq}`,
      allocations: [{ invoiceId: invoice.id, amount: p.total }],
    });
    await tx.posSale.update({
      where: { id },
      data: { status: 'posted', invoiceId: invoice.id, errorCode: null },
      select: { id: true },
    });
    return { status: 'posted', seq: sale.seq, id };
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
