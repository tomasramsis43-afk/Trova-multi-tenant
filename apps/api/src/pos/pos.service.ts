import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { writeAudit } from '../common/audit.js';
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
 * kept as failed for review, never dropped. Only a broken signature or chain is refused.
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
        await this.prisma.forContext(ctx, (tx) =>
          this.audit(tx, ctx, 'sale_rejected', deviceId, { code: stored.errorCode }),
        );
        results.push({ status: 'rejected', errorCode: stored.errorCode });
        break;
      }
      results.push(await this.process(ctx, stored.id));
    }
    return results;
  }

  /** Post a stored sale. Safe to call again: a posted sale is returned as it is. */
  async process(ctx: Ctx, id: string): Promise<SaleResult> {
    try {
      return await this.prisma.forContext(ctx, (tx) => this.post(tx, ctx, id));
    } catch (err) {
      if (!(err instanceof HttpException)) throw err;
      const body = err.getResponse() as { code?: string };
      const errorCode = body.code ?? 'POST_FAILED';
      const row = await this.prisma.forContext(ctx, (tx) =>
        tx.posSale.update({
          where: { id },
          data: { status: 'failed', errorCode },
          select: { seq: true },
        }),
      );
      return { status: 'failed', seq: row.seq, id, errorCode };
    }
  }

  private async store(
    tx: TenantTx,
    ctx: Ctx,
    deviceId: string,
    sale: SignedSale,
  ): Promise<{ id: string } | { errorCode: string }> {
    await tx.$executeRaw`SELECT 1 FROM pos_devices WHERE id = ${deviceId}::uuid FOR UPDATE`;
    const device = await tx.posDevice.findUnique({ where: { id: deviceId } });
    if (!device) throw new NotFoundException({ code: 'DEVICE_NOT_FOUND' });
    if (!device.isActive) throw new ConflictException({ code: 'DEVICE_REVOKED' });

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
      select: { id: true, hash: true },
    });
    if (known) return known.hash === hash ? { id: known.id } : { errorCode: 'TXN_REUSED' };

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
    return tx.posSale.create({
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
        status: 'pending',
        late: Date.now() - soldAt.getTime() > LATE_MS,
        syncedBy: ctx.userId,
      },
      select: { id: true },
    });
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
