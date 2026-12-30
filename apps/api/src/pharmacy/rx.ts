import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';

const field = z.string().trim().min(1).max(160);

/** The prescription a sale was made on, and who received it. */
export const RxFields = z.strictObject({
  rxNumber: field.optional(),
  doctor: field.optional(),
  recipientName: field.optional(),
  /** National id, residence permit or passport. */
  recipientId: field.optional(),
});
export type Rx = z.infer<typeof RxFields>;

/** A controlled medicine leaves only with all four. */
export const rxComplete = (rx: Rx | undefined): boolean =>
  !!(rx?.rxNumber && rx.doctor && rx.recipientName && rx.recipientId);

export async function anyControlled(tx: TenantTx, itemIds: string[]): Promise<boolean> {
  return (await tx.drugInfo.count({ where: { itemId: { in: itemIds }, controlled: true } })) > 0;
}

export async function requireRx(tx: TenantTx, itemIds: string[], rx: Rx | undefined) {
  if (!rxComplete(rx) && (await anyControlled(tx, itemIds))) {
    throw new BadRequestException({ code: 'RX_REQUIRED' });
  }
}

/** Kept beside the invoice. Nothing given, nothing written. */
export async function saveRx(
  tx: TenantTx,
  ctx: { tenantId: string; userId: string },
  invoiceId: string,
  rx: Rx | undefined,
): Promise<void> {
  if (!rx || !Object.values(rx).some(Boolean)) return;
  const data = {
    rxNumber: rx.rxNumber ?? null,
    doctor: rx.doctor ?? null,
    recipientName: rx.recipientName ?? null,
    recipientId: rx.recipientId ?? null,
  };
  const key = { tenantId_invoiceId: { tenantId: ctx.tenantId, invoiceId } };
  const before = await tx.pharmacyRxRecord.findUnique({ where: key });
  // A register is corrected, never rewritten: what a value replaced is kept.
  const replaced = before
    ? Object.fromEntries(
        Object.entries(data).flatMap(([k, v]) => {
          const old = before[k as keyof typeof data];
          return old && old !== v ? [[k, old]] : [];
        }),
      )
    : {};
  const history = Object.keys(replaced).length
    ? [
        ...(before!.history as object[]),
        { at: new Date().toISOString(), by: ctx.userId, ...replaced },
      ]
    : undefined;
  await tx.pharmacyRxRecord.upsert({
    where: key,
    create: { tenantId: ctx.tenantId, invoiceId, createdBy: ctx.userId, ...data },
    update: { ...data, history },
    select: { invoiceId: true },
  });
}
