import { add, compare, currencyDecimals, isZero, shareOf, shareOfGross, sub } from '@trova/money';
import { ApiError } from '../api';
import type { PosConfig, ReceiptData } from './config';
import type { Call } from './shift';
import type { PosStore, StoredSale } from './store';

/** An earlier sale, with what is left of it to bring back. */
export interface ReturnableSale {
  txnId: string;
  number: string;
  soldAt: string;
  /** Set when one method other than cash paid for all of it. */
  methodId?: string | null;
  lines: {
    lineNo: number;
    name: string;
    lotCode?: string | null;
    qty: string;
    net: string;
    tax: string;
    /** Sold at a price with the tax inside. */
    priceIncludesTax?: true;
    /** Units already brought back. */
    returned: string;
  }[];
}

interface ReturnPayload {
  originalTxnId: string;
  lines: { lineNo: number; qty: string }[];
}

const addReturns = (sale: ReturnableSale, returns: StoredSale[]): ReturnableSale => {
  const mine = returns
    .map((r) => JSON.parse(r.payload) as ReturnPayload)
    .filter((p) => p.originalTxnId === sale.txnId)
    .flatMap((p) => p.lines);
  return {
    ...sale,
    lines: sale.lines.map((l) => ({
      ...l,
      returned: add(l.returned, ...mine.filter((m) => m.lineNo === l.lineNo).map((m) => m.qty)),
    })),
  };
};

/** The sale as this device remembers it, or null when it was not sold here. */
function fromDevice(sales: StoredSale[], seq: number, number: string): ReturnableSale | null {
  const sale = sales.find((s) => s.seq === seq && s.kind !== 'return');
  if (!sale) return null;
  const lines = (sale.receipt as ReceiptData).lines;
  if (lines.some((l) => l.tax === undefined)) return null;
  const { payments } = JSON.parse(sale.payload) as {
    payments?: { methodId: string; amount: string }[];
  };
  const [paid] = payments ?? [];
  return {
    txnId: sale.clientTxnId,
    number,
    soldAt: sale.soldAt,
    methodId: paid && compare(paid.amount, sale.total) === 0 ? paid.methodId : null,
    lines: lines.map((l, i) => ({
      lineNo: i + 1,
      name: l.name,
      lotCode: l.lot ?? null,
      qty: String(l.qty),
      net: l.net,
      tax: l.tax!,
      ...(l.priceIncludesTax ? { priceIncludesTax: true as const } : {}),
      returned: '0',
    })),
  };
}

/**
 * Finds a sale by the number on its receipt; digits alone mean this device. The server knows the
 * returns made at every till, so it is asked first. Without a network only this device's own
 * sales can be found, and a return made elsewhere meanwhile shows up as failed after syncing.
 */
export async function findReturnable(
  store: PosStore,
  call: Call,
  config: Pick<PosConfig, 'deviceCode'>,
  typed: string,
): Promise<ReturnableSale> {
  const text = typed.trim();
  const own = config.deviceCode;
  const code = /^\d+$/.test(text) ? own : text.slice(0, text.lastIndexOf('-'));
  const digits = text.slice(text.lastIndexOf('-') + 1);
  if (!code || !/^\d{1,9}$/.test(digits)) throw new ApiError(400, 'RECEIPT_NUMBER_INVALID');
  const seq = Number(digits);
  const here = code.toLowerCase() === own.toLowerCase();
  const number = `${here ? own : code}-${seq}`;

  const device = await store.loadDevice();
  if (!device) throw new ApiError(400, 'DEVICE_NOT_FOUND');
  let failure: ApiError;
  try {
    const sale = await call<ReturnableSale>(
      `/v1/pos/devices/${device.deviceId}/returnable?number=${encodeURIComponent(number)}`,
    );
    // The server cannot count the returns still waiting on this device.
    const waiting = await store.listSales('pending');
    return addReturns(
      sale,
      waiting.filter((s) => s.kind === 'return'),
    );
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    failure = err;
  }
  // Not there yet, or no way to ask: a sale made on this device is still known here.
  const unreachable = failure.status === 0 || failure.status === 401 || failure.status >= 500;
  if (!unreachable && failure.code !== 'SALE_NOT_FOUND') throw failure;
  const sales = await store.listSales();
  const local = here ? fromDevice(sales, seq, number) : null;
  if (local) {
    return addReturns(
      local,
      sales.filter((s) => s.kind === 'return'),
    );
  }
  throw unreachable ? new ApiError(0, 'RETURN_NEEDS_NETWORK') : failure;
}

/** Whole units still returnable: the till sells whole units only. */
export function unitsLeft(line: ReturnableSale['lines'][number]): number {
  return Math.max(0, Math.floor(Number(sub(line.qty, line.returned))));
}

export interface PricedReturn {
  lines: { lineNo: number; name: string; lot?: string; qty: number; net: string; tax: string }[];
  net: string;
  tax: string;
  total: string;
}

/**
 * What the chosen units cost the customer, by the arithmetic of the server's credit note
 * (credit-note.service.ts). Null when nothing is chosen or it is worth nothing.
 */
export function priceReturn(
  sale: ReturnableSale,
  units: Record<number, number>,
  currency: string,
): PricedReturn | null {
  const scale = currencyDecimals(currency);
  const lines = sale.lines.flatMap((l) => {
    const qty = Math.min(units[l.lineNo] ?? 0, unitsLeft(l));
    if (qty <= 0) return [];
    const part = (amount: string) => shareOf(amount, l.qty, l.returned, String(qty), scale);
    // With the tax inside, what was paid is shared out first, so no cent is made or lost.
    const share = l.priceIncludesTax
      ? shareOfGross(l, l.qty, l.returned, String(qty), scale)
      : { net: part(l.net), tax: part(l.tax) };
    return [
      {
        lineNo: l.lineNo,
        name: l.name,
        ...(l.lotCode ? { lot: l.lotCode } : {}),
        qty,
        ...share,
      },
    ];
  });
  const net = add('0', ...lines.map((l) => l.net));
  const tax = add('0', ...lines.map((l) => l.tax));
  const total = add(net, tax);
  return isZero(total) || compare(total, '0') < 0 ? null : { lines, net, tax, total };
}
