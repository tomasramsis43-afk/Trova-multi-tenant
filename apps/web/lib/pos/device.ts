/**
 * Device identity and the signed hash chain (docs/POS_OFFLINE.md, apps/api/src/pos/pos.service.ts).
 * The private key is created non-extractable, so it can sign but never leave the browser.
 */

export interface DeviceKeys {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
}

export interface ChainState {
  /** Last sale number used on this device. 0 before the first sale. */
  seq: number;
  /** SHA-256 hex of the last signed payload, '' before the first sale. */
  hash: string;
}

export interface SaleContext {
  deviceId: string;
  shiftId: string;
}

export interface SignedSale {
  payload: string;
  signature: string;
}

export interface SaleLinePayload {
  itemId: string;
  qty: string;
  unitPrice: string;
  priceIncludesTax?: true;
  discount?: string;
  taxCodeId: string;
  lotCode?: string;
}

export async function generateDeviceKeys(): Promise<DeviceKeys> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
    'verify',
  ]);
  return { privateKey: pair.privateKey, publicKey: pair.publicKey };
}

/** SPKI, base64: the format the server's device registration expects. */
export async function exportPublicKey(key: CryptoKey): Promise<string> {
  return toBase64(new Uint8Array(await crypto.subtle.exportKey('spki', key)));
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

interface DocumentInput {
  clientTxnId: string;
  soldAt: Date;
  total: string;
}

export interface SaleInput extends DocumentInput {
  lines: SaleLinePayload[];
  /** Paid by other means than cash; the rest of the total is cash. */
  payments?: { methodId: string; amount: string }[];
  /** The restaurant order lines this sale pays. Only for a server that said it takes them. */
  order?: { id: string; lines: { id: string; qty: number }[] };
  /** The loyalty member, and points spent. Only for a server that said it takes them. */
  loyalty?: { phone: string; points?: number };
  /** The prescription and recipient. Only for a server that said it takes them. */
  rx?: { rxNumber?: string; doctor?: string; recipientName?: string; recipientId?: string };
  /** Puts the sale in this patient's medicine file. */
  patientPhone?: string;
}

/** Goods taken back. `lineNo` counts the original sale's lines from 1; total is the money paid out. */
export interface ReturnInput extends DocumentInput {
  originalTxnId: string;
  reason: string;
  /** How the money went back; cash when absent. */
  methodId?: string;
  lines: { lineNo: number; qty: string }[];
}

/**
 * Sign the next document in the chain. The payload is the exact text that is stored and sent; the
 * server hashes and verifies those same bytes, so it is never re-serialised after signing.
 * Key order is fixed here, which keeps the text stable.
 */
async function signNext(
  keys: DeviceKeys,
  ctx: SaleContext,
  state: ChainState,
  doc: DocumentInput,
  body: object,
): Promise<{ signed: SignedSale; next: ChainState }> {
  const seq = state.seq + 1;
  const payload = JSON.stringify({
    deviceId: ctx.deviceId,
    shiftId: ctx.shiftId,
    clientTxnId: doc.clientTxnId,
    seq,
    prevHash: state.hash,
    soldAt: doc.soldAt.toISOString(),
    total: doc.total,
    ...body,
  });
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    keys.privateKey,
    new TextEncoder().encode(payload),
  );
  return {
    signed: { payload, signature: toBase64(new Uint8Array(signature)) },
    next: { seq, hash: await sha256Hex(payload) },
  };
}

export function signSale(keys: DeviceKeys, ctx: SaleContext, state: ChainState, sale: SaleInput) {
  return signNext(keys, ctx, state, sale, {
    lines: sale.lines.map((l) => ({
      itemId: l.itemId,
      qty: l.qty,
      unitPrice: l.unitPrice,
      ...(l.discount !== undefined ? { discount: l.discount } : {}),
      taxCodeId: l.taxCodeId,
      ...(l.lotCode !== undefined ? { lotCode: l.lotCode } : {}),
      ...(l.priceIncludesTax ? { priceIncludesTax: true } : {}),
    })),
    ...(sale.payments?.length
      ? { payments: sale.payments.map(({ methodId, amount }) => ({ methodId, amount })) }
      : {}),
    ...(sale.order
      ? {
          order: {
            id: sale.order.id,
            lines: sale.order.lines.map(({ id, qty }) => ({ id, qty })),
          },
        }
      : {}),
    ...(sale.loyalty
      ? {
          loyalty: {
            phone: sale.loyalty.phone,
            ...(sale.loyalty.points ? { points: sale.loyalty.points } : {}),
          },
        }
      : {}),
    ...(sale.rx ? { rx: sale.rx } : {}),
    ...(sale.patientPhone ? { patientPhone: sale.patientPhone } : {}),
  });
}

export function signReturn(
  keys: DeviceKeys,
  ctx: SaleContext,
  state: ChainState,
  back: ReturnInput,
) {
  return signNext(keys, ctx, state, back, {
    kind: 'return',
    originalTxnId: back.originalTxnId,
    reason: back.reason,
    ...(back.methodId !== undefined ? { methodId: back.methodId } : {}),
    lines: back.lines.map((l) => ({ lineNo: l.lineNo, qty: l.qty })),
  });
}
