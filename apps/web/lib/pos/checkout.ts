import { signSale } from './device';
import { priceSale, type CartLine, type PricedSale } from './sale';
import type { PosStore, StoredSale } from './store';

export class PosError extends Error {
  constructor(
    readonly code:
      'DEVICE_NOT_REGISTERED' | 'NO_OPEN_SHIFT' | 'NUMBER_RANGE_EXHAUSTED' | 'SALE_REJECTED',
  ) {
    super(code);
  }
}

/** A device warns the cashier when fewer than this share of its reserved block is left. */
export const LOW_RANGE_RATIO = 0.2;

let queue: Promise<unknown> = Promise.resolve();

/** Sales are signed one at a time: each depends on the hash of the one before it. */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

export interface CheckoutInput {
  lines: CartLine[];
  currency: string;
  receipt: unknown;
  now?: Date;
  txnId?: string;
}

export interface CheckoutResult {
  sale: StoredSale;
  priced: PricedSale;
}

/**
 * Takes the sale locally: prices it, signs it, and stores it with the new chain position. It
 * needs no network. A sale number is never invented: when the reserved block runs out the sale
 * is refused until the device is online to reserve another.
 */
export function checkout(store: PosStore, input: CheckoutInput): Promise<CheckoutResult> {
  return serial(async () => {
    const device = await store.loadDevice();
    if (!device) throw new PosError('DEVICE_NOT_REGISTERED');
    if (!device.shiftId) throw new PosError('NO_OPEN_SHIFT');
    if ((await store.listSales('rejected')).length) throw new PosError('SALE_REJECTED');
    if (device.chain.seq + 1 > device.reservedTo) throw new PosError('NUMBER_RANGE_EXHAUSTED');

    const priced = priceSale(input.lines, input.currency);
    const soldAt = input.now ?? new Date();
    const clientTxnId = input.txnId ?? crypto.randomUUID();
    const lines = priced.lines.map((l) => ({
      itemId: l.itemId,
      qty: l.qty,
      unitPrice: l.unitPrice,
      ...(l.discount !== undefined ? { discount: l.discount } : {}),
      taxCodeId: l.taxCodeId,
    }));
    const { signed, next } = await signSale(
      device.keys,
      { deviceId: device.deviceId, shiftId: device.shiftId },
      device.chain,
      { clientTxnId, soldAt, total: priced.total, lines },
    );
    const sale: StoredSale = {
      ...signed,
      seq: next.seq,
      clientTxnId,
      total: priced.total,
      soldAt: soldAt.toISOString(),
      status: 'pending',
      receipt: input.receipt,
    };
    await store.commitSale(sale, next);
    return { sale, priced };
  });
}

export interface RangeStatus {
  left: number;
  low: boolean;
  exhausted: boolean;
}

export function rangeStatus(device: {
  chain: { seq: number };
  reservedTo: number;
  blockSize: number;
}): RangeStatus {
  const left = Math.max(0, device.reservedTo - device.chain.seq);
  return {
    left,
    low: left < device.blockSize * LOW_RANGE_RATIO,
    exhausted: left === 0,
  };
}
