import { signReturn, signSale, type SaleInput } from './device';
import { priceSale, type CartLine, type PricedSale } from './sale';
import type { DeviceRecord, PosStore, StoredSale } from './store';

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
  payments?: { methodId: string; amount: string; card?: string }[];
  order?: SaleInput['order'];
  loyalty?: SaleInput['loyalty'];
  rx?: SaleInput['rx'];
  patientPhone?: string;
  currency: string;
  receipt: unknown;
  now?: Date;
  txnId?: string;
}

export interface CheckoutResult {
  sale: StoredSale;
  priced: PricedSale;
}

/** What a sale and a return share: the checks, the chain position and the local record. */
function record(
  store: PosStore,
  input: { receipt: unknown; now?: Date; txnId?: string },
  total: string,
  sign: (
    device: DeviceRecord & { shiftId: string },
    doc: { clientTxnId: string; soldAt: Date; total: string },
  ) => ReturnType<typeof signSale>,
  extra: Pick<StoredSale, 'kind'> = {},
): Promise<StoredSale> {
  return serial(async () => {
    const device = await store.loadDevice();
    if (!device) throw new PosError('DEVICE_NOT_REGISTERED');
    const { shiftId } = device;
    if (!shiftId) throw new PosError('NO_OPEN_SHIFT');
    if ((await store.listSales('rejected')).length) throw new PosError('SALE_REJECTED');
    if (device.chain.seq + 1 > device.reservedTo) throw new PosError('NUMBER_RANGE_EXHAUSTED');

    const soldAt = input.now ?? new Date();
    const clientTxnId = input.txnId ?? crypto.randomUUID();
    const { signed, next } = await sign({ ...device, shiftId }, { clientTxnId, soldAt, total });
    const sale: StoredSale = {
      ...signed,
      ...extra,
      seq: next.seq,
      clientTxnId,
      total,
      soldAt: soldAt.toISOString(),
      status: 'pending',
      receipt: input.receipt,
    };
    await store.commitSale(sale, next);
    return sale;
  });
}

/**
 * Takes the sale locally: prices it, signs it, and stores it with the new chain position. It
 * needs no network. A sale number is never invented: when the reserved block runs out the sale
 * is refused until the device is online to reserve another.
 */
export async function checkout(store: PosStore, input: CheckoutInput): Promise<CheckoutResult> {
  const priced = priceSale(input.lines, input.currency);
  const sale = await record(store, input, priced.total, (device, doc) =>
    signSale(device.keys, device, device.chain, {
      ...doc,
      lines: priced.lines,
      payments: input.payments,
      order: input.order,
      loyalty: input.loyalty,
      rx: input.rx,
      patientPhone: input.patientPhone,
    }),
  );
  return { sale, priced };
}

export interface ReturnCheckout {
  originalTxnId: string;
  reason: string;
  methodId?: string;
  lines: { lineNo: number; qty: string }[];
  total: string;
  receipt: unknown;
}

/** Takes goods back, the same way: signed into the chain, with a number from the same block. */
export function checkoutReturn(store: PosStore, input: ReturnCheckout): Promise<StoredSale> {
  return record(
    store,
    input,
    input.total,
    (device, doc) => signReturn(device.keys, device, device.chain, { ...input, ...doc }),
    { kind: 'return' },
  );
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
